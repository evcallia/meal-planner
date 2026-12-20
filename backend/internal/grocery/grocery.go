// Package grocery holds grocery-row rules shared by the app handlers and the
// Recipe Keeper sync: quantity as a unit count, and section placement.
package grocery

import (
	"strconv"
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
	var sec models.GrocerySection
	if err := db.First(&sec, "LOWER(name) = LOWER(?)", "uncategorized").Error; err == nil {
		return sec.ID, nil
	}
	var maxPos struct{ P int }
	db.Model(&models.GrocerySection{}).
		Select("COALESCE(MAX(position), -1) AS p").Scan(&maxPos)
	sec = models.GrocerySection{ID: models.NewID(), Name: "Uncategorized", Position: maxPos.P + 1, CreatedAt: now}
	if err := db.Create(&sec).Error; err != nil {
		return uuid.Nil, err
	}
	return sec.ID, nil
}

// PlaceSection picks the section for a new item: its remembered section,
// else "Uncategorized".
func PlaceSection(db *gorm.DB, name string, now time.Time) (uuid.UUID, error) {
	if id, ok := DefaultSection(db, name); ok {
		return id, nil
	}
	return UncategorizedSection(db, now)
}
