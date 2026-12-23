package app

import (
	"errors"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"

	"mealplanner/internal/grocery"
	"mealplanner/internal/httpx"
	"mealplanner/internal/models"
	"mealplanner/internal/session"
)

type itemizeMeal struct {
	Date      string `json:"date"`
	LineIndex int    `json:"line_index"`
}

type itemizeMarked struct {
	itemizeMeal
	WasItemized bool `json:"was_itemized"`
}

type itemizeBumped struct {
	ID               uuid.UUID `json:"id"`
	PreviousQuantity *string   `json:"previous_quantity"`
}

// handleItemize adds reviewed ingredient names to the grocery list and marks
// the meal lines they came from as itemized, in one transaction.
func (a *App) handleItemize(w http.ResponseWriter, r *http.Request, _ *session.UserInfo) {
	var payload struct {
		Items []struct {
			Name       string `json:"name"`
			RecipeID   string `json:"recipe_id"`
			RecipeName string `json:"recipe_name"`
			Category   string `json:"category"`
			// Quantity is the units to add; 0 means 1.
			Quantity int `json:"quantity"`
		} `json:"items"`
		Meals []itemizeMeal `json:"meals"`
	}
	if _, err := httpx.DecodeBody(r, &payload); err != nil {
		httpx.ValidationError(w, "Invalid request body")
		return
	}
	if len(payload.Items) > maxItemizeItems || len(payload.Meals) > maxItemizeItems {
		httpx.ValidationError(w, "Too many items")
		return
	}
	for _, it := range payload.Items {
		if it.Quantity < 0 || it.Quantity > maxItemizeQuantity {
			httpx.ValidationError(w, "Invalid quantity")
			return
		}
		if len(it.Name) > maxItemizeText || len(it.RecipeID) > maxItemizeText ||
			len(it.RecipeName) > maxItemizeText || len(it.Category) > maxItemizeText {
			httpx.ValidationError(w, "Item text too long")
			return
		}
	}
	dates := make([]time.Time, len(payload.Meals))
	for i, m := range payload.Meals {
		d, err := httpx.ParseDate(m.Date)
		if err != nil {
			httpx.ValidationError(w, "Invalid date")
			return
		}
		dates[i] = d
	}

	// created, bumped and marked are what an undo has to reverse.
	added, bumpCount := 0, 0
	created := []uuid.UUID{}
	createdSections := []uuid.UUID{}
	bumped := []itemizeBumped{}
	marked := []itemizeMarked{}
	isCreated := map[uuid.UUID]bool{}
	isBumped := map[uuid.UUID]bool{}
	batch := models.NewID()
	err := a.DB.Transaction(func(tx *gorm.DB) error {
		placements := []grocery.Placement{}
		for _, it := range payload.Items {
			if name := strings.TrimSpace(it.Name); name != "" {
				placements = append(placements, grocery.Placement{Name: name, Category: it.Category})
			}
		}
		if err := grocery.LockPlacements(tx, placements); err != nil {
			return err
		}
		var open []*models.GroceryItem
		if err := tx.Where("checked = ?", false).Order("position asc, id asc").Find(&open).Error; err != nil {
			return err
		}
		for i, it := range payload.Items {
			name := strings.TrimSpace(it.Name)
			if name == "" {
				continue
			}
			units := max(it.Quantity, 1)
			row, prev, err := bumpUnchecked(tx, open, name, units)
			if err != nil {
				return err
			}
			if row != nil {
				if err := linkMealieUnits(tx, batch, i, row.Name, it.RecipeID, it.RecipeName, units); err != nil {
					return err
				}
				bumpCount++
				// A row is reported once, with its quantity from before this request.
				if !isCreated[row.ID] && !isBumped[row.ID] {
					isBumped[row.ID] = true
					bumped = append(bumped, itemizeBumped{ID: row.ID, PreviousQuantity: prev})
				}
				continue
			}
			if !hasOpenRow(open, name) {
				// Links left by a deleted row of this name must not attach to the new one;
				// an undone batch's links stay for its redo.
				if err := tx.Where("mp_name = ? AND mp_checked = ? AND undone_at IS NULL",
					keyOf(name, false).name, false).Delete(&models.MealieLink{}).Error; err != nil {
					return err
				}
			}
			row, newSection, err := createItemizedRow(tx, name, it.Category, units)
			if err != nil {
				return err
			}
			if newSection {
				createdSections = append(createdSections, row.SectionID)
			}
			if err := linkMealieUnits(tx, batch, i, row.Name, it.RecipeID, it.RecipeName, units); err != nil {
				return err
			}
			// Later names in this request must see the row just created.
			open = append(open, row)
			isCreated[row.ID] = true
			created = append(created, row.ID)
			added++
		}
		// A line with several recipes arrives once per recipe; it is marked once.
		seenMeal := map[string]bool{}
		for i, m := range payload.Meals {
			mk := httpx.FormatDate(dates[i]) + "|" + strconv.Itoa(m.LineIndex)
			if seenMeal[mk] {
				continue
			}
			seenMeal[mk] = true
			var note models.MealNote
			err := tx.Where("date = ?", dates[i]).First(&note).Error
			if errors.Is(err, gorm.ErrRecordNotFound) {
				continue
			} else if err != nil {
				return err
			}
			var item models.MealItem
			err = tx.Where("meal_note_id = ? AND line_index = ?", note.ID, m.LineIndex).First(&item).Error
			if errors.Is(err, gorm.ErrRecordNotFound) {
				continue
			} else if err != nil {
				return err
			}
			// Read before Update: gorm writes the new value back into item.
			was := item.Itemized
			if err := tx.Model(&item).Update("itemized", true).Error; err != nil {
				return err
			}
			marked = append(marked, itemizeMarked{
				itemizeMeal: itemizeMeal{Date: httpx.FormatDate(dates[i]), LineIndex: m.LineIndex},
				WasItemized: was,
			})
		}
		return nil
	})
	if err != nil {
		httpx.WriteError(w, err)
		return
	}

	a.relinkMealie(nil)
	sections, err := a.loadGrocerySections()
	if err != nil {
		httpx.WriteError(w, err)
		return
	}
	result := grocerySectionsJSON(a.DB, sections)
	if added+bumpCount > 0 {
		a.broadcast("grocery.updated", J{
			"action": "replaced", "sections": result,
			"pushDetail": itemizeDetail(added, bumpCount),
		}, r)
	}
	for _, m := range marked {
		a.broadcast("item.updated", J{"date": m.Date, "line_index": m.LineIndex, "itemized": true}, r)
	}
	if bumpCount > 0 {
		a.recipeKeeperKick()
	}
	// marked lists only the meal lines that exist and were flagged.
	httpx.WriteJSON(w, http.StatusOK, J{
		"sections": result, "created": created, "created_sections": createdSections, "bumped": bumped, "marked": marked, "batch": batch.String(),
	})
}

