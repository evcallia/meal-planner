package app

import (
	"errors"
	"fmt"
	"net/http/httptest"
	"strings"
	"testing"

	"gorm.io/gorm"

	"mealplanner/internal/grocery"
	"mealplanner/internal/mealie"
	"mealplanner/internal/models"
)

func newItemizeApp(t *testing.T) *testApp {
	t.Helper()
	ta := newTestApp(t)
	enableMealie(t, ta, &fakeMealie{})
	return ta
}

func itemize(t *testing.T, ta *testApp, names []string, meals []map[string]any) *result {
	t.Helper()
	items := make([]map[string]any, 0, len(names))
	for _, n := range names {
		items = append(items, map[string]any{"name": n})
	}
	if meals == nil {
		meals = []map[string]any{}
	}
	resp := ta.POST("/api/grocery/itemize", map[string]any{"items": items, "meals": meals})
	if resp.Status != 200 {
		t.Fatalf("itemize status = %d: %s", resp.Status, resp.Body)
	}
	return resp
}

func groceryRows(t *testing.T, ta *testApp, name string) []models.GroceryItem {
	t.Helper()
	var rows []models.GroceryItem
	if err := ta.App.DB.Where("LOWER(name) = LOWER(?)", name).Order("position, id").Find(&rows).Error; err != nil {
		t.Fatal(err)
	}
	return rows
}

func sectionName(t *testing.T, ta *testApp, item models.GroceryItem) string {
	t.Helper()
	var sec models.GrocerySection
	if err := ta.App.DB.First(&sec, "id = ?", item.SectionID).Error; err != nil {
		t.Fatal(err)
	}
	return sec.Name
}

func qty(item models.GroceryItem) string {
	if item.Quantity == nil {
		return "<nil>"
	}
	return *item.Quantity
}

func TestItemizeCreatesNewItem(t *testing.T) {
	ta := newItemizeApp(t)
	seedGrocerySection(t, ta, "Produce", 0)
	c := ta.Collect(TestSub)
	resp := itemize(t, ta, []string{"  Shallot "}, nil)

	rows := groceryRows(t, ta, "Shallot")
	if len(rows) != 1 {
		t.Fatalf("rows = %v", rows)
	}
	if rows[0].Name != "Shallot" || rows[0].Quantity != nil || rows[0].Checked {
		t.Errorf("row = %+v qty=%s", rows[0], qty(rows[0]))
	}
	if got := sectionName(t, ta, rows[0]); got != "Uncategorized" {
		t.Errorf("section = %q", got)
	}
	// sections is the full list, the same shape grocery.updated "replaced" carries.
	body := resp.Obj()
	if secs, _ := body["sections"].([]any); len(secs) != 2 {
		t.Errorf("response sections: %s", resp.Body)
	}
	if marked, ok := body["marked"].([]any); !ok || len(marked) != 0 {
		t.Errorf("response marked: %s", resp.Body)
	}
	events := c.Events()
	if n := countEventsOfType(events, "grocery.updated"); n != 1 {
		t.Fatalf("grocery.updated events = %d", n)
	}
	for _, e := range events {
		if e["type"] != "grocery.updated" {
			continue
		}
		p := e["payload"].(map[string]any)
		if p["action"] != "replaced" || len(p["sections"].([]any)) != 2 {
			t.Errorf("payload = %v", p)
		}
		if _, leaked := p["pushDetail"]; leaked {
			t.Errorf("pushDetail leaked: %v", p)
		}
	}
}

func TestItemizeIncrementsEmptyQuantity(t *testing.T) {
	ta := newItemizeApp(t)
	sec := seedGrocerySection(t, ta, "Produce", 0)
	seedGroceryItem(t, ta, sec.ID, "Red pepper", 0, false)
	itemize(t, ta, []string{"Red pepper"}, nil)

	rows := groceryRows(t, ta, "Red pepper")
	if len(rows) != 1 || qty(rows[0]) != "2" {
		t.Fatalf("rows = %+v", rows)
	}
}

