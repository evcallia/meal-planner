// Package grocery holds grocery-row rules shared by the app handlers and the
// Recipe Keeper sync: quantity as a unit count, and section placement.
package grocery

import (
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

// DefaultSection returns the section remembered for an item name, if that
// section still exists.
func DefaultSection(db *gorm.DB, name string) (uuid.UUID, bool) {
	var def models.ItemDefault
	if err := db.First(&def, "LOWER(item_name) = LOWER(?)", name).Error; err != nil ||
		def.SectionName == nil || *def.SectionName == "" {
		return uuid.Nil, false
	}
	var sec models.GrocerySection
	if err := db.First(&sec, "LOWER(name) = LOWER(?)", *def.SectionName).Error; err != nil {
		return uuid.Nil, false
	}
	return sec.ID, true
}

// UncategorizedSection returns the "Uncategorized" section, appending it if missing.
func UncategorizedSection(db *gorm.DB, now time.Time) (uuid.UUID, error) {
	id, _, err := EnsureSection(db, "Uncategorized", now)
	return id, err
}

// EnsureSection returns the section with this name (case-insensitive),
// appending it after the last section if missing; created reports that.
func EnsureSection(db *gorm.DB, name string, now time.Time) (id uuid.UUID, created bool, err error) {
	var sec models.GrocerySection
	if err := db.First(&sec, "LOWER(name) = LOWER(?)", name).Error; err == nil {
		return sec.ID, false, nil
	}
	var maxPos struct{ P int }
	db.Model(&models.GrocerySection{}).
		Select("COALESCE(MAX(position), -1) AS p").Scan(&maxPos)
	sec = models.GrocerySection{ID: models.NewID(), Name: name, Position: maxPos.P + 1, CreatedAt: now}
	if err := db.Create(&sec).Error; err != nil {
		return uuid.Nil, false, err
	}
	return sec.ID, true, nil
}

// PlaceSection picks the section for a new item: its remembered section,
// created if missing, else "Uncategorized"; created reports a new section.
func PlaceSection(db *gorm.DB, name string, now time.Time) (uuid.UUID, bool, error) {
	var def models.ItemDefault
	if err := db.First(&def, "LOWER(item_name) = LOWER(?)", name).Error; err == nil &&
		def.SectionName != nil && strings.TrimSpace(*def.SectionName) != "" {
		return EnsureSection(db, strings.TrimSpace(*def.SectionName), now)
	}
	return EnsureSection(db, "Uncategorized", now)
}