// handleItemizeAttribution hides (undone) or restores the Mealie attribution
// one itemize request added. An unknown batch is a no-op, so a queued undo
// of a pruned batch still succeeds.
func (a *App) handleItemizeAttribution(w http.ResponseWriter, r *http.Request, _ *session.UserInfo) {
	batch, err := httpx.ParseUUID(r.PathValue("batch"))
	if err != nil {
		httpx.WriteError(w, err)
		return
	}
	var payload struct {
		Undone *bool `json:"undone"`
	}
	if _, err := httpx.DecodeBody(r, &payload); err != nil || payload.Undone == nil {
		httpx.ValidationError(w, "undone is required")
		return
	}
	var undoneAt any
	if *payload.Undone {
		undoneAt = a.now()
	}
	if err := a.DB.Model(&models.MealieLink{}).Where("batch = ?", batch).
		Update("undone_at", undoneAt).Error; err != nil {
		httpx.WriteError(w, err)
		return
	}
	a.relinkMealie(nil)
	sections, err := a.loadGrocerySections()
	if err != nil {
		httpx.WriteError(w, err)
		return
	}
	result := grocerySectionsJSON(a.DB, sections)
	// Broadcast without the push/activity path: only attribution changed.
	a.Broadcaster.BroadcastEvent("grocery.updated", J{"action": "replaced", "sections": result}, httpx.SourceID(r))
	httpx.WriteJSON(w, http.StatusOK, J{"sections": result})
}