func TestItemizeIncrementsInteger(t *testing.T) {
	ta := newItemizeApp(t)
	sec := seedGrocerySection(t, ta, "Produce", 0)
	it := seedGroceryItem(t, ta, sec.ID, "Red Pepper", 0, false)
	ta.App.DB.Model(it).Update("quantity", "3")
	itemize(t, ta, []string{"red pepper "}, nil)

	rows := groceryRows(t, ta, "Red pepper")
	if len(rows) != 1 || qty(rows[0]) != "4" || rows[0].Name != "Red Pepper" {
		t.Fatalf("rows = %+v", rows)
	}
}

func TestItemizeFreeTextQuantityAddsRow(t *testing.T) {
	ta := newItemizeApp(t)
	sec := seedGrocerySection(t, ta, "Meat", 0)
	it := seedGroceryItem(t, ta, sec.ID, "Ground beef", 0, false)
	ta.App.DB.Model(it).Update("quantity", "2 lbs")
	itemize(t, ta, []string{"Ground beef"}, nil)

	rows := groceryRows(t, ta, "Ground beef")
	if len(rows) != 2 {
		t.Fatalf("rows = %+v", rows)
	}
	var free, fresh int
	for _, r := range rows {
		switch qty(r) {
		case "2 lbs":
			free++
		case "<nil>":
			fresh++
		}
	}
	if free != 1 || fresh != 1 {
		t.Errorf("quantities = %s / %s", qty(rows[0]), qty(rows[1]))
	}
}

func TestItemizeBumpsCountableSiblingOfFreeText(t *testing.T) {
	ta := newItemizeApp(t)
	sec := seedGrocerySection(t, ta, "Meat", 0)
	it := seedGroceryItem(t, ta, sec.ID, "Ground beef", 0, false)
	ta.App.DB.Model(it).Update("quantity", "2 lbs")
	itemize(t, ta, []string{"Ground beef", "Ground beef"}, nil)

	got := map[string]int{}
	for _, r := range groceryRows(t, ta, "Ground beef") {
		got[qty(r)]++
	}
	if len(got) != 2 || got["2 lbs"] != 1 || got["2"] != 1 {
		t.Fatalf("quantities = %v", got)
	}
}

func TestItemizeIgnoresCheckedMatch(t *testing.T) {
	ta := newItemizeApp(t)
	sec := seedGrocerySection(t, ta, "Produce", 0)
	seedGroceryItem(t, ta, sec.ID, "Onion", 0, true)
	itemize(t, ta, []string{"Onion"}, nil)

	rows := groceryRows(t, ta, "Onion")
	if len(rows) != 2 {
		t.Fatalf("rows = %+v", rows)
	}
	for _, r := range rows {
		if r.Quantity != nil {
			t.Errorf("row %+v quantity = %s", r, qty(r))
		}
	}
	var unchecked int64
	ta.App.DB.Model(&models.GroceryItem{}).Where("name = ? AND checked = ?", "Onion", false).Count(&unchecked)
	if unchecked != 1 {
		t.Errorf("unchecked rows = %d", unchecked)
	}
}

func TestItemizeSameNameTwiceInOneRequest(t *testing.T) {
	ta := newItemizeApp(t)
	itemize(t, ta, []string{"Lime", "lime"}, nil)

	rows := groceryRows(t, ta, "Lime")
	if len(rows) != 1 || qty(rows[0]) != "2" {
		t.Fatalf("rows = %+v", rows)
	}
}

