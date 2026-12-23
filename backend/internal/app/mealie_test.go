package app

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"

	"mealplanner/internal/mealie"
	"mealplanner/internal/models"
)

type fakeMealie struct {
	recipes     []mealie.RecipeSummary
	err         error
	calls       int
	ingredients []mealie.Line
	subrecipes  []mealie.Subrecipe
	ingErr      error
	gotSlug     string
}

func (f *fakeMealie) ListRecipes(context.Context) ([]mealie.RecipeSummary, error) {
	f.calls++
	return f.recipes, f.err
}

func (f *fakeMealie) RecipeIngredients(_ context.Context, slug string) (mealie.Ingredients, error) {
	f.gotSlug = slug
	return mealie.Ingredients{Lines: f.ingredients, Subrecipes: f.subrecipes}, f.ingErr
}

func enableMealie(t *testing.T, ta *testApp, f *fakeMealie) *time.Time {
	t.Helper()
	now := time.Date(2026, 1, 1, 12, 0, 0, 0, time.UTC)
	ta.App.Mealie = f
	ta.App.MealiePublicURL = "https://recipes.example"
	ta.App.Now = func() time.Time { return now }
	ta.h = ta.App.Handler()
	return &now
}

func mealieNames(t *testing.T, ta *testApp) []string {
	t.Helper()
	var rows []models.MealieRecipe
	if err := ta.App.DB.Order("name").Find(&rows).Error; err != nil {
		t.Fatal(err)
	}
	out := []string{}
	for _, r := range rows {
		out = append(out, r.Name)
	}
	return out
}

func TestMealieStatusOff(t *testing.T) {
	ta := newTestApp(t)
	resp := ta.GET("/api/mealie/status")
	if resp.Status != 200 || !strings.Contains(string(resp.Body), `"enabled":false`) {
		t.Errorf("status = %d body = %s", resp.Status, resp.Body)
	}
	if resp := ta.Anon("GET", "/api/mealie/status", nil); resp.Status != 401 {
		t.Errorf("anon: status = %d", resp.Status)
	}
}

func TestMealieStatusOn(t *testing.T) {
	ta := newTestApp(t)
	enableMealie(t, ta, &fakeMealie{})
	o := ta.GET("/api/mealie/status").Obj()
	if o["enabled"] != true || o["public_url"] != "https://recipes.example" {
		t.Errorf("body = %v", o)
	}
}

func TestRecipesRoute404WhenOff(t *testing.T) {
	ta := newTestApp(t)
	if resp := ta.GET("/api/mealie/recipes"); resp.Status != 404 {
		t.Errorf("list: status = %d", resp.Status)
	}
	if resp := ta.POST("/api/mealie/recipes/sync", nil); resp.Status != 404 {
		t.Errorf("sync: status = %d", resp.Status)
	}
}

func TestSyncReplacesTable(t *testing.T) {
	ta := newTestApp(t)
	f := &fakeMealie{recipes: []mealie.RecipeSummary{{ID: "a", Slug: "tacos", Name: "Tacos"}}}
	enableMealie(t, ta, f)
	ta.App.DB.Create(&models.MealieRecipe{ID: "old", Slug: "old", Name: "Old"})
	o := ta.POST("/api/mealie/recipes/sync", nil).Obj()
	if o["synced"] != true || o["count"] != float64(1) {
		t.Fatalf("body = %v", o)
	}
	if got := mealieNames(t, ta); len(got) != 1 || got[0] != "Tacos" {
		t.Fatalf("rows = %v", got)
	}
}

func TestSyncThrottled(t *testing.T) {
	ta := newTestApp(t)
	f := &fakeMealie{recipes: []mealie.RecipeSummary{{ID: "a", Slug: "tacos", Name: "Tacos"}}}
	now := enableMealie(t, ta, f)
	ta.POST("/api/mealie/recipes/sync", nil)
	*now = now.Add(14 * time.Minute)
	o := ta.POST("/api/mealie/recipes/sync", nil).Obj()
	if o["synced"] != false || f.calls != 1 {
		t.Fatalf("body = %v calls = %d", o, f.calls)
	}
	*now = now.Add(2 * time.Minute)
	if o := ta.POST("/api/mealie/recipes/sync", nil).Obj(); o["synced"] != true || f.calls != 2 {
		t.Fatalf("after window: body = %v calls = %d", o, f.calls)
	}
}

func TestSyncForceBypassesThrottle(t *testing.T) {
	ta := newTestApp(t)
	f := &fakeMealie{recipes: []mealie.RecipeSummary{{ID: "a", Slug: "tacos", Name: "Tacos"}}}
	enableMealie(t, ta, f)
	ta.POST("/api/mealie/recipes/sync", nil)
	o := ta.POST("/api/mealie/recipes/sync?force=1", nil).Obj()
	if o["synced"] != true || f.calls != 2 {
		t.Fatalf("body = %v calls = %d", o, f.calls)
	}
}

