// Command server is the Go port of the FastAPI meal-planner backend.
package main

import (
	"bufio"
	"context"
	"errors"
	"flag"
	"fmt"
	"log"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"
	// Embed the timezone database so TZID resolution in iCal parsing works
	// even on images without /usr/share/zoneinfo.
	_ "time/tzdata"

	"mealplanner/internal/app"
	"mealplanner/internal/config"
	"mealplanner/internal/db"
	"mealplanner/internal/ical"
	"mealplanner/internal/mealie"
	"mealplanner/internal/metrics"
	"mealplanner/internal/push"
	"mealplanner/internal/recipeimport"
	"mealplanner/internal/recipeimport/processor"
	"mealplanner/internal/recipekeeper"
)

// recipeKeeperBaseURL is the fixed Recipe Keeper API host (docs/recipe-keeper-api.md).
const recipeKeeperBaseURL = "https://recipekeeper.azurewebsites.net"

func main() {
	setPassword := flag.String("set-password", "",
		"create/update a password login for this username (password read from the PASSWORD env var or stdin), then exit")
	setEmail := flag.String("set-email", "",
		"update the directory email for the user whose current email is this value; the new email is the next argument (usage: -set-email old@x.com new@x.com), then exit")
	flag.Parse()

	settings := config.Load(".env")
	if *setPassword != "" {
		runSetPassword(settings, *setPassword)
		return
	}
	if *setEmail != "" {
		runSetEmail(settings, *setEmail)
		return
	}
	if err := settings.ValidateSecurity(); err != nil {
		log.Fatalf("security validation failed: %v", err)
	}

	// Calendar times are stored as naive wall clocks in the household's zone,
	// so that zone has to be right or every foreign-timezone event is off by
	// its offset. Logged because getting it wrong is invisible until someone
	// notices a meeting at the wrong hour.
	if settings.CalendarTimeZone != "" {
		loc, err := time.LoadLocation(settings.CalendarTimeZone)
		if err != nil {
			log.Printf("[Calendar] CALENDAR_TIMEZONE %q is not a known zone (%v) — falling back to %s",
				settings.CalendarTimeZone, err, ical.EventZone())
		} else {
			ical.SetEventZone(loc)
		}
	}
	log.Printf("[Calendar] event times render in %s", ical.EventZone())

	gormDB, err := db.Open(settings)
	if err != nil {
		log.Fatalf("database connection failed: %v", err)
	}

	// Startup mirrors the FastAPI lifespan: create tables, migrate, clean up.
	if err := db.CreateAll(gormDB); err != nil {
		log.Fatalf("create_all failed: %v", err)
	}
	if err := db.RunMigrations(gormDB); err != nil {
		log.Fatalf("migrations failed: %v", err)
	}
	db.CleanupOldData(gormDB, settings.MealHistoryRetentionDays)

	application := app.New(settings, gormDB)
	application.Calendar.InitializeCache()

	// Web Push: generate/load the VAPID keypair and start the periodic
	// tracker due-task notification check.
	if _, err := application.Push.VapidPublicKey(); err != nil {
		log.Printf("web push disabled: VAPID key setup failed: %v", err)
	} else {
		subject := settings.VapidSubject
		if subject == "" {
			subject = "UNSET — set VAPID_SUBJECT, Apple rejects the default"
		}
		log.Printf("web push ready (VAPID subject: %s, edit window: %dm)", subject, settings.PushEditWindowMinutes)
	}
	go application.Push.RunDueLoop(application.Broadcaster.Done)

	// Recipe Keeper: pulls the shopping list (and, in the background, recipe
	// titles for attribution) from the Recipe Keeper app. Entirely
	// best-effort — the loop backs off and records LastError on failure,
	// never anything that could break the rest of Meal Planner.
	var cancelRecipeKeeper context.CancelFunc
	if settings.RecipeKeeperEnabled {
		var missingCreds []string
		if settings.RecipeKeeperUsername == "" {
			missingCreds = append(missingCreds, "RECIPE_KEEPER_USERNAME")
		}
		if settings.RecipeKeeperPassword == "" {
			missingCreds = append(missingCreds, "RECIPE_KEEPER_PASSWORD")
		}
		rkHeaders := recipekeeper.DefaultHeaders(recipekeeper.DeviceID(gormDB), settings.RecipeKeeperReceiptID)
		// One dedicated transport, shared by the token client and the sync
		// client — see recipekeeper.NewTransport for why a shared
		// http.DefaultTransport caused sync to wedge on stale pooled
		// connections.
		rkTransport := recipekeeper.NewTransport()
		rkAuth := &recipekeeper.Authenticator{
			BaseURL:  recipeKeeperBaseURL,
			Username: settings.RecipeKeeperUsername,
			Password: settings.RecipeKeeperPassword,
			HTTP:     &http.Client{Timeout: 30 * time.Second, Transport: rkTransport},
			Hdr:      rkHeaders,
		}
		rkService := &recipekeeper.Service{
			Client: recipekeeper.NewClient(recipeKeeperBaseURL, rkAuth, rkHeaders, rkTransport),
			// No list id here: it's a GUID that lives only inside Recipe
			// Keeper's own API, so nobody can supply it ahead of time. The
			// Reconciler starts unselected; SyncOnce refreshes it from
			// recipe_keeper_state (see state.go) on every cycle, and skips
			// the cycle entirely until PUT /api/recipe-keeper/list sets one.
			Rec: &recipekeeper.Reconciler{DB: gormDB},
			DB:  gormDB,
			OnChange: func(recipekeeper.Changes) {
				// The sync loop has no *http.Request to hang a broadcast off
				// of (unlike application.broadcast), so it publishes directly
				// with a synthetic, stable source id. The payload deliberately
				// carries NO "action" key: building real item-added/updated/
				// deleted deltas needs the app package's serializers, and
				// importing app from recipekeeper would be a circular import.
				// Every frontend hook (and the cache warmer) already falls
				// back to a full API refetch when action is undefined — the
				// documented "legacy event" path — which is exactly what
				// should happen here. A later task can upgrade this to
				// per-item deltas once serialization is reachable from this
				// package.
				application.Broadcaster.BroadcastEvent("grocery.updated",
					map[string]any{"source": "recipe-keeper"},
					"recipe-keeper")
			},
		}
		rkService.PollInterval = recipekeeper.ResolvePollInterval(settings.RecipeKeeperPollSeconds)
		rkService.IdlePollInterval = recipekeeper.ResolveIdlePollInterval(settings.RecipeKeeperIdlePollSeconds)
		// Adaptive polling needs to know about SSE subscriber presence —
		// realtime.Broadcaster owns that, and stays ignorant of recipekeeper
		// in return (see Broadcaster.Connected's doc comment): these are a
		// plain func value and a plain channel, not an import either way.
		rkService.SubscriberCount = application.Broadcaster.Count
		rkService.Connected = application.Broadcaster.Connected
		// Prometheus, wired the same way: recipekeeper reports a plain struct
		// of primitives and never imports the metrics package (nor, through
		// it, Prometheus). This adapter is the only place the two vocabularies
		// meet, and it is a field-for-field pass-through on purpose — any
		// judgement about what a reason or result MEANS belongs in
		// recipekeeper, which produces them.
		rkService.ObserveSync = func(out recipekeeper.SyncOutcome) {
			metrics.RecordSync(metrics.Sync{
				Kind:     out.Kind,
				Reason:   out.Reason,
				Result:   out.Result,
				Ran:      out.Ran,
				OK:       out.OK,
				Duration: out.Duration,
				Added:    out.Added,
				Updated:  out.Updated,
				Deleted:  out.Deleted,
			})
		}
		// Exposed on App so /api/recipe-keeper/status and /sync can reach it;
		// nil (the zero value) on App when the integration isn't configured.
		application.RecipeKeeper = rkService
		if len(missingCreds) > 0 {
			log.Printf("recipe keeper: %s not set — sync loop not started", strings.Join(missingCreds, " and "))
		} else {
			if recipekeeper.SelectedListID(gormDB) == "" {
				log.Printf("recipe keeper: no shopping list selected yet — call GET /api/recipe-keeper/lists to see available lists, then PUT /api/recipe-keeper/list to choose one; the sync loop is starting now and will pick it up automatically once you do, no restart needed")
			}
			if recipekeeper.IsPaused(gormDB) {
				// Loud and explicit — a paused-but-running loop that never
				// syncs must not read like a silent failure. Nothing else
				// needs doing here: every sync entry point already checks
				// IsPaused itself, and PUT /api/recipe-keeper/paused kicks an
				// immediate sync the moment someone resumes.
				log.Printf("recipe keeper: starting PAUSED — no syncing in either direction until resumed via PUT /api/recipe-keeper/paused or the Settings toggle")
			}
			log.Printf("recipe keeper: polling every %s while connected, every %s while idle",
				rkService.PollInterval, rkService.IdlePollInterval)
			var rkCtx context.Context
			rkCtx, cancelRecipeKeeper = context.WithCancel(context.Background())
			go rkService.Run(rkCtx)
		}
	}

	// Mealie recipe names for meal linking.
	var mealieClient *mealie.Client
	if settings.MealieConfigured() {
		mealieClient = mealie.New(settings.MealieURL, settings.MealieToken, nil)
		application.Mealie = mealieClient
		application.MealieLabels = mealieClient
		application.MealiePublicURL = settings.MealiePublicURL
	}

	// Photo recipe import: files finished jobs into Mealie.
	var cancelRecipeImport context.CancelFunc
	if !settings.RecipeImportConfigured() {
		if settings.RecipeImportDir != "" || settings.MealieURL != "" || settings.MealieToken != "" {
			log.Printf("recipe import: needs RECIPE_IMPORT_DIR, MEALIE_URL and MEALIE_API_TOKEN; feature disabled")
		}
	} else {
		riStore := recipeimport.Store{Root: settings.RecipeImportDir}
		if err := riStore.Init(); err != nil {
			log.Printf("recipe import: cannot prepare %s: %v; feature disabled", settings.RecipeImportDir, err)
		} else {
			application.RecipeImports = &riStore
			application.ImportCatalog = mealieClient.Catalog
			application.MealiePublicURL = settings.MealiePublicURL
			riProc := &processor.Processor{
				Store:          recipeimport.Store{Root: settings.RecipeImportDir},
				Mealie:         mealieClient,
				PublicURL:      settings.MealiePublicURL,
				Interval:       3 * time.Second,
				MaxMealieTries: 5,
				Notify: func(n processor.Notice) {
					if application.Push == nil {
						return
					}
					application.Push.SendToUsers(map[string]bool{n.UserSub: true}, "recipe_import", push.Notification{
						Title: n.Title, Body: n.Body, Tag: "recipe-import-" + n.JobID, URL: n.URL,
					}, "", "")
				},
			}
			var riCtx context.Context
			riCtx, cancelRecipeImport = context.WithCancel(context.Background())
			go riProc.Run(riCtx)
			log.Printf("recipe import: processing %s", settings.RecipeImportDir)
		}
	}

	addr := ":8000"
	if v := os.Getenv("PORT"); v != "" {
		addr = ":" + v
	}
	server := &http.Server{
		Addr:    addr,
		Handler: application.Handler(),
		// No ReadTimeout/WriteTimeout: they would kill long-lived SSE
		// streams. Header + idle timeouts cover slow-client abuse.
		ReadHeaderTimeout: 10 * time.Second,
		IdleTimeout:       2 * time.Minute,
	}

	// Metrics live on their own listener, NOT on the API port. Traefik routes
	// only the API port, so this is reachable from the Docker network — where
	// Prometheus runs — and from nowhere else; that is what lets it serve
	// unauthenticated. Putting /metrics on the API mux would publish it on the
	// public hostname, where the only thing standing in front of it would be a
	// shared secret somebody has to rotate.
	var metricsServer *http.Server
	if settings.MetricsPort != "" {
		metricsServer = &http.Server{
			Addr:              ":" + settings.MetricsPort,
			Handler:           metrics.Handler(),
			ReadHeaderTimeout: 10 * time.Second,
		}
		go func() {
			log.Printf("metrics listening on %s/metrics", metricsServer.Addr)
			if err := metricsServer.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
				// Never fatal: losing metrics must not take the app down.
				log.Printf("metrics server error: %v", err)
			}
		}()
	} else {
		log.Printf("metrics disabled (METRICS_PORT is empty)")
	}

	shutdown := make(chan os.Signal, 1)
	signal.Notify(shutdown, syscall.SIGINT, syscall.SIGTERM)

	go func() {
		<-shutdown
		log.Println("shutting down...")
		// Unblock SSE streams first so Shutdown doesn't wait on them.
		application.Broadcaster.Close()
		application.Calendar.Shutdown()
		if cancelRecipeKeeper != nil {
			cancelRecipeKeeper()
		}
		if cancelRecipeImport != nil {
			cancelRecipeImport()
		}
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		if metricsServer != nil {
			_ = metricsServer.Shutdown(ctx)
		}
		_ = server.Shutdown(ctx)
	}()

	log.Printf("meal-planner backend (Go) listening on %s", addr)
	if err := server.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
		log.Fatalf("server error: %v", err)
	}
}