// Request bounds: lines (and meals) per request, units per line, bytes per text field.
const (
	maxItemizeItems    = 500
	maxItemizeQuantity = 999
	maxItemizeText     = 500
)

// linkMealieUnits attributes units of the row named name to a Mealie recipe
// in one link; a blank recipe id adds nothing. The title is the synced one,
// else recipeName.
func linkMealieUnits(tx *gorm.DB, batch uuid.UUID, seq int, name, recipeID, recipeName string, units int) error {
	recipeID = strings.TrimSpace(recipeID)
	if recipeID == "" {
		return nil
	}
	var rec models.MealieRecipe
	if tx.Where("id = ?", recipeID).Limit(1).Find(&rec).RowsAffected > 0 {
		recipeName = rec.Name
	}
	k := keyOf(name, false)
	return tx.Create(&models.MealieLink{
		Batch: batch, MPName: k.name, MPChecked: false, Units: units,
		RecipeID: recipeID, RecipeName: strings.TrimSpace(recipeName), CreatedAt: models.NowUTC(), Seq: seq,
	}).Error
}

func hasOpenRow(open []*models.GroceryItem, name string) bool {
	want := keyOf(name, false).name
	for _, row := range open {
		if keyOf(row.Name, false).name == want {
			return true
		}
	}
	return false
}

// itemizeDetail phrases the notification, e.g. "added 3 items, updated 2 items from recipes".
func itemizeDetail(added, bumped int) string {
	var parts []string
	if added > 0 {
		parts = append(parts, "added "+countNoun(added, "item"))
	}
	if bumped > 0 {
		parts = append(parts, "updated "+countNoun(bumped, "item"))
	}
	return strings.Join(parts, ", ") + " from recipes"
}

// bumpUnchecked adds units to the first open row of the same name whose
// quantity is a plain count and returns it with its prior quantity; nil means none qualifies.
func bumpUnchecked(tx *gorm.DB, open []*models.GroceryItem, name string, units int) (*models.GroceryItem, *string, error) {
	want := strings.ToLower(name)
	for _, row := range open {
		if strings.ToLower(strings.TrimSpace(row.Name)) != want {
			continue
		}
		n, ok := grocery.Count(row.Quantity)
		if !ok {
			continue
		}
		prev := row.Quantity
		grocery.SetQuantity(row, n+units)
		err := tx.Model(&models.GroceryItem{}).Where("id = ?", row.ID).
			Updates(map[string]any{"quantity": row.Quantity, "updated_at": models.NowUTC()}).Error
		if err != nil {
			return nil, nil, err
		}
		return row, prev, nil
	}
	return nil, nil, nil
}

// createItemizedRow appends a row of units in the item's remembered section,
// else its source category, else "Uncategorized", with its remembered store;
// newSection reports that the section was created for it.
func createItemizedRow(tx *gorm.DB, name, category string, units int) (row *models.GroceryItem, newSection bool, err error) {
	sectionID, newSection, err := grocery.PlaceSection(tx, name, category, models.NowUTC())
	if err != nil {
		return nil, false, err
	}
	var maxPos, maxGlobal struct{ P int }
	if err := tx.Model(&models.GroceryItem{}).Select("COALESCE(MAX(position), -1) AS p").
		Where("section_id = ?", sectionID).Scan(&maxPos).Error; err != nil {
		return nil, false, err
	}
	if err := tx.Model(&models.GroceryItem{}).
		Select("COALESCE(MAX(global_position), -1) AS p").Scan(&maxGlobal).Error; err != nil {
		return nil, false, err
	}
	row = &models.GroceryItem{
		SectionID:      sectionID,
		Name:           name,
		Position:       maxPos.P + 1,
		GlobalPosition: maxGlobal.P + 1,
		StoreID:        storeDefaultFor(tx, name),
	}
	grocery.SetQuantity(row, units)
	return row, newSection, tx.Create(row).Error
}
