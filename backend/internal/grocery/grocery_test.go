package grocery

import (
	"reflect"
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
	prev := LockSectionName
	LockSectionName = func(tx *gorm.DB, key string) error {
		keys = append(keys, key)
		return nil
	}
	t.Cleanup(func() { LockSectionName = prev })

	if _, _, err := EnsureSection(g, "  Canned Goods ", time.Now()); err != nil {
		t.Fatal(err)
	}
	if len(keys) != 1 || keys[0] != "canned goods" {
		t.Fatalf("lock keys = %v", keys)
	}
}

// A row placed by the source category teaches item_defaults that section,
// keeping a remembered store; a remembered section or Uncategorized does not.
func TestPlaceSectionLearnsTheCategory(t *testing.T) {
	g := sectionDB(t)
	g.Create(&models.GrocerySection{ID: models.NewID(), Name: "Herbs", Position: 0})
	store := models.Store{ID: models.NewID(), Name: "Market"}
	g.Create(&store)
	g.Create(&models.ItemDefault{ID: models.NewID(), ItemName: "basil", StoreID: &store.ID})
	pantry := "Pantry"
	g.Create(&models.ItemDefault{ID: models.NewID(), ItemName: "rice", SectionName: &pantry})
	now := time.Now()

	for _, c := range [][2]string{{"Basil", "herbs"}, {"Lime", " Produce "}, {"Rice", "Grains"}, {"Mystery", ""}} {
		if _, _, err := PlaceSection(g, c[0], c[1], now); err != nil {
			t.Fatal(err)
		}
	}
	want := map[string]string{"basil": "Herbs", "lime": "Produce", "rice": "Pantry"}
	for item, sec := range want {
		var d models.ItemDefault
		if err := g.First(&d, "item_name = ?", item).Error; err != nil || d.SectionName == nil || *d.SectionName != sec {
			t.Errorf("%s default = %+v (%v), want %s", item, d.SectionName, err, sec)
		}
	}
	var basil models.ItemDefault
	g.First(&basil, "item_name = ?", "basil")
	if basil.StoreID == nil || *basil.StoreID != store.ID {
		t.Errorf("basil store = %v", basil.StoreID)
	}
	var n int64
	g.Model(&models.ItemDefault{}).Where("item_name = ?", "mystery").Count(&n)
	if n != 0 {
		t.Error("Uncategorized placement was learned")
	}
}

func TestPlaceSectionDoesNotLearnUncategorized(t *testing.T) {
	g := sectionDB(t)
	if _, _, err := PlaceSection(g, "Mystery", " UNCATEGORIZED ", time.Now()); err != nil {
		t.Fatal(err)
	}
	var n int64
	g.Model(&models.ItemDefault{}).Where("item_name = ?", "mystery").Count(&n)
	if n != 0 {
		t.Error("an Uncategorized category was remembered")
	}
}

// Locks for every section the items could be placed in are taken once each,
// in sorted order, so concurrent placements cannot deadlock.
func TestLockPlacementsTakesSortedKeys(t *testing.T) {
	g := sectionDB(t)
	produce := " Produce "
	g.Create(&models.ItemDefault{ID: models.NewID(), ItemName: "onion", SectionName: &produce})
	var keys []string
	prev := LockSectionName
	LockSectionName = func(_ *gorm.DB, key string) error {
		keys = append(keys, key)
		return nil
	}
	t.Cleanup(func() { LockSectionName = prev })

	err := LockPlacements(g, []Placement{
		{Name: "Mystery"}, {Name: "Onion", Category: "Veg"}, {Name: "Basil", Category: "herbs"}, {Name: "Lime", Category: " Herbs"},
	})
	if err != nil {
		t.Fatal(err)
	}
	if want := []string{"herbs", "produce", "uncategorized"}; !reflect.DeepEqual(keys, want) {
		t.Fatalf("keys = %v, want %v", keys, want)
	}
}