func TestItemizeMarksMealLines(t *testing.T) {
	ta := newItemizeApp(t)
	note := seedMealNote(t, ta)
	ta.App.DB.Create(&models.MealItem{MealNoteID: note.ID, LineIndex: 0, Itemized: false})
	ta.App.DB.Create(&models.MealItem{MealNoteID: note.ID, LineIndex: 1, Itemized: false})
	c := ta.Collect(TestSub)
	resp := itemize(t, ta, []string{"Oats"}, []map[string]any{
		{"date": "2024-02-15", "line_index": 1},
		{"date": "2024-02-15", "line_index": 7},
		{"date": "2024-03-01", "line_index": 0},
	})

	var items []models.MealItem
	ta.App.DB.Where("meal_note_id = ?", note.ID).Order("line_index").Find(&items)
	if len(items) != 2 || items[0].Itemized || !items[1].Itemized {
		t.Fatalf("items = %+v", items)
	}
	var notes int64
	ta.App.DB.Model(&models.MealNote{}).Count(&notes)
	if notes != 1 {
		t.Errorf("meal notes = %d, missing dates must not be created", notes)
	}
	var got []map[string]any
	for _, e := range c.Events() {
		if e["type"] == "item.updated" {
			got = append(got, e["payload"].(map[string]any))
		}
	}
	if len(got) != 1 || got[0]["date"] != "2024-02-15" || got[0]["line_index"] != float64(1) || got[0]["itemized"] != true {
		t.Errorf("item.updated payloads = %v", got)
	}
	marked, _ := resp.Obj()["marked"].([]any)
	if len(marked) != 1 {
		t.Fatalf("marked = %s", resp.Body)
	}
	if m := marked[0].(map[string]any); m["date"] != "2024-02-15" || m["line_index"] != float64(1) || m["was_itemized"] != false || len(m) != 3 {
		t.Errorf("marked = %v", m)
	}
}

// The response says what to reverse: rows created, rows bumped with their
// quantity before the request, and each meal line's flag before it was set.
func TestItemizeReportsWhatChanged(t *testing.T) {
	ta := newItemizeApp(t)
	sec := seedGrocerySection(t, ta, "Produce", 0)
	pepper := seedGroceryItem(t, ta, sec.ID, "Red pepper", 0, false)
	ta.App.DB.Model(pepper).Update("quantity", "3")
	lime := seedGroceryItem(t, ta, sec.ID, "Lime", 1, false)
	note := seedMealNote(t, ta)
	ta.App.DB.Create(&models.MealItem{MealNoteID: note.ID, LineIndex: 0, Itemized: false})
	ta.App.DB.Create(&models.MealItem{MealNoteID: note.ID, LineIndex: 1, Itemized: true})
	resp := itemize(t, ta, []string{"Red pepper", "red pepper", "Shallot", "shallot", "Lime"}, []map[string]any{
		{"date": "2024-02-15", "line_index": 0},
		{"date": "2024-02-15", "line_index": 1},
	})
	body := resp.Obj()

	shallot := groceryRows(t, ta, "Shallot")
	if len(shallot) != 1 {
		t.Fatalf("shallot rows = %+v", shallot)
	}
	created, _ := body["created"].([]any)
	if len(created) != 1 || created[0] != shallot[0].ID.String() {
		t.Errorf("created = %v", body["created"])
	}
	bumped, _ := body["bumped"].([]any)
	if len(bumped) != 2 {
		t.Fatalf("bumped = %v", body["bumped"])
	}
	want := map[string]any{pepper.ID.String(): "3", lime.ID.String(): nil}
	for _, b := range bumped {
		m := b.(map[string]any)
		prev, ok := want[m["id"].(string)]
		if !ok || m["previous_quantity"] != prev || len(m) != 2 {
			t.Errorf("bumped entry = %v", m)
		}
		delete(want, m["id"].(string))
	}
	marked, _ := body["marked"].([]any)
	if len(marked) != 2 {
		t.Fatalf("marked = %v", body["marked"])
	}
	for i, wasItemized := range []bool{false, true} {
		m := marked[i].(map[string]any)
		if m["line_index"] != float64(i) || m["was_itemized"] != wasItemized {
			t.Errorf("marked[%d] = %v", i, m)
		}
	}
}

