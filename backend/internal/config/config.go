// Package config mirrors backend/app/config.py: settings from env vars with a
// .env file fallback (real environment variables win over .env entries).
package config

import (
	"bufio"
	"fmt"
	"net/url"
	"os"
	"strconv"
	"strings"
)

type Settings struct {
	// Database
	PostgresHost     string
	PostgresPort     int
	PostgresDB       string
	PostgresUser     string
	PostgresPassword string

	// Apple Calendar (CalDAV)
	AppleCalendarEmail       string
	AppleCalendarAppPassword string
	AppleCalendarNames       string // comma-separated list of calendar names to sync
	// CalendarTimeZone is the HOUSEHOLD's zone (IANA), the one calendar event
	// times are rendered into before being stored as naive wall clocks. Empty
	// means UTC. It is deliberately separate from `TZ`: `TZ` also controls log
	// timestamps, and an operator changing that must not silently shift
	// everyone's calendar by the offset.
	CalendarTimeZone string

	// OIDC (any spec-compliant provider — Authentik, Authelia, Keycloak, …)
	OIDCIssuer       string
	OIDCClientID     string
	OIDCClientSecret string
	OIDCRedirectURI  string
	// OIDCProviderName labels the login button ("Sign in with X").
	OIDCProviderName string

	// PasswordAuthEnabled gates username/password login (default on;
	// PASSWORD_AUTH_ENABLED=false disables the endpoints and login form).
	PasswordAuthEnabled bool
	// LogoutURL, when set, is returned to the frontend as the post-logout
	// provider URL (e.g. Authelia's /logout) instead of the OIDC discovery
	// end_session_endpoint.
	LogoutURL string

	// App
	SecretKey                string
	FrontendURL              string
	SecureCookies            bool
	DebugTiming              bool
	AllowTunnel              bool
	MealHistoryRetentionDays int
	// VapidSubject is the contact claim for Web Push VAPID headers,
	// e.g. "mailto:admin@example.com".
	VapidSubject string
	// PushEditWindowMinutes is the edit-notification quiet window (default 30).
	// Set low (e.g. 1) to test edit notifications without waiting.
	PushEditWindowMinutes int

	// StaticDir is where the built React app lives (not part of the Python
	// Settings class; the Python app derived it from __file__).
	StaticDir string

	// Recipe Keeper sync (see docs/recipe-keeper-api.md). Disabled unless
	// RECIPE_KEEPER_ENABLED is true. Which shopping list to mirror is NOT
	// configured here — that id is a GUID that exists only inside the
	// vendor's API, so it is discovered and selected at runtime via
	// GET/PUT /api/recipe-keeper/list(s) and persisted in recipe_keeper_state.
	RecipeKeeperEnabled   bool
	RecipeKeeperUsername  string
	RecipeKeeperPassword  string
	RecipeKeeperReceiptID string
	// RecipeKeeperPollSeconds is how often the background loop polls Recipe
	// Keeper for changes while at least one SSE client is connected — sync
	// is entirely poll-driven (see recipekeeper.ResolvePollInterval, which
	// clamps this to a 30s floor).
	RecipeKeeperPollSeconds int
	// RecipeKeeperIdlePollSeconds is the polling cadence while no SSE client
	// is connected (see recipekeeper.ResolveIdlePollInterval).
	RecipeKeeperIdlePollSeconds int

	// MetricsPort is the port the Prometheus endpoint listens on, SEPARATE
	// from the API port so it is never routed by the reverse proxy and so
	// needs no auth of its own (see cmd/server). Empty disables it entirely.
	MetricsPort string

	// Photo recipe import; off unless RecipeImportConfigured.
	// MealiePublicURL is the browser-facing base for recipe links; defaults to MealieURL.
	MealieURL       string
	MealieToken     string
	MealiePublicURL string
	RecipeImportDir string
}

