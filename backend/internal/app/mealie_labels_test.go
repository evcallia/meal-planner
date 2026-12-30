package app

import (
	"context"
	"errors"
	"sync"
	"testing"
	"time"

	"mealplanner/internal/mealie"
	"mealplanner/internal/models"
)

type labelCall struct{ Food, Label string }

type fakeLabeler struct {
	mu    sync.Mutex
	calls []labelCall
	errs  []error
}

func (f *fakeLabeler) SetFoodLabel(_ context.Context, food, label string) (mealie.LabelResult, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.calls = append(f.calls, labelCall{food, label})
	if len(f.errs) > 0 {
		err := f.errs[0]
		f.errs = f.errs[1:]
		return mealie.NoFood, err
	}
	return mealie.LabelChanged, nil
}

func labelApp(t *testing.T) (*testApp, *fakeLabeler) {
	ta := newTestApp(t)
	fl := &fakeLabeler{}
	ta.App.MealieLabels = fl
	ta.App.FoodLabelRetryDelay = time.Millisecond
	return ta, fl
}

func TestMoveSyncsFoodLabel(t *testing.T) {
	ta, fl := labelApp(t)
	grains := seedGrocerySection(t, ta, "Grains, Pasta & Rice", 0)
	canned := seedGrocerySection(t, ta, "Canned Goods & Soups", 1)
	item := seedGroceryItem(t, ta, grains.ID, "Canned Beans", 0, false)

	resp := ta.PATCH("/api/grocery/items/"+item.ID.String()+"/move", map[string]any{
		"to_section_id": canned.ID.String(), "to_position": 0,
	})
	if resp.Status != 200 {
		t.Fatalf("move: %d %s", resp.Status, resp.Body)
	}
	ta.App.foodLabelWG.Wait()
	if len(fl.calls) != 1 || fl.calls[0] != (labelCall{"Canned Beans", "Canned Goods & Soups"}) {
		t.Fatalf("calls = %v", fl.calls)
	}

	// Reordering within the same section is not a category change.
	ta.PATCH("/api/grocery/items/"+item.ID.String()+"/move", map[string]any{
		"to_section_id": canned.ID.String(), "to_position": 0,
	})
	ta.App.foodLabelWG.Wait()
	if len(fl.calls) != 1 {
		t.Fatalf("same-section move synced: %v", fl.calls)
	}
}

func TestFoodLabelSkipsUncategorizedAndMealieOff(t *testing.T) {
	ta, fl := labelApp(t)
	grains := seedGrocerySection(t, ta, "Grains", 0)
	unc := seedGrocerySection(t, ta, "Uncategorized", 1)
	item := seedGroceryItem(t, ta, grains.ID, "Canned Beans", 0, false)
	ta.PATCH("/api/grocery/items/"+item.ID.String()+"/move", map[string]any{
		"to_section_id": unc.ID.String(), "to_position": 0,
	})

	if err := ta.App.DB.Create(&models.UserSettings{Sub: TestSub, Settings: `{"mealieRecipes":false}`, UpdatedAt: time.Now()}).Error; err != nil {
		t.Fatal(err)
	}
	ta.PATCH("/api/grocery/items/"+item.ID.String()+"/move", map[string]any{
		"to_section_id": grains.ID.String(), "to_position": 0,
	})
	ta.App.foodLabelWG.Wait()
	if len(fl.calls) != 0 {
		t.Fatalf("calls = %v", fl.calls)
	}
}

func TestItemDefaultSyncsFoodLabelAndRetriesOnce(t *testing.T) {
	ta, fl := labelApp(t)
	fl.errs = []error{errors.New("mealie waking"), errors.New("still down")}
	resp := ta.PUT("/api/grocery/item-defaults/canned%20beans", map[string]any{"section_name": "Canned Goods & Soups"})
	if resp.Status != 204 {
		t.Fatalf("upsert: %d %s", resp.Status, resp.Body)
	}
	ta.App.foodLabelWG.Wait()
	if len(fl.calls) != 2 {
		t.Fatalf("want one retry, calls = %v", fl.calls)
	}

	ta.PUT("/api/grocery/item-defaults/canned%20beans", map[string]any{"store_id": nil})
	ta.App.foodLabelWG.Wait()
	if len(fl.calls) != 2 {
		t.Fatalf("store-only change synced: %v", fl.calls)
	}
}
