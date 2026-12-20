package app

import (
	"errors"
	"net/http"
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
			Name string `json:"name"`
		} `json:"items"`
		Meals []itemizeMeal `json:"meals"`
	}
	if _, err := httpx.DecodeBody(r, &payload); err != nil {
		httpx.ValidationError(w, "Invalid request body")
		return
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
	bumped := []itemizeBumped{}
	marked := []itemizeMarked{}
	isCreated := map[uuid.UUID]bool{}
	isBumped := map[uuid.UUID]bool{}
	err := a.DB.Transaction(func(tx *gorm.DB) error {
		var open []*models.GroceryItem
		if err := tx.Where("checked = ?", false).Order("position asc, id asc").Find(&open).Error; err != nil {
			return err
		}
		for _, it := range payload.Items {
			name := strings.TrimSpace(it.Name)
			if name == "" {
				continue
			}
			row, prev, err := bumpUnchecked(tx, open, name)
			if err != nil {
				return err
			}
			if row != nil {
				bumpCount++
				// A row is reported once, with its quantity from before this request.
				if !isCreated[row.ID] && !isBumped[row.ID] {
					isBumped[row.ID] = true
					bumped = append(bumped, itemizeBumped{ID: row.ID, PreviousQuantity: prev})
				}
				continue
			}
			row, err = createItemizedRow(tx, name)
			if err != nil {
				return err
			}
			// Later names in this request must see the row just created.
			open = append(open, row)
			isCreated[row.ID] = true
			created = append(created, row.ID)
			added++
		}
		for i, m := range payload.Meals {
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
	httpx.WriteJSON(w, http.StatusOK, J{"sections": result, "created": created, "bumped": bumped, "marked": marked})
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

// bumpUnchecked adds one unit to the first open row of the same name whose
// quantity is a plain count and returns it with its prior quantity; nil means none qualifies.
func bumpUnchecked(tx *gorm.DB, open []*models.GroceryItem, name string) (*models.GroceryItem, *string, error) {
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
		grocery.SetQuantity(row, n+1)
		err := tx.Model(&models.GroceryItem{}).Where("id = ?", row.ID).
			Updates(map[string]any{"quantity": row.Quantity, "updated_at": models.NowUTC()}).Error
		if err != nil {
			return nil, nil, err
		}
		return row, prev, nil
	}
	return nil, nil, nil
}

// createItemizedRow appends a one-unit row in the item's remembered section
// (else "Uncategorized") with its remembered store.
func createItemizedRow(tx *gorm.DB, name string) (*models.GroceryItem, error) {
	sectionID, err := grocery.PlaceSection(tx, name, models.NowUTC())
	if err != nil {
		return nil, err
	}
	var maxPos, maxGlobal struct{ P int }
	if err := tx.Model(&models.GroceryItem{}).Select("COALESCE(MAX(position), -1) AS p").
		Where("section_id = ?", sectionID).Scan(&maxPos).Error; err != nil {
		return nil, err
	}
	if err := tx.Model(&models.GroceryItem{}).
		Select("COALESCE(MAX(global_position), -1) AS p").Scan(&maxGlobal).Error; err != nil {
		return nil, err
	}
	row := &models.GroceryItem{
		SectionID:      sectionID,
		Name:           name,
		Position:       maxPos.P + 1,
		GlobalPosition: maxGlobal.P + 1,
		StoreID:        storeDefaultFor(tx, name),
	}
	return row, tx.Create(row).Error
}