// loadDotEnv parses a .env file of KEY=VALUE lines. Missing file is fine.
func loadDotEnv(path string) map[string]string {
	out := map[string]string{}
	f, err := os.Open(path)
	if err != nil {
		return out
	}
	defer f.Close()
	sc := bufio.NewScanner(f)
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		line = strings.TrimPrefix(line, "export ")
		eq := strings.Index(line, "=")
		if eq < 0 {
			continue
		}
		key := strings.TrimSpace(line[:eq])
		val := strings.TrimSpace(line[eq+1:])
		// python-dotenv parity: quoted values keep '#' verbatim; an
		// unterminated quote is an invalid binding and the key is skipped;
		// unquoted values are cut at a whitespace-preceded inline comment.
		if len(val) >= 1 && (val[0] == '"' || val[0] == '\'') {
			end := strings.IndexByte(val[1:], val[0])
			if end < 0 {
				continue // unterminated quote — skip the binding
			}
			val = val[1 : 1+end]
		} else {
			for _, marker := range []string{" #", "\t#"} {
				if idx := strings.Index(val, marker); idx >= 0 {
					val = strings.TrimSpace(val[:idx])
				}
			}
		}
		out[strings.ToUpper(key)] = val
	}
	return out
}

type lookup struct{ dotenv map[string]string }

func (l lookup) str(key, def string) string {
	if v, ok := os.LookupEnv(key); ok {
		return v
	}
	if v, ok := l.dotenv[key]; ok {
		return v
	}
	return def
}

func (l lookup) boolean(key string, def bool) bool {
	raw := l.str(key, "")
	if raw == "" {
		return def
	}
	switch strings.ToLower(raw) {
	case "1", "true", "yes", "on", "t", "y":
		return true
	case "0", "false", "no", "off", "f", "n":
		return false
	}
	return def
}

func (l lookup) integer(key string, def int) int {
	raw := l.str(key, "")
	if raw == "" {
		return def
	}
	if n, err := strconv.Atoi(raw); err == nil {
		return n
	}
	return def
}

// Load reads settings, checking os env first then the .env file at envPath.
func Load(envPath string) *Settings {
	l := lookup{dotenv: loadDotEnv(envPath)}
	s := &Settings{
		PostgresHost:     l.str("POSTGRES_HOST", "db"),
		PostgresPort:     l.integer("POSTGRES_PORT", 5432),
		PostgresDB:       l.str("POSTGRES_DB", "mealplanner"),
		PostgresUser:     l.str("POSTGRES_USER", "mealplanner"),
		PostgresPassword: l.str("POSTGRES_PASSWORD", "changeme"),

		AppleCalendarEmail:       l.str("APPLE_CALENDAR_EMAIL", ""),
		AppleCalendarAppPassword: l.str("APPLE_CALENDAR_APP_PASSWORD", ""),
		AppleCalendarNames:       l.str("APPLE_CALENDAR_NAMES", ""),
		CalendarTimeZone:         l.str("CALENDAR_TIMEZONE", ""),

		OIDCIssuer:       l.str("OIDC_ISSUER", ""),
		OIDCClientID:     l.str("OIDC_CLIENT_ID", ""),
		OIDCClientSecret: l.str("OIDC_CLIENT_SECRET", ""),
		OIDCRedirectURI:  l.str("OIDC_REDIRECT_URI", "http://localhost:8000/api/auth/callback"),
		OIDCProviderName: l.str("OIDC_PROVIDER_NAME", "SSO"),

		PasswordAuthEnabled: l.boolean("PASSWORD_AUTH_ENABLED", true),
		LogoutURL:           l.str("LOGOUT_URL", ""),

		SecretKey:                l.str("SECRET_KEY", "change-me-in-production"),
		FrontendURL:              l.str("FRONTEND_URL", "http://localhost:8000"),
		SecureCookies:            l.boolean("SECURE_COOKIES", false),
		DebugTiming:              l.boolean("DEBUG_TIMING", false),
		AllowTunnel:              l.boolean("ALLOW_TUNNEL", false),
		MealHistoryRetentionDays: l.integer("MEAL_HISTORY_RETENTION_DAYS", 365),
		VapidSubject:             l.str("VAPID_SUBJECT", ""),
		PushEditWindowMinutes:    l.integer("PUSH_EDIT_WINDOW_MINUTES", 30),

		StaticDir: l.str("STATIC_DIR", "static"),

		RecipeKeeperEnabled:         l.boolean("RECIPE_KEEPER_ENABLED", false),
		RecipeKeeperUsername:        l.str("RECIPE_KEEPER_USERNAME", ""),
		RecipeKeeperPassword:        l.str("RECIPE_KEEPER_PASSWORD", ""),
		RecipeKeeperReceiptID:       l.str("RECIPE_KEEPER_RECEIPT_ID", ""),
		RecipeKeeperPollSeconds:     l.integer("RECIPE_KEEPER_POLL_SECONDS", 60),
		RecipeKeeperIdlePollSeconds: l.integer("RECIPE_KEEPER_IDLE_POLL_SECONDS", 30*60),
		MetricsPort:                 l.str("METRICS_PORT", "9100"),

		MealieURL:       l.str("MEALIE_URL", ""),
		MealieToken:     l.str("MEALIE_API_TOKEN", ""),
		MealiePublicURL: l.str("MEALIE_PUBLIC_URL", ""),
		RecipeImportDir: l.str("RECIPE_IMPORT_DIR", ""),
	}
	if s.MealiePublicURL == "" {
		s.MealiePublicURL = s.MealieURL
	}
	return s
}

