package processor

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"mealplanner/internal/mealie"
	"mealplanner/internal/recipeimport"
)

type fakeMealie struct {
	mu          sync.Mutex
	calls       []string
	created     []recipeimport.MealieRecipe
	updates     map[string]recipeimport.MealieRecipe
	assets      map[string][]string
	images      map[string]int
	existing    map[string]bool
	failCreate  int // remaining CreateEmpty failures
	failUpdate  int // remaining UpdateRecipe failures
	createCalls int
}

func newFake() *fakeMealie {
	return &fakeMealie{updates: map[string]recipeimport.MealieRecipe{}, assets: map[string][]string{}, images: map[string]int{}, existing: map[string]bool{}}
}

func (f *fakeMealie) log(s string) { f.mu.Lock(); f.calls = append(f.calls, s); f.mu.Unlock() }

func (f *fakeMealie) Wake(context.Context) error { f.log("wake"); return nil }
func (f *fakeMealie) NameExists(_ context.Context, n string) (bool, error) {
	f.log("exists")
	return f.existing[n], nil
}
func (f *fakeMealie) CreateEmpty(_ context.Context, name string) (string, error) {
	f.log("create")
	f.createCalls++
	if f.failCreate > 0 {
		f.failCreate--
		return "", errors.New("mealie down")
	}
	f.created = append(f.created, recipeimport.MealieRecipe{Name: name})
	return "slug-" + string(rune('a'+len(f.created)-1)), nil
}
func (f *fakeMealie) UpdateRecipe(_ context.Context, slug string, r recipeimport.MealieRecipe) error {
	f.log("update")
	if f.failUpdate > 0 {
		f.failUpdate--
		return errors.New("update failed")
	}
	f.updates[slug] = r
	return nil
}
func (f *fakeMealie) CreateRecipe(context.Context, recipeimport.MealieRecipe) (string, error) {
	return "", errors.New("unused")
}
func (f *fakeMealie) EnsureTag(context.Context, string) (mealie.Organizer, error) { return nil, nil }
func (f *fakeMealie) EnsureCategory(context.Context, string) (mealie.Organizer, error) {
	return nil, nil
}
func (f *fakeMealie) UploadAsset(_ context.Context, slug, name string, _ []byte) error {
	f.log("asset")
	f.assets[slug] = append(f.assets[slug], name)
	return nil
}
func (f *fakeMealie) SetImage(_ context.Context, slug string, _ []byte) error {
	f.log("image")
	f.images[slug]++
	return nil
}

type note struct{ sub, id, title, body, url string }

type harness struct {
	t     *testing.T
	store recipeimport.Store
	m     *fakeMealie
	p     *Processor
	notes []note
}

func newHarness(t *testing.T) *harness {
	h := &harness{t: t, store: recipeimport.Store{Root: t.TempDir()}, m: newFake()}
	h.p = &Processor{
		Store: h.store, Mealie: h.m, PublicURL: "https://r.example", MaxMealieTries: 5,
		Notify: func(n Notice) { h.notes = append(h.notes, note{n.UserSub, n.JobID, n.Title, n.Body, n.URL}) },
	}
	return h
}

const oneRecipe = `{"contains_recipe":true,"recipes":[{"name":"Soup","page":"59","ingredients":[{"kind":"item","text":"water"}],"steps":["boil"],"categories":[],"tags":[],"dish_photo":{"page":2,"box":[0,0,0.5,0.5]}}]}`

// job enqueues a 2-page job and moves it to done/ with the given files.
func (h *harness) job(files map[string]string) string {
	h.t.Helper()
	id, err := h.store.Enqueue(recipeimport.JobMeta{UserSub: "u1", Book: "Thrive"}, [][]byte{testJPEG(h.t, 40, 40), testJPEG(h.t, 40, 40)})
	if err != nil {
		h.t.Fatal(err)
	}
	if err := os.Rename(filepath.Join(h.store.Root, "queue", id), filepath.Join(h.store.Root, "done", id)); err != nil {
		h.t.Fatal(err)
	}
	for n, c := range files {
		if err := os.WriteFile(filepath.Join(h.store.Root, "done", id, n), []byte(c), 0o640); err != nil {
			h.t.Fatal(err)
		}
	}
	return id
}