// runSetPassword handles `server -set-password <username>`: upserts a
// user_credentials row (linking to an existing directory user by email) so
// the account can sign in with username/password.
func runSetPassword(settings *config.Settings, username string) {
	password := os.Getenv("PASSWORD")
	if password == "" {
		fmt.Fprintf(os.Stderr, "Password for %s: ", username)
		line, err := bufio.NewReader(os.Stdin).ReadString('\n')
		if err != nil {
			log.Fatalf("read password: %v", err)
		}
		password = strings.TrimRight(line, "\r\n")
	}
	if len(password) < 8 {
		log.Fatal("password must be at least 8 characters")
	}
	if len(password) > 72 {
		log.Fatal("password must be at most 72 characters (bcrypt limit)")
	}
	gormDB, err := db.Open(settings)
	if err != nil {
		log.Fatalf("database connection failed: %v", err)
	}
	if err := db.CreateAll(gormDB); err != nil {
		log.Fatalf("create_all failed: %v", err)
	}
	sub, err := app.SetPasswordCredential(gormDB, username, password)
	if err != nil {
		log.Fatalf("set password failed: %v", err)
	}
	fmt.Printf("password set for %s (sub %s)\n", strings.ToLower(strings.TrimSpace(username)), sub)
}

// runSetEmail handles `server -set-email <old> <new>`: the escape hatch for
// a user who changed provider AND email before any login could record an
// identity alias (docs/auth.md).
func runSetEmail(settings *config.Settings, oldEmail string) {
	if flag.NArg() != 1 {
		log.Fatal("usage: server -set-email old@example.com new@example.com")
	}
	newEmail := flag.Arg(0)
	gormDB, err := db.Open(settings)
	if err != nil {
		log.Fatalf("database connection failed: %v", err)
	}
	if err := db.CreateAll(gormDB); err != nil {
		log.Fatalf("create_all failed: %v", err)
	}
	sub, err := app.SetUserEmail(gormDB, oldEmail, newEmail)
	if err != nil {
		log.Fatalf("set email failed: %v", err)
	}
	fmt.Printf("email updated %s -> %s (sub %s)\n", oldEmail, newEmail, sub)
}
