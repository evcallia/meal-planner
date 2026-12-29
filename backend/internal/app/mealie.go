package app

import (
	"context"
	"errors"
	"log"
	"net/http"
	"regexp"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"

	"mealplanner/internal/httpx"
	"mealplanner/internal/mealie"
	"mealplanner/internal/models"
	"mealplanner/internal/session"
)

const (
	mealieSyncThrottle = 15 * time.Minute
	mealieSyncTimeout  = 5 * time.Minute
)

// MealieReader is the part of the Mealie client the app uses.
type MealieReader interface {
	ListRecipes(ctx context.Context) ([]mealie.RecipeSummary, error)
	RecipeIngredients(ctx context.Context, slug string) (mealie.Ingredients, error)
}

func (a *App) now() time.Time {
	if a.Now != nil {
		return a.Now()
	}
	return time.Now()
}

func (a *App) handleMealieStatus(w http.ResponseWriter, r *http.Request, _ *session.UserInfo) {
	httpx.WriteJSON(w, http.StatusOK, map[string]any{
		"enabled":    a.Mealie != nil,
		"public_url": a.MealiePublicURL,
	})
}

func (a *App) handleMealieRecipes(w http.ResponseWriter, r *http.Request, _ *session.UserInfo) {
	var rows []models.MealieRecipe
	if err := a.DB.Order("lower(name)").Find(&rows).Error; err != nil {
		log.Printf("mealie: list failed: %v", err)
		httpx.Detail(w, http.StatusInternalServerError, "Could not list recipes")
		return
	}
	out := make([]map[string]string, 0, len(rows))
	for _, row := range rows {
		out = append(out, map[string]string{"id": row.ID, "slug": row.Slug, "name": row.Name})
	}
	httpx.WriteJSON(w, http.StatusOK, out)
}

// handleMealieIngredients proxies a recipe's ingredient lines and those of the
// recipes it references, resolving the id to its current slug since slugs
// change when a recipe is renamed. ref=1 (a referenced recipe, maybe not
// synced) asks Mealie by id when the table lacks it; Mealie's 404 is then a 404.
func (a *App) handleMealieIngredients(w http.ResponseWriter, r *http.Request, _ *session.UserInfo) {
	id := r.PathValue("id")
	ref := r.URL.Query().Get("ref") == "1"
	if ref && !validRecipeKey(id) {
		httpx.Detail(w, http.StatusBadRequest, "Invalid recipe id")
		return
	}
	var row models.MealieRecipe
	err := a.DB.First(&row, "id = ?", id).Error
	key := row.Slug
	switch {
	case errors.Is(err, gorm.ErrRecordNotFound) && ref:
		key = id
	case errors.Is(err, gorm.ErrRecordNotFound):
		httpx.Detail(w, http.StatusNotFound, "Recipe not found")
		return
	case err != nil:
		httpx.WriteError(w, err)
		return
	}
	ings, err := a.Mealie.RecipeIngredients(r.Context(), key)
	if ref && errors.Is(err, mealie.ErrNotFound) {
		httpx.Detail(w, http.StatusNotFound, "Recipe not found")
		return
	} else if err != nil {
		log.Printf("mealie: ingredients for %q failed: %v", key, err)
		httpx.Detail(w, http.StatusBadGateway, "Could not reach Mealie")
		return
	}
	texts, labels, qtys, details, headers := splitLines(ings.Lines)
	subs := make([]map[string]any, 0, len(ings.Subrecipes))
	for _, sub := range ings.Subrecipes {
		if sub.Err != "" {
			log.Printf("mealie: subrecipe %q of %q: %s", sub.ID, key, sub.Err)
		}
		st, sl, sq, sd, sh := splitLines(sub.Lines)
		subs = append(subs, map[string]any{
			"id": sub.ID, "name": sub.Name, "hint": sub.Hint, "path": sub.Path,
			"lines": st, "labels": sl, "quantities": sq, "details": sd, "headers": sh, "error": sub.Err,
		})
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{
		"lines": texts, "labels": labels, "quantities": qtys, "details": details, "headers": headers, "subrecipes": subs,
	})
}

var recipeSlugRe = regexp.MustCompile(`^[a-z0-9-]{1,200}$`)

// validRecipeKey accepts a UUID or a Mealie slug; it is sent to Mealie as a path segment.
func validRecipeKey(s string) bool {
	if _, err := uuid.Parse(s); err == nil {
		return true
	}
	return recipeSlugRe.MatchString(s)
}

// splitLines returns parallel arrays; a quantity of 0 means none is carried.
func splitLines(lines []mealie.Line) (texts, labels []string, qtys []int, details, headers []string) {
	texts, labels, qtys, details, headers = []string{}, []string{}, []int{}, []string{}, []string{}
	for _, l := range lines {
		texts = append(texts, l.Text)
		labels = append(labels, l.Label)
		qtys = append(qtys, l.Quantity)
		details = append(details, l.Detail)
		headers = append(headers, l.Header)
	}
	return texts, labels, qtys, details, headers
}

// handleMealieSync refreshes the name table; a sync within the throttle
// window of the last success is skipped unless force=1.
func (a *App) handleMealieSync(w http.ResponseWriter, r *http.Request, _ *session.UserInfo) {
	a.mealieMu.Lock()
	defer a.mealieMu.Unlock()
	if r.URL.Query().Get("force") != "1" && !a.MealieSyncedAt.IsZero() &&
		a.now().Sub(a.MealieSyncedAt) < mealieSyncThrottle {
		httpx.WriteJSON(w, http.StatusOK, map[string]any{"synced": false, "count": 0})
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), mealieSyncTimeout)
	defer cancel()
	list, err := a.Mealie.ListRecipes(ctx)
	if err != nil {
		log.Printf("mealie: sync failed: %v", err)
		httpx.Detail(w, http.StatusBadGateway, "Could not reach Mealie")
		return
	}
	// An empty answer over a filled table keeps the table and reports synced=false.
	if len(list) == 0 {
		var n int64
		if err := a.DB.Model(&models.MealieRecipe{}).Count(&n).Error; err != nil {
			httpx.WriteError(w, err)
			return
		}
		if n > 0 {
			log.Printf("mealie: sync returned no recipes; keeping %d stored", n)
			httpx.WriteJSON(w, http.StatusOK, map[string]any{"synced": false, "count": 0})
			return
		}
	}
	at := a.now()
	rows := make([]models.MealieRecipe, 0, len(list))
	seen := make(map[string]bool, len(list))
	for _, it := range list {
		if seen[it.ID] {
			continue
		}
		seen[it.ID] = true
		rows = append(rows, models.MealieRecipe{ID: it.ID, Slug: it.Slug, Name: it.Name, SyncedAt: at})
	}
	err = a.DB.Transaction(func(tx *gorm.DB) error {
		if err := tx.Where("1 = 1").Delete(&models.MealieRecipe{}).Error; err != nil {
			return err
		}
		if len(rows) == 0 {
			return nil
		}
		return tx.CreateInBatches(rows, 200).Error
	})
	if err != nil {
		log.Printf("mealie: store failed: %v", err)
		httpx.Detail(w, http.StatusInternalServerError, "Could not store recipes")
		return
	}
	a.MealieSyncedAt = at
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"synced": true, "count": len(rows)})
}