func (h *harness) tick() {
	h.t.Helper()
	if err := h.p.ProcessOnce(context.Background()); err != nil {
		h.t.Fatal(err)
	}
}

func (h *harness) has(state, id, name string) bool {
	_, err := os.Lstat(filepath.Join(h.store.Root, state, id, name))
	return err == nil
}

func (h *harness) read(state, id, name string) string {
	b, err := os.ReadFile(filepath.Join(h.store.Root, state, id, name))
	if err != nil {
		h.t.Fatal(err)
	}
	return string(b)
}

func TestHappyPathCreatesArchivesAndNotifies(t *testing.T) {
	h := newHarness(t)
	id := h.job(map[string]string{"result.json": oneRecipe})
	h.tick()
	if len(h.m.calls) == 0 || h.m.calls[0] != "wake" {
		t.Fatalf("calls %v", h.m.calls)
	}
	if got := h.m.assets["slug-a"]; len(got) != 2 || got[0] != "page-1" || got[1] != "page-2" {
		t.Fatalf("assets %v", got)
	}
	if h.m.images["slug-a"] != 1 {
		t.Fatal("dish photo not set")
	}
	if !h.has("archive", id, "mealie.json") || !strings.Contains(h.read("archive", id, "mealie.json"), "slug-a") {
		t.Fatal("not archived with slug")
	}
	if len(h.notes) != 1 {
		t.Fatalf("notes %v", h.notes)
	}
	n := h.notes[0]
	if n.sub != "u1" || n.title != "Recipe added: Soup" || n.body != "Thrive pg. 59" || n.url != "https://r.example/g/home/r/slug-a" || n.id != id {
		t.Fatalf("note %+v", n)
	}
	for _, tg := range h.m.updates["slug-a"].Tags {
		if tg == "possible-duplicate" {
			t.Fatal("unexpected duplicate tag")
		}
	}
}

func TestTwoRecipesOnOnePage(t *testing.T) {
	h := newHarness(t)
	two := `{"contains_recipe":true,"recipes":[{"name":"A","ingredients":[],"steps":[],"categories":[],"tags":[]},{"name":"B","ingredients":[],"steps":[],"categories":[],"tags":[]}]}`
	id := h.job(map[string]string{"result.json": two})
	h.tick()
	if len(h.m.created) != 2 {
		t.Fatalf("created %d", len(h.m.created))
	}
	for _, s := range []string{"slug-a", "slug-b"} {
		if len(h.m.assets[s]) != 2 {
			t.Fatalf("%s assets %v", s, h.m.assets[s])
		}
		if h.m.images[s] != 0 {
			t.Fatalf("%s got an image without dish_photo", s)
		}
	}
	if h.notes[0].title != "Recipes added: A + 1 more" {
		t.Fatalf("title %q", h.notes[0].title)
	}
	if !strings.Contains(h.read("archive", id, "mealie.json"), "slug-b") {
		t.Fatal("slugs missing")
	}
}

func TestNoRecipeFails(t *testing.T) {
	h := newHarness(t)
	for _, res := range []string{`{"contains_recipe":false,"recipes":[]}`, `{"contains_recipe":true,"recipes":[]}`} {
		id := h.job(map[string]string{"result.json": res})
		h.tick()
		if got := h.read("done", id, "failed.txt"); got != "No recipe found on these pages" {
			t.Fatalf("failed.txt %q", got)
		}
	}
	if len(h.m.calls) != 0 {
		t.Fatalf("mealie called: %v", h.m.calls)
	}
	if len(h.notes) != 2 || h.notes[0].title != "Recipe import failed" || h.notes[0].url != "/?view=recipe-import" {
		t.Fatalf("notes %+v", h.notes)
	}
}

func TestRunnerErrorFails(t *testing.T) {
	h := newHarness(t)
	id := h.job(map[string]string{"error.txt": "Not logged in"})
	h.tick()
	h.tick()
	if got := h.read("done", id, "failed.txt"); got != "Not logged in" {
		t.Fatalf("failed.txt %q", got)
	}
	if len(h.notes) != 1 || h.notes[0].body != "Not logged in" {
		t.Fatalf("notes %+v", h.notes)
	}
	if len(h.m.calls) != 0 {
		t.Fatal("mealie called")
	}
}

