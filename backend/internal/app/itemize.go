package app

import (
	"errors"
	"net/http"
	"strings"
	"time"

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

	added, bumped := 0, 0
	marked := []itemizeMeal{}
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
			ok, err := bumpUnchecked(tx, open, name)
			if err != nil {
				return err
			}
			if ok {
				bumped++
				continue
			}
			row, err := createItemizedRow(tx, name)
			if err != nil {
				return err
			}
			// Later names in this request must see the row just created.
			open = append(open, row)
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
			res := tx.Model(&models.MealItem{}).
				Where("meal_note_id = ? AND line_index = ?", note.ID, m.LineIndex).
				Update("itemized", true)
			if res.Error != nil {
				return res.Error
			}
			if res.RowsAffected > 0 {
				marked = append(marked, itemizeMeal{Date: httpx.FormatDate(dates[i]), LineIndex: m.LineIndex})
			}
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
	if added+bumped > 0 {
		a.broadcast("grocery.updated", J{
			"action": "replaced", "sections": result,
			"pushDetail": itemizeDetail(added, bumped),
		}, r)
	}
	for _, m := range marked {
		a.broadcast("item.updated", J{"date": m.Date, "line_index": m.LineIndex, "itemized": true}, r)
	}
	if bumped > 0 {
		a.recipeKeeperKick()
	}
	// marked lists only the meal lines that exist and were flagged.
	httpx.WriteJSON(w, http.StatusOK, J{"sections": result, "marked": marked})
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
// quantity is a plain count; false means none qualifies.
func bumpUnchecked(tx *gorm.DB, open []*models.GroceryItem, name string) (bool, error) {
	want := strings.ToLower(name)
	for _, row := range open {
		if strings.ToLower(strings.TrimSpace(row.Name)) != want {
			continue
		}
		n, ok := grocery.Count(row.Quantity)
		if !ok {
			continue
		}
		grocery.SetQuantity(row, n+1)
		err := tx.Model(&models.GroceryItem{}).Where("id = ?", row.ID).
			Updates(map[string]any{"quantity": row.Quantity, "updated_at": models.NowUTC()}).Error
		return err == nil, err
	}
	return false, nil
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