func TestItemizeEmptyChangeListsAreArrays(t *testing.T) {
	ta := newItemizeApp(t)
	resp := itemize(t, ta, []string{" "}, nil)
	body := resp.Obj()
	for _, k := range []string{"created", "bumped", "marked"} {
		if v, ok := body[k].([]any); !ok || len(v) != 0 {
			t.Errorf("%s = %v", k, body[k])
		}
	}
}

func TestItemizeRejectsBadDate(t *testing.T) {
	ta := newItemizeApp(t)
	resp := ta.POST("/api/grocery/itemize", map[string]any{
		"items": []map[string]any{{"name": "Oats"}},
		"meals": []map[string]any{{"date": "soon", "line_index": 0}},
	})
	if resp.Status != 422 {
		t.Fatalf("status = %d", resp.Status)
	}
	if rows := groceryRows(t, ta, "Oats"); len(rows) != 0 {
		t.Errorf("rows = %+v", rows)
	}
}

func TestItemizeUsesItemDefaultSection(t *testing.T) {
	ta := newItemizeApp(t)
	seedGrocerySection(t, ta, "Produce", 0)
	store := models.Store{Name: "Market"}
	if err := ta.App.DB.Create(&store).Error; err != nil {
		t.Fatal(err)
	}
	ta.App.DB.Create(&models.ItemDefault{ItemName: "cilantro", SectionName: strp("produce"), StoreID: &store.ID})
	itemize(t, ta, []string{"Cilantro"}, nil)

	rows := groceryRows(t, ta, "Cilantro")
	if len(rows) != 1 {
		t.Fatalf("rows = %+v", rows)
	}
	if got := sectionName(t, ta, rows[0]); got != "Produce" {
		t.Errorf("section = %q", got)
	}
	if rows[0].StoreID == nil || *rows[0].StoreID != store.ID {
		t.Errorf("store = %v", rows[0].StoreID)
	}
	var n int64
	ta.App.DB.Model(&models.GrocerySection{}).Where("name = ?", "Uncategorized").Count(&n)
	if n != 0 {
		t.Errorf("Uncategorized created needlessly")
	}
}

// A remembered section that is not on the list is created at the end, once,
// and reported so undo can remove it; so is "Uncategorized".
func TestItemizeCreatesMissingRememberedSection(t *testing.T) {
	ta := newItemizeApp(t)
	seedGrocerySection(t, ta, "Dairy", 0)
	ta.App.DB.Create(&models.ItemDefault{ItemName: "onion", SectionName: strp("Produce")})
	ta.App.DB.Create(&models.ItemDefault{ItemName: "cilantro", SectionName: strp("produce")})
	resp := itemize(t, ta, []string{"Onion", "Cilantro", "Mystery"}, nil)

	var produce []models.GrocerySection
	ta.App.DB.Where("LOWER(name) = ?", "produce").Find(&produce)
	if len(produce) != 1 || produce[0].Name != "Produce" || produce[0].Position != 1 {
		t.Fatalf("produce sections = %+v", produce)
	}
	for _, n := range []string{"Onion", "Cilantro"} {
		if got := sectionName(t, ta, groceryRows(t, ta, n)[0]); got != "Produce" {
			t.Errorf("%s section = %q", n, got)
		}
	}
	var unc models.GrocerySection
	ta.App.DB.First(&unc, "name = ?", "Uncategorized")
	if unc.Position != 2 {
		t.Errorf("uncategorized position = %d", unc.Position)
	}
	got, _ := resp.Obj()["created_sections"].([]any)
	if len(got) != 2 || got[0] != produce[0].ID.String() || got[1] != unc.ID.String() {
		t.Errorf("created_sections = %v", resp.Obj()["created_sections"])
	}
}