func TestFailureBodyTruncated(t *testing.T) {
	h := newHarness(t)
	h.job(map[string]string{"error.txt": strings.Repeat("é", 500)})
	h.tick()
	if n := len([]rune(h.notes[0].body)); n > 200 {
		t.Fatalf("body %d runes", n)
	}
}

func TestMealieErrorRetriesWithoutClaude(t *testing.T) {
	h := newHarness(t)
	id := h.job(map[string]string{"result.json": oneRecipe})
	h.m.failCreate = 1
	h.tick()
	if !h.has("done", id, "mealie_error.txt") || h.has("done", id, "failed.txt") {
		t.Fatal("expected mealie_error.txt only")
	}
	if len(h.notes) != 0 {
		t.Fatalf("notified on retryable error: %+v", h.notes)
	}
	h.tick()
	if !h.has("archive", id, "mealie.json") {
		t.Fatal("retry did not archive")
	}
	if h.read("archive", id, "result.json") != oneRecipe {
		t.Fatal("result.json changed")
	}
	if len(h.notes) != 1 {
		t.Fatalf("notes %+v", h.notes)
	}
}

func TestGivesUpAfterMaxMealieTries(t *testing.T) {
	h := newHarness(t)
	id := h.job(map[string]string{"result.json": oneRecipe})
	h.m.failCreate = 100
	for i := 0; i < 4; i++ {
		h.tick()
		if h.has("done", id, "failed.txt") {
			t.Fatalf("failed early at try %d", i+1)
		}
	}
	h.tick()
	if got := h.read("done", id, "failed.txt"); got != "mealie down" {
		t.Fatalf("failed.txt %q", got)
	}
	h.tick()
	if len(h.notes) != 1 || h.notes[0].title != "Recipe import failed" || h.notes[0].body != "mealie down" {
		t.Fatalf("notes %+v", h.notes)
	}
}

func TestRetryReusesRecordedSlug(t *testing.T) {
	h := newHarness(t)
	id := h.job(map[string]string{"result.json": oneRecipe})
	h.m.failUpdate = 1
	h.tick()
	if h.has("archive", id, "mealie.json") {
		t.Fatal("archived despite update failure")
	}
	h.tick()
	if h.m.createCalls != 1 {
		t.Fatalf("CreateEmpty called %d times", h.m.createCalls)
	}
	if !strings.Contains(h.read("archive", id, "mealie.json"), "slug-a") {
		t.Fatal("slug not reused")
	}
	if _, ok := h.m.updates["slug-a"]; !ok {
		t.Fatal("recipe never updated")
	}
}

func TestDuplicateNameTagged(t *testing.T) {
	h := newHarness(t)
	h.m.existing["Soup"] = true
	h.job(map[string]string{"result.json": oneRecipe})
	h.tick()
	found := false
	for _, tg := range h.m.updates["slug-a"].Tags {
		found = found || tg == "possible-duplicate"
	}
	if !found {
		t.Fatalf("tags %v", h.m.updates["slug-a"].Tags)
	}
}

func TestInvalidDishBoxSkipsImageNotJob(t *testing.T) {
	h := newHarness(t)
	bad := strings.Replace(oneRecipe, `[0,0,0.5,0.5]`, `[0.5,0,0.5,1]`, 1)
	id := h.job(map[string]string{"result.json": bad})
	h.tick()
	if !h.has("archive", id, "mealie.json") || h.m.images["slug-a"] != 0 {
		t.Fatal("bad box should skip the image only")
	}
	outOfRange := strings.Replace(oneRecipe, `"page":2`, `"page":9`, 1)
	id = h.job(map[string]string{"result.json": outOfRange})
	h.tick()
	if !h.has("archive", id, "mealie.json") || h.m.images["slug-b"] != 0 {
		t.Fatal("bad page should skip the image only")
	}
}

func TestRunProcessesAndStops(t *testing.T) {
	h := newHarness(t)
	h.p.Interval = 10 * time.Millisecond
	id := h.job(map[string]string{"result.json": oneRecipe})
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { h.p.Run(ctx); close(done) }()
	deadline := time.Now().Add(3 * time.Second)
	for !h.has("archive", id, "mealie.json") && time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
	}
	cancel()
	select {
	case <-done:
	case <-time.After(2 * time.Second):
		t.Fatal("Run did not stop")
	}
	if !h.has("archive", id, "mealie.json") {
		t.Fatal("Run never processed the job")
	}
}
