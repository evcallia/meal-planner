package grocery

import (
	"testing"
	"time"

	"gorm.io/gorm"

	"mealplanner/internal/db"
	"mealplanner/internal/models"
)

func sectionDB(t *testing.T) *gorm.DB {
	t.Helper()
	g, err := db.OpenSQLiteMemory()
	if err != nil {
		t.Fatal(err)
	}
	if err := db.CreateAll(g); err != nil {
		t.Fatal(err)
	}
	return g
}

func TestEnsureSectionMatchesTrimmedNames(t *testing.T) {
	g := sectionDB(t)
	existing := models.GrocerySection{ID: models.NewID(), Name: " Produce ", Position: 0}
	g.Create(&existing)

	id, created, err := EnsureSection(g, "  produce", time.Now())
	if err != nil || created || id != existing.ID {
		t.Fatalf("got %v created=%v err=%v, want existing", id, created, err)
	}
	id, created, err = EnsureSection(g, "  Herbs ", time.Now())
	var sec models.GrocerySection
	g.First(&sec, "id = ?", id)
	if err != nil || !created || sec.Name != "Herbs" || sec.Position != 1 {
		t.Fatalf("created %+v created=%v err=%v", sec, created, err)
	}
}

// Creation takes the per-name lock inside a transaction, keyed on the
// normalized name, before looking the section up.
func TestEnsureSectionLocksTheNormalizedName(t *testing.T) {
	g := sectionDB(t)
	var keys []string
	prev := lockSectionName
	lockSectionName = func(tx *gorm.DB, key string) error {
		keys = append(keys, key)
		return nil
	}
	t.Cleanup(func() { lockSectionName = prev })

	if _, _, err := EnsureSection(g, "  Canned Goods ", time.Now()); err != nil {
		t.Fatal(err)
	}
	if len(keys) != 1 || keys[0] != "canned goods" {
		t.Fatalf("lock keys = %v", keys)
	}
}