// With no remembered section the item's source category is used, created if
// missing, and remembered; a remembered section still wins.
func TestItemizeUsesCategoryWhenNothingRemembered(t *testing.T) {
	ta := newItemizeApp(t)
	seedGrocerySection(t, ta, "Dairy", 0)
	ta.App.DB.Create(&models.ItemDefault{ItemName: "onion", SectionName: strp("Dairy")})
	resp := ta.POST("/api/grocery/itemize", map[string]any{
		"items": []map[string]any{
			{"name": "Basil", "category": " Herbs "},
			{"name": "Onion", "category": "Vegetables"},
			{"name": "Mystery", "category": ""},
		},
		"meals": []map[string]any{},
	})
	if resp.Status != 200 {
		t.Fatalf("status = %d: %s", resp.Status, resp.Body)
	}
	for name, want := range map[string]string{"Basil": "Herbs", "Onion": "Dairy", "Mystery": "Uncategorized"} {
		if got := sectionName(t, ta, groceryRows(t, ta, name)[0]); got != want {
			t.Errorf("%s section = %q, want %q", name, got, want)
		}
	}
	var n int64
	ta.App.DB.Model(&models.GrocerySection{}).Where("name = ?", "Vegetables").Count(&n)
	if n != 0 {
		t.Error("Vegetables created though onion has a remembered section")
	}
	if got, _ := resp.Obj()["created_sections"].([]any); len(got) != 2 {
		t.Errorf("created_sections = %v", got)
	}
	for item, want := range map[string]string{"basil": "Herbs", "onion": "Dairy"} {
		if row, ok := findItemDefault(ta, item); !ok || row.SectionName == nil || *row.SectionName != want {
			t.Errorf("%s default section = %v, want %s", item, row.SectionName, want)
		}
	}
	if _, ok := findItemDefault(ta, "mystery"); ok {
		t.Error("an Uncategorized placement was remembered")
	}
}

// Itemize takes every section-name lock it needs up front, in sorted order.
func TestItemizeLocksSectionNamesSortedUpFront(t *testing.T) {
	ta := newItemizeApp(t)
	ta.App.DB.Create(&models.ItemDefault{ItemName: "onion", SectionName: strp("Produce")})
	var keys []string
	prev := grocery.LockSectionName
	grocery.LockSectionName = func(_ *gorm.DB, key string) error {
		keys = append(keys, key)
		return nil
	}
	t.Cleanup(func() { grocery.LockSectionName = prev })

	resp := ta.POST("/api/grocery/itemize", map[string]any{
		"items": []map[string]any{
			{"name": "Mystery"}, {"name": "Onion"}, {"name": "Basil", "category": "Herbs"}, {"name": "  "},
		},
		"meals": []map[string]any{},
	})
	if resp.Status != 200 {
		t.Fatalf("status = %d: %s", resp.Status, resp.Body)
	}
	want := []string{"herbs", "produce", "uncategorized"}
	if len(keys) < len(want) || strings.Join(keys[:len(want)], ",") != strings.Join(want, ",") {
		t.Fatalf("lock keys = %v, want %v first", keys, want)
	}
}

func TestItemizeExistingSectionsAreNotReported(t *testing.T) {
	ta := newItemizeApp(t)
	seedGrocerySection(t, ta, "Uncategorized", 0)
	resp := itemize(t, ta, []string{"Mystery"}, nil)
	if got, ok := resp.Obj()["created_sections"].([]any); !ok || len(got) != 0 {
		t.Errorf("created_sections = %v", resp.Obj()["created_sections"])
	}
}

func TestItemizeSkipsBlankNames(t *testing.T) {
	ta := newItemizeApp(t)
	itemize(t, ta, []string{"", "   "}, nil)

	var n int64
	ta.App.DB.Model(&models.GroceryItem{}).Count(&n)
	if n != 0 {
		t.Errorf("items = %d", n)
	}
}

func TestItemizeRejectsCrossOrigin(t *testing.T) {
	ta := newItemizeApp(t)
	req := httptest.NewRequest("POST", "/api/grocery/itemize", strings.NewReader(`{"items":[{"name":"Oats"}]}`))
	req.Header.Set("Origin", "https://evil.example")
	req.AddCookie(ta.Cookie)
	rec := httptest.NewRecorder()
	ta.h.ServeHTTP(rec, req)
	if rec.Code != 403 {
		t.Fatalf("status = %d", rec.Code)
	}
	if rows := groceryRows(t, ta, "Oats"); len(rows) != 0 {
		t.Errorf("rows = %+v", rows)
	}
}

