package app

import (
	"log"
	"time"

	"gorm.io/gorm"

	"mealplanner/internal/models"
	"mealplanner/internal/recipekeeper"
)

// mealieLinkRetention is how long links of a deleted row or an undone itemize
// are kept, so an undo of the delete or a redo of the itemize brings them back.
const mealieLinkRetention = 24 * time.Hour

// mealieRefPrefix keeps Mealie ref ids apart from Recipe Keeper recipe ids.
const mealieRefPrefix = "mealie:"

type rowKey struct {
	name    string
	checked bool
}

func keyOf(name string, checked bool) rowKey {
	return rowKey{recipekeeper.NormalizeName(name), checked}
}

// mealieRefsByKey groups active Mealie links into refs keyed by
// recipekeeper.RowKey; keys nil loads every key.
func mealieRefsByKey(db *gorm.DB, keys []rowKey) map[string][]recipekeeper.RecipeRef {
	out := map[string][]recipekeeper.RecipeRef{}
	q := db.Where("undone_at IS NULL")
	if keys != nil {
		if len(keys) == 0 {
			return out
		}
		or := db.Where("1 = 0")
		for _, k := range keys {
			or = or.Or("mp_name = ? AND mp_checked = ?", k.name, k.checked)
		}
		q = q.Where(or)
	}
	var links []models.MealieLink
	if err := q.Order("created_at asc, seq asc").Find(&links).Error; err != nil || len(links) == 0 {
		return out
	}
	ids := make([]string, 0, len(links))
	seenID := map[string]bool{}
	for _, l := range links {
		if !seenID[l.RecipeID] {
			seenID[l.RecipeID] = true
			ids = append(ids, l.RecipeID)
		}
	}
	var recipes []models.MealieRecipe
	db.Where("id IN ?", ids).Find(&recipes)
	titles := make(map[string]string, len(recipes))
	for _, rec := range recipes {
		titles[rec.ID] = rec.Name
	}
	idx := map[string]int{}
	for _, l := range links {
		k := recipekeeper.RowKey(l.MPName, l.MPChecked)
		dedupe := k + "|" + l.RecipeID
		units := max(l.Units, 1)
		if i, seen := idx[dedupe]; seen {
			out[k][i].Count += units
			continue
		}
		title, ok := titles[l.RecipeID]
		if !ok {
			title = l.RecipeName
		}
		idx[dedupe] = len(out[k])
		out[k] = append(out[k], recipekeeper.RecipeRef{ID: mealieRefPrefix + l.RecipeID, Title: title, Count: units})
	}
	return out
}

// retargetMealieLinks moves links when a row is renamed or checked in place.
func retargetMealieLinks(db *gorm.DB, from, to rowKey) {
	if from == to {
		return
	}
	if err := db.Model(&models.MealieLink{}).
		Where("mp_name = ? AND mp_checked = ?", from.name, from.checked).
		Updates(map[string]any{"mp_name": to.name, "mp_checked": to.checked}).Error; err != nil {
		log.Printf("mealie: retarget links: %v", err)
	}
}

// presentKeys returns the keys that have at least one grocery row.
func presentKeys(db *gorm.DB) (map[rowKey]bool, error) {
	var rows []struct {
		Name    string
		Checked bool
	}
	if err := db.Model(&models.GroceryItem{}).Select("name, checked").Scan(&rows).Error; err != nil {
		return nil, err
	}
	out := make(map[rowKey]bool, len(rows))
	for _, r := range rows {
		out[keyOf(r.Name, r.Checked)] = true
	}
	return out, nil
}

// relinkMealie marks the given keys' links detached or attached by whether a
// row has the key (nil: every key), then deletes links detached or undone
// for longer than mealieLinkRetention. Failures are logged, never surfaced.
func (a *App) relinkMealie(keys []rowKey) {
	if err := relinkMealie(a.DB, a.now(), keys); err != nil {
		log.Printf("mealie: relink: %v", err)
	}
}

func relinkMealie(db *gorm.DB, now time.Time, keys []rowKey) error {
	present, err := presentKeys(db)
	if err != nil {
		return err
	}
	if keys == nil {
		var all []struct {
			MPName    string
			MPChecked bool
		}
		if err := db.Model(&models.MealieLink{}).Distinct("mp_name", "mp_checked").Scan(&all).Error; err != nil {
			return err
		}
		for _, k := range all {
			keys = append(keys, rowKey{k.MPName, k.MPChecked})
		}
	}
	for _, k := range keys {
		q := db.Model(&models.MealieLink{}).Where("mp_name = ? AND mp_checked = ?", k.name, k.checked)
		if present[k] {
			err = q.Where("detached_at IS NOT NULL").Update("detached_at", nil).Error
		} else {
			err = q.Where("detached_at IS NULL").Update("detached_at", now).Error
		}
		if err != nil {
			return err
		}
	}
	cutoff := now.Add(-mealieLinkRetention)
	if err := db.Where("undone_at < ?", cutoff).Delete(&models.MealieLink{}).Error; err != nil {
		return err
	}
	var stale []models.MealieLink
	if err := db.Where("detached_at < ?", cutoff).Find(&stale).Error; err != nil {
		return err
	}
	for _, l := range stale {
		if present[rowKey{l.MPName, l.MPChecked}] {
			continue
		}
		if err := db.Delete(&l).Error; err != nil {
			return err
		}
	}
	return nil
}
