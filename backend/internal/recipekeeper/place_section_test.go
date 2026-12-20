package recipekeeper

import (
	"errors"
	"testing"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"

	"mealplanner/internal/models"
)

// A placement failure falls back to Uncategorized instead of failing the batch.
func TestInboundPlacementErrorFallsBackToUncategorized(t *testing.T) {
	db := testDB(t)
	r := testReconciler(t, db)
	prev := placeSectionFn
	placeSectionFn = func(*gorm.DB, string, string, time.Time) (uuid.UUID, bool, error) {
		return uuid.Nil, false, errors.New("boom")
	}
	t.Cleanup(func() { placeSectionFn = prev })

	if _, err := r.ApplyInbound([]ShoppingListItem{rkItem("srv-1", "Basil"), rkItem("srv-2", "Lime")}); err != nil {
		t.Fatalf("ApplyInbound: %v", err)
	}
	for _, n := range []string{"Basil", "Lime"} {
		row := itemByName(t, db, n, false)
		if row == nil {
			t.Fatalf("%s was not imported", n)
		}
		assertSectionName(t, db, row.SectionID, "Uncategorized")
	}
}

// A section created for a row that then fails to save is not left behind.
func TestInboundRowFailureLeavesNoCreatedSection(t *testing.T) {
	db := testDB(t)
	r := testReconciler(t, db)
	setCategory(t, db, "Basil", "Herbs")
	if err := db.Callback().Create().Before("gorm:create").Register("fail_items", func(tx *gorm.DB) {
		if tx.Statement.Table == "grocery_items" {
			tx.AddError(errors.New("boom"))
		}
	}); err != nil {
		t.Fatal(err)
	}

	if _, err := r.ApplyInbound([]ShoppingListItem{rkItem("srv-1", "Basil")}); err == nil {
		t.Fatal("expected the row failure to surface")
	}
	var n int64
	db.Model(&models.GrocerySection{}).Where("name = ?", "Herbs").Count(&n)
	if n != 0 {
		t.Error("Herbs section left behind without its row")
	}
}