func TestItemizeRoute404WhenOff(t *testing.T) {
	ta := newTestApp(t)
	resp := ta.POST("/api/grocery/itemize", map[string]any{"items": []map[string]any{{"name": "Oats"}}})
	if resp.Status != 404 {
		t.Fatalf("status = %d", resp.Status)
	}
}

func TestItemizeDetail(t *testing.T) {
	cases := []struct {
		added, bumped int
		want          string
	}{
		{3, 0, "added 3 items from recipes"},
		{0, 1, "updated 1 item from recipes"},
		{3, 2, "added 3 items, updated 2 items from recipes"},
	}
	for _, c := range cases {
		if got := itemizeDetail(c.added, c.bumped); got != c.want {
			t.Errorf("itemizeDetail(%d, %d) = %q, want %q", c.added, c.bumped, got, c.want)
		}
	}
}

func TestIngredientsResolvesSlugById(t *testing.T) {
	ta := newTestApp(t)
	f := &fakeMealie{ingredients: []mealie.Line{{Text: "1 onion", Label: "Produce"}, {Text: "2 limes"}}}
	enableMealie(t, ta, f)
	ta.App.DB.Create(&models.MealieRecipe{ID: "r1", Slug: "tacos-v2", Name: "Tacos"})

	resp := ta.GET("/api/mealie/recipes/r1/ingredients")
	if resp.Status != 200 {
		t.Fatalf("status = %d: %s", resp.Status, resp.Body)
	}
	lines, _ := resp.Obj()["lines"].([]any)
	labels, _ := resp.Obj()["labels"].([]any)
	if f.gotSlug != "tacos-v2" || len(lines) != 2 || lines[1] != "2 limes" ||
		len(labels) != 2 || labels[0] != "Produce" || labels[1] != "" {
		t.Errorf("slug = %q body = %s", f.gotSlug, resp.Body)
	}
}

func TestIngredientsEmptyIsList(t *testing.T) {
	ta := newTestApp(t)
	enableMealie(t, ta, &fakeMealie{})
	ta.App.DB.Create(&models.MealieRecipe{ID: "r1", Slug: "tacos", Name: "Tacos"})
	if resp := ta.GET("/api/mealie/recipes/r1/ingredients"); string(resp.Body) != `{"details":[],"headers":[],"labels":[],"lines":[],"plurals":[],"quantities":[],"subrecipes":[]}`+"\n" {
		t.Errorf("body = %q", resp.Body)
	}
}

func TestIngredientsIncludeSubrecipes(t *testing.T) {
	ta := newTestApp(t)
	f := &fakeMealie{
		ingredients: []mealie.Line{{Text: "Lettuce"}},
		subrecipes: []mealie.Subrecipe{
			{ID: "d1", Name: "Dressing", Hint: "1/4 cup dressing", Path: []string{}, Lines: []mealie.Line{{Text: "Olive oil", Label: "Pantry"}}},
			{ID: "x9", Name: "Croutons", Path: []string{"Dressing"}, Lines: []mealie.Line{}, Err: mealie.SubNotFound},
		},
	}
	enableMealie(t, ta, f)
	ta.App.DB.Create(&models.MealieRecipe{ID: "r1", Slug: "salad", Name: "Salad"})
	resp := ta.GET("/api/mealie/recipes/r1/ingredients")
	want := `{"details":[""],"headers":[""],"labels":[""],"lines":["Lettuce"],"plurals":[""],"quantities":[0],"subrecipes":[` +
		`{"details":[""],"error":"","headers":[""],"hint":"1/4 cup dressing","id":"d1","labels":["Pantry"],"lines":["Olive oil"],"name":"Dressing","path":[],"plurals":[""],"quantities":[0]},` +
		`{"details":[],"error":"not_found","headers":[],"hint":"","id":"x9","labels":[],"lines":[],"name":"Croutons","path":["Dressing"],"plurals":[],"quantities":[]}]}` + "\n"
	if resp.Status != 200 || string(resp.Body) != want {
		t.Errorf("status = %d body = %s", resp.Status, resp.Body)
	}
}

