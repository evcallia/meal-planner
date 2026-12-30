package app

import (
	"context"
	"encoding/json"
	"log"
	"strings"
	"time"

	"gorm.io/gorm"

	"mealplanner/internal/mealie"
	"mealplanner/internal/models"
	"mealplanner/internal/session"
)

// FoodLabeler sets a Mealie food's label.
type FoodLabeler interface {
	SetFoodLabel(ctx context.Context, foodName, labelName string) (mealie.LabelResult, error)
}

const (
	foodLabelTimeout    = 3 * time.Minute
	foodLabelRetryDelay = 30 * time.Second
)

// syncFoodLabel copies an item's new section to its Mealie food's label in the
// background, once retried; failures are logged, never returned to the client.
func (a *App) syncFoodLabel(user *session.UserInfo, itemName, section string) {
	itemName, section = strings.TrimSpace(itemName), strings.TrimSpace(section)
	if a.MealieLabels == nil || user == nil || itemName == "" || section == "" ||
		strings.EqualFold(section, "Uncategorized") || !mealieRecipesOn(a.DB, user.Sub) {
		return
	}
	delay := a.FoodLabelRetryDelay
	if delay == 0 {
		delay = foodLabelRetryDelay
	}
	a.foodLabelWG.Add(1)
	go func() {
		defer a.foodLabelWG.Done()
		// One at a time, so two moves into a new section create its label once.
		a.foodLabelMu.Lock()
		defer a.foodLabelMu.Unlock()
		for attempt := 1; attempt <= 2; attempt++ {
			ctx, cancel := context.WithTimeout(context.Background(), foodLabelTimeout)
			res, err := a.MealieLabels.SetFoodLabel(ctx, itemName, section)
			cancel()
			if err == nil {
				switch res {
				case mealie.LabelChanged:
					log.Printf("mealie: food %q labelled %q", itemName, section)
				case mealie.LabelUnchanged:
					log.Printf("mealie: food %q already labelled %q", itemName, section)
				}
				return
			}
			log.Printf("mealie: label food %q as %q (attempt %d): %v", itemName, section, attempt, err)
			if attempt == 1 {
				time.Sleep(delay)
			}
		}
	}()
}

// mealieRecipesOn reads the user's Mealie recipes setting; missing means on.
func mealieRecipesOn(db *gorm.DB, sub string) bool {
	var row models.UserSettings
	if err := db.Where("sub = ?", sub).First(&row).Error; err != nil {
		return true
	}
	var s struct {
		MealieRecipes *bool `json:"mealieRecipes"`
	}
	if json.Unmarshal([]byte(row.Settings), &s) != nil || s.MealieRecipes == nil {
		return true
	}
	return *s.MealieRecipes
}
