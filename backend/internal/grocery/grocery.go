// Package grocery holds grocery-row rules shared by the app handlers and the
// Recipe Keeper sync: quantity as a unit count, and section placement.
package grocery

import (
	"errors"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"

	"mealplanner/internal/models"
)

// Count reads a quantity as a unit count. Absent or empty is 1; ok is false
// for anything that is not a positive integer ("2 lbs", "0").
func Count(q *string) (n int, ok bool) {
	if q == nil || *q == "" {
		return 1, true
	}
	n, err := strconv.Atoi(*q)
	if err != nil || n < 1 {
		return 0, false
	}
	return n, true
}

// QuantityOf is Count with any non-count text read as 1.
func QuantityOf(item *models.GroceryItem) int {
	if n, ok := Count(item.Quantity); ok {
		return n
	}
	return 1
}

// SetQuantity stores n units; one unit is stored as no quantity.
func SetQuantity(item *models.GroceryItem, n int) {
	if n <= 1 {
		item.Quantity = nil
		return
	}
	s := strconv.Itoa(n)
	item.Quantity = &s
}

// UncategorizedSection returns the "Uncategorized" section, appending it if missing.
func UncategorizedSection(db *gorm.DB, now time.Time) (uuid.UUID, error) {
	id, _, err := EnsureSection(db, "Uncategorized", now)
	return id, err
}

// EnsureSection returns the section with this name (trimmed, any case),
// appending it after the last section if missing; created reports that.
func EnsureSection(db *gorm.DB, name string, now time.Time) (id uuid.UUID, created bool, err error) {
	name = strings.TrimSpace(name)
	key := strings.ToLower(name)
	err = db.Transaction(func(tx *gorm.DB) error {
		if err := LockSectionName(tx, key); err != nil {
			return err
		}
		var sec models.GrocerySection
		if err := tx.First(&sec, "LOWER(TRIM(name)) = ?", key).Error; err == nil {
			id = sec.ID
			return nil
		}
		var maxPos struct{ P int }
		if err := tx.Model(&models.GrocerySection{}).
			Select("COALESCE(MAX(position), -1) AS p").Scan(&maxPos).Error; err != nil {
			return err
		}
		sec = models.GrocerySection{ID: models.NewID(), Name: name, Position: maxPos.P + 1, CreatedAt: now}
		if err := tx.Create(&sec).Error; err != nil {
			return err
		}
		id, created = sec.ID, true
		return nil
	})
	if err != nil {
		return uuid.Nil, false, err
	}
	return id, created, nil
}

// LockSectionName serializes section creation per name until the transaction
// ends. Postgres only; SQLite runs one writer at a time anyway.
var LockSectionName = func(tx *gorm.DB, key string) error {
	if tx.Dialector.Name() != "postgres" {
		return nil
	}
	return tx.Exec("SELECT pg_advisory_xact_lock(hashtext(?))", "grocery_section:"+key).Error
}

// PlaceSection picks the section for a new item: its remembered section,
// else the source's category (blank for none), else "Uncategorized". The
// chosen section is created when missing; created reports that.
func PlaceSection(db *gorm.DB, name, category string, now time.Time) (uuid.UUID, bool, error) {
	section, fromCategory := sectionNameFor(db, name, category)
	id, created, err := EnsureSection(db, section, now)
	if err != nil || !fromCategory {
		return id, created, err
	}
	// Remember the category's section; any remembered store is kept.
	var sec models.GrocerySection
	if err := db.First(&sec, "id = ?", id).Error; err != nil {
		return uuid.Nil, false, err
	}
	return id, created, UpsertSectionDefault(db, name, sec.Name)
}

// sectionNameFor names the section PlaceSection uses; fromCategory reports
// that it came from the source category.
func sectionNameFor(db *gorm.DB, name, category string) (section string, fromCategory bool) {
	var def models.ItemDefault
	if err := db.First(&def, "LOWER(item_name) = LOWER(?)", name).Error; err == nil &&
		def.SectionName != nil && strings.TrimSpace(*def.SectionName) != "" {
		return strings.TrimSpace(*def.SectionName), false
	}
	if c := strings.TrimSpace(category); c != "" && !strings.EqualFold(c, "Uncategorized") {
		return c, true
	}
	return "Uncategorized", false
}

// Placement is an item about to be placed, with its source category.
type Placement struct{ Name, Category string }

// LockPlacements takes, in sorted order, the section-name locks placing these
// items needs, so callers placing several items cannot deadlock each other.
// Call it inside the transaction that places them.
func LockPlacements(tx *gorm.DB, items []Placement) error {
	seen := map[string]bool{}
	keys := []string{}
	for _, it := range items {
		section, _ := sectionNameFor(tx, strings.TrimSpace(it.Name), it.Category)
		if key := strings.ToLower(section); !seen[key] {
			seen[key] = true
			keys = append(keys, key)
		}
	}
	sort.Strings(keys)
	for _, key := range keys {
		if err := LockSectionName(tx, key); err != nil {
			return err
		}
	}
	return nil
}

// UpsertSectionDefault remembers sectionName for an item, keeping its store.
func UpsertSectionDefault(db *gorm.DB, itemName, sectionName string) error {
	normalized := strings.ToLower(strings.TrimSpace(itemName))
	var def models.ItemDefault
	err := db.Where("item_name = ?", normalized).First(&def).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return db.Create(&models.ItemDefault{ItemName: normalized, SectionName: &sectionName}).Error
	}
	if err != nil {
		return err
	}
	def.SectionName = &sectionName
	return db.Save(&def).Error
}