func TestIngredientsUnknownId404(t *testing.T) {
	ta := newTestApp(t)
	f := &fakeMealie{}
	enableMealie(t, ta, f)
	if resp := ta.GET("/api/mealie/recipes/nope/ingredients"); resp.Status != 404 {
		t.Fatalf("status = %d", resp.Status)
	}
	if f.gotSlug != "" {
		t.Errorf("Mealie called with %q", f.gotSlug)
	}
}

func TestIngredientsRefAsksMealieForUnsyncedId(t *testing.T) {
	ta := newTestApp(t)
	f := &fakeMealie{ingredients: []mealie.Line{{Text: "Oil"}}}
	enableMealie(t, ta, f)
	resp := ta.GET("/api/mealie/recipes/d1/ingredients?ref=1")
	if resp.Status != 200 || f.gotSlug != "d1" {
		t.Fatalf("status = %d slug = %q", resp.Status, f.gotSlug)
	}
	ta.App.DB.Create(&models.MealieRecipe{ID: "d1", Slug: "dressing", Name: "Dressing"})
	if ta.GET("/api/mealie/recipes/d1/ingredients?ref=1"); f.gotSlug != "dressing" {
		t.Errorf("synced slug not used: %q", f.gotSlug)
	}
}

func TestIngredientsRefRejectsBadIds(t *testing.T) {
	ta := newTestApp(t)
	f := &fakeMealie{}
	enableMealie(t, ta, f)
	// A raw ".." is cleaned by the router into a redirect before the handler runs.
	if resp := ta.GET("/api/mealie/recipes/../ingredients?ref=1"); resp.Status == 200 {
		t.Errorf("..: status = %d", resp.Status)
	}
	for _, id := range []string{"%2e%2e", "%2E%2E", "a.b", "Dressing", "a%20b", "a%2Fb", strings.Repeat("a", 201)} {
		if resp := ta.GET("/api/mealie/recipes/" + id + "/ingredients?ref=1"); resp.Status != 400 {
			t.Errorf("%q: status = %d", id, resp.Status)
		}
	}
	if f.gotSlug != "" {
		t.Errorf("Mealie called with %q", f.gotSlug)
	}
	for _, id := range []string{"0b6c1d2e-3f40-4a5b-8c6d-7e8f9a0b1c2d", "0B6C1D2E-3F40-4A5B-8C6D-7E8F9A0B1C2D", "dizzy-cook-dressing"} {
		if resp := ta.GET("/api/mealie/recipes/" + id + "/ingredients?ref=1"); resp.Status != 200 {
			t.Errorf("%q: status = %d", id, resp.Status)
		}
	}
}

func TestIngredientsRefMealie404Is404(t *testing.T) {
	ta := newTestApp(t)
	enableMealie(t, ta, &fakeMealie{ingErr: fmt.Errorf("x: %w", mealie.ErrNotFound)})
	if resp := ta.GET("/api/mealie/recipes/d1/ingredients?ref=1"); resp.Status != 404 {
		t.Fatalf("status = %d", resp.Status)
	}
}

func TestIngredientsMealieError502(t *testing.T) {
	ta := newTestApp(t)
	enableMealie(t, ta, &fakeMealie{ingErr: errors.New("boom")})
	ta.App.DB.Create(&models.MealieRecipe{ID: "r1", Slug: "tacos", Name: "Tacos"})
	resp := ta.GET("/api/mealie/recipes/r1/ingredients")
	if resp.Status != 502 || resp.Obj()["detail"] == nil {
		t.Fatalf("status = %d body = %s", resp.Status, resp.Body)
	}
}