func TestSyncErrorKeepsRows(t *testing.T) {
	ta := newTestApp(t)
	f := &fakeMealie{err: errors.New("down")}
	enableMealie(t, ta, f)
	ta.App.DB.Create(&models.MealieRecipe{ID: "old", Slug: "old", Name: "Old"})
	if resp := ta.POST("/api/mealie/recipes/sync", nil); resp.Status != 502 {
		t.Fatalf("status = %d", resp.Status)
	}
	if got := mealieNames(t, ta); len(got) != 1 || got[0] != "Old" {
		t.Fatalf("rows = %v", got)
	}
	f.err = nil
	f.recipes = []mealie.RecipeSummary{{ID: "a", Slug: "tacos", Name: "Tacos"}}
	if o := ta.POST("/api/mealie/recipes/sync", nil).Obj(); o["synced"] != true {
		t.Fatalf("failed sync must not start the throttle: %v", o)
	}
}

func TestSyncEmptyListKeepsRows(t *testing.T) {
	ta := newTestApp(t)
	f := &fakeMealie{recipes: []mealie.RecipeSummary{}}
	enableMealie(t, ta, f)
	ta.App.DB.Create(&models.MealieRecipe{ID: "old", Slug: "old", Name: "Old"})
	o := ta.POST("/api/mealie/recipes/sync", nil).Obj()
	if o["synced"] != false {
		t.Fatalf("body = %v", o)
	}
	if got := mealieNames(t, ta); len(got) != 1 || got[0] != "Old" {
		t.Fatalf("rows = %v", got)
	}
	f.recipes = []mealie.RecipeSummary{{ID: "a", Slug: "tacos", Name: "Tacos"}}
	if o := ta.POST("/api/mealie/recipes/sync", nil).Obj(); o["synced"] != true {
		t.Fatalf("an empty result must not start the throttle: %v", o)
	}
}

func TestSyncEmptyListOnEmptyTable(t *testing.T) {
	ta := newTestApp(t)
	enableMealie(t, ta, &fakeMealie{recipes: []mealie.RecipeSummary{}})
	if o := ta.POST("/api/mealie/recipes/sync", nil).Obj(); o["synced"] != true || o["count"] != float64(0) {
		t.Fatalf("body = %v", o)
	}
}

func TestSyncDedupesByID(t *testing.T) {
	ta := newTestApp(t)
	f := &fakeMealie{recipes: []mealie.RecipeSummary{
		{ID: "a", Slug: "tacos", Name: "Tacos"}, {ID: "a", Slug: "tacos-2", Name: "Tacos Again"},
	}}
	enableMealie(t, ta, f)
	o := ta.POST("/api/mealie/recipes/sync", nil).Obj()
	if o["synced"] != true || o["count"] != float64(1) {
		t.Fatalf("body = %v", o)
	}
	if got := mealieNames(t, ta); len(got) != 1 || got[0] != "Tacos" {
		t.Fatalf("rows = %v", got)
	}
}

func TestSyncHasDeadline(t *testing.T) {
	ta := newTestApp(t)
	f := &fakeMealie{}
	enableMealie(t, ta, f)
	ta.App.Mealie = &deadlineMealie{fakeMealie: f}
	ta.h = ta.App.Handler()
	ta.POST("/api/mealie/recipes/sync", nil)
	if !ta.App.Mealie.(*deadlineMealie).hadDeadline {
		t.Fatal("sync context has no deadline")
	}
}

type deadlineMealie struct {
	*fakeMealie
	hadDeadline bool
}

func (d *deadlineMealie) ListRecipes(ctx context.Context) ([]mealie.RecipeSummary, error) {
	_, d.hadDeadline = ctx.Deadline()
	return d.fakeMealie.ListRecipes(ctx)
}

func TestRecipesListSortedCaseInsensitive(t *testing.T) {
	ta := newTestApp(t)
	enableMealie(t, ta, &fakeMealie{})
	ta.App.DB.Create(&models.MealieRecipe{ID: "1", Slug: "z", Name: "Zucchini"})
	ta.App.DB.Create(&models.MealieRecipe{ID: "2", Slug: "a", Name: "apple pie"})
	ta.App.DB.Create(&models.MealieRecipe{ID: "3", Slug: "b", Name: "Banana"})
	l := ta.GET("/api/mealie/recipes").List()
	if len(l) != 3 || l[0].(map[string]any)["slug"] != "a" || l[2].(map[string]any)["slug"] != "z" {
		t.Fatalf("list = %v", l)
	}
}

func TestRecipesListSortedByName(t *testing.T) {
	ta := newTestApp(t)
	enableMealie(t, ta, &fakeMealie{})
	ta.App.DB.Create(&models.MealieRecipe{ID: "2", Slug: "soup", Name: "Soup"})
	ta.App.DB.Create(&models.MealieRecipe{ID: "1", Slug: "tacos", Name: "Tacos"})
	l := ta.GET("/api/mealie/recipes").List()
	if len(l) != 2 || l[0].(map[string]any)["slug"] != "soup" || l[1].(map[string]any)["id"] != "1" {
		t.Fatalf("list = %v", l)
	}
}
