package models

import (
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"
)

// MealieRecipe caches a Mealie recipe's identity; the table is replaced
// wholesale on each sync.
type MealieRecipe struct {
	ID       string    `gorm:"type:text;primaryKey"`
	Slug     string    `gorm:"type:text"`
	Name     string    `gorm:"type:text;index"`
	SyncedAt time.Time `gorm:"type:timestamp"`
}

// MealieLink attributes Units units of a grocery row to a Mealie recipe. Like
// RecipeKeeperLink it addresses the row by collapse key (MPName normalized,
// MPChecked), so links survive the id churn of PUT /api/grocery.
// DetachedAt is set while no row has the key; UndoneAt while its itemize is undone.
type MealieLink struct {
	ID         uuid.UUID `gorm:"type:uuid;primaryKey"`
	Batch      uuid.UUID `gorm:"type:uuid;index"`
	MPName     string    `gorm:"type:text;index"`
	MPChecked  bool      `gorm:"index"`
	RecipeID   string    `gorm:"type:text"`
	RecipeName string    `gorm:"type:text"`
	CreatedAt  time.Time
	Seq        int // order within one itemize request
	Units      int `gorm:"not null;default:1"`
	DetachedAt *time.Time
	UndoneAt   *time.Time
}

func (m *MealieLink) BeforeCreate(_ *gorm.DB) error {
	if m.ID == uuid.Nil {
		m.ID = NewID()
	}
	return nil
}