func TestIngredientsRoute404WhenOff(t *testing.T) {
	ta := newTestApp(t)
	if resp := ta.GET("/api/mealie/recipes/r1/ingredients"); resp.Status != 404 {
		t.Fatalf("status = %d", resp.Status)
	}
}

const multiRecipeNotes = `Soup<div><a href="https://m.example/g/home/r/salmon" class="mealie-recipe mr-s1" target="_blank" rel="noopener">Salmon</a> + <a href="https://m.example/g/home/r/rice" class="mealie-recipe mr-r2" target="_blank" rel="noopener">Rice</a></div>`

// Two recipes of one line itemized together: both attribute their rows, the
// line is marked once and reported with its flag from before the request.
func TestItemizeMarksMultiRecipeLineOnce(t *testing.T) {
	ta := newItemizeApp(t)
	seedMealieRecipe(t, ta, "s1", "Salmon")
	seedMealieRecipe(t, ta, "r2", "Rice")
	if res := ta.PUT("/api/days/2024-02-15/notes", map[string]any{"notes": multiRecipeNotes}); res.Status >= 400 {
		t.Fatalf("put notes = %d: %s", res.Status, res.Body)
	}
	c := ta.Collect(TestSub)
	resp := ta.POST("/api/grocery/itemize", map[string]any{
		"items": []map[string]any{line("Lemon", "s1", "Salmon"), line("Lemon", "r2", "Rice"), line("Basmati", "r2", "Rice")},
		"meals": []map[string]any{{"date": "2024-02-15", "line_index": 1}, {"date": "2024-02-15", "line_index": 1}},
	})
	if resp.Status != 200 {
		t.Fatalf("itemize = %d: %s", resp.Status, resp.Body)
	}

	marked, _ := resp.Obj()["marked"].([]any)
	if len(marked) != 1 {
		t.Fatalf("marked = %v", marked)
	}
	if m := marked[0].(map[string]any); m["line_index"] != float64(1) || m["was_itemized"] != false {
		t.Errorf("marked = %v", m)
	}
	var items []models.MealItem
	ta.App.DB.Order("line_index").Find(&items)
	if len(items) != 2 || items[0].Itemized || !items[1].Itemized {
		t.Fatalf("items = %+v", items)
	}
	updates := 0
	for _, e := range c.Events() {
		if e["type"] == "item.updated" {
			updates++
		}
	}
	if updates != 1 {
		t.Errorf("item.updated events = %d", updates)
	}
	if got := refsOf(listedItem(t, ta, "Lemon", false)); !sameRefs(got, []ref{{"mealie:s1", "Salmon", 1}, {"mealie:r2", "Rice", 1}}) {
		t.Errorf("Lemon refs = %v", got)
	}
}

// Unlinking one recipe of an itemized line keeps the line itemized.
func TestUnlinkOneOfTwoRecipesKeepsItemized(t *testing.T) {
	ta := newItemizeApp(t)
	if res := ta.PUT("/api/days/2024-02-15/notes", map[string]any{"notes": multiRecipeNotes}); res.Status >= 400 {
		t.Fatalf("put notes = %d: %s", res.Status, res.Body)
	}
	itemize(t, ta, []string{"Lemon"}, []map[string]any{{"date": "2024-02-15", "line_index": 1}})
	unlinked := strings.Replace(multiRecipeNotes,
		`<a href="https://m.example/g/home/r/rice" class="mealie-recipe mr-r2" target="_blank" rel="noopener">Rice</a>`, "Rice", 1)
	if res := ta.PUT("/api/days/2024-02-15/notes", map[string]any{"notes": unlinked}); res.Status >= 400 {
		t.Fatalf("put notes = %d: %s", res.Status, res.Body)
	}
	var items []models.MealItem
	ta.App.DB.Order("line_index").Find(&items)
	if len(items) != 2 || items[0].Itemized || !items[1].Itemized {
		t.Fatalf("items = %+v", items)
	}
}
