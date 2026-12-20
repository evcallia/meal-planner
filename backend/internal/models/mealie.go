package models

import "time"

// MealieRecipe caches a Mealie recipe's identity; the table is replaced
// wholesale on each sync.
type MealieRecipe struct {
	ID       string    `gorm:"type:text;primaryKey"`
	Slug     string    `gorm:"type:text"`
	Name     string    `gorm:"type:text;index"`
	SyncedAt time.Time `gorm:"type:timestamp"`
}