func (s *Settings) DatabaseURL() string {
	return fmt.Sprintf("postgresql://%s:%s@%s:%d/%s",
		s.PostgresUser, s.PostgresPassword, s.PostgresHost, s.PostgresPort, s.PostgresDB)
}

func isLocalhostURL(raw string) bool {
	u, err := url.Parse(raw)
	if err != nil {
		return false
	}
	host := strings.ToLower(u.Hostname())
	return host == "localhost" || host == "127.0.0.1" || host == "::1"
}

// IsLocalFrontend reports whether FRONTEND_URL points at localhost (gates
// the dev-login endpoint).
func (s *Settings) IsLocalFrontend() bool { return isLocalhostURL(s.FrontendURL) }

// ValidateSecurity fails fast when running in a non-local environment with
// insecure defaults (mirrors Settings.validate_security).
func (s *Settings) ValidateSecurity() error {
	isLocal := isLocalhostURL(s.FrontendURL)
	usesOIDC := s.OIDCIssuer != ""
	if isLocal && !usesOIDC {
		return nil
	}
	if s.AllowTunnel {
		return nil
	}
	if s.SecretKey == "change-me-in-production" {
		return fmt.Errorf("SECRET_KEY must be set to a secure value for non-local deployments.")
	}
	if !s.SecureCookies {
		return fmt.Errorf("SECURE_COOKIES must be true for non-local deployments.")
	}
	if !usesOIDC && !s.PasswordAuthEnabled {
		return fmt.Errorf("OIDC_ISSUER or PASSWORD_AUTH_ENABLED must be configured for non-local deployments.")
	}
	if s.PostgresPassword == "changeme" {
		return fmt.Errorf("POSTGRES_PASSWORD must be set to a secure value for non-local deployments.")
	}
	return nil
}

// MealieConfigured reports whether Mealie credentials are present.
func (s *Settings) MealieConfigured() bool {
	return s.MealieURL != "" && s.MealieToken != ""
}

// RecipeImportConfigured reports whether photo recipe import has everything it
// needs: an import directory and Mealie credentials.
func (s *Settings) RecipeImportConfigured() bool {
	return s.RecipeImportDir != "" && s.MealieConfigured()
}
