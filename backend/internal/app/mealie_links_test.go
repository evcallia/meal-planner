package app

import (
	"testing"
	"time"

	"mealplanner/internal/models"
)

type ref struct {
	id    string
	title string
	count float64
}

func itemizeRecipes(t *testing.T, ta *testApp, items []map[string]any) *result {
	t.Helper()
	resp := ta.POST("/api/grocery/itemize", map[string]any{"items": items, "meals": []map[string]any{}})
	if resp.Status != 200 {
		t.Fatalf("itemize status = %d: %s", resp.Status, resp.Body)
	}
	return resp
}

func line(name, recipeID, recipeName string) map[string]any {
	return map[string]any{"name": name, "recipe_id": recipeID, "recipe_name": recipeName}
}

func seedMealieRecipe(t *testing.T, ta *testApp, id, name string) {
	t.Helper()
	if err := ta.App.DB.Save(&models.MealieRecipe{ID: id, Slug: id, Name: name}).Error; err != nil {
		t.Fatal(err)
	}
}

// listItem finds an item by name (and checked state) in a sections array.
func findItem(sections []any, name string, checked bool) map[string]any {
	for _, s := range sections {
		for _, it := range s.(map[string]any)["items"].([]any) {
			m := it.(map[string]any)
			if m["name"] == name && m["checked"] == checked {
				return m
			}
		}
	}
	return nil
}

func listedItem(t *testing.T, ta *testApp, name string, checked bool) map[string]any {
	t.Helper()
	return findItem(ta.GET("/api/grocery").List(), name, checked)
}

func refsOf(item map[string]any) []ref {
	if item == nil {
		return nil
	}
	var out []ref
	for _, r := range item["recipes"].([]any) {
		m := r.(map[string]any)
		out = append(out, ref{m["id"].(string), m["title"].(string), m["count"].(float64)})
	}
	return out
}

func sameRefs(got, want []ref) bool {
	if len(got) != len(want) {
		return false
	}
	for i := range got {
		if got[i] != want[i] {
			return false
		}
	}
	return true
}

func TestItemizeAttributesRowsToRecipes(t *testing.T) {
	ta := newItemizeApp(t)
	seedMealieRecipe(t, ta, "a1", "Tacos")
	seedMealieRecipe(t, ta, "b2", "Curry")
	sec := seedGrocerySection(t, ta, "Produce", 0)
	seedGroceryItem(t, ta, sec.ID, "Red pepper", 0, false)
	c := ta.Collect(TestSub)
	resp := itemizeRecipes(t, ta, []map[string]any{
		line("Red pepper", "a1", "Tacos"),
		line("red pepper", "b2", "Curry"),
		line("Green pepper", "a1", "Tacos"),
		line("Lime", "a1", "Tacos"),
		line("Lime", "a1", "Tacos"),
		line("Salt", "", ""),
	})

	if got := refsOf(listedItem(t, ta, "Red pepper", false)); !sameRefs(got, []ref{{"mealie:a1", "Tacos", 1}, {"mealie:b2", "Curry", 1}}) {
		t.Errorf("red pepper refs = %v", got)
	}
	if got := refsOf(listedItem(t, ta, "Green pepper", false)); !sameRefs(got, []ref{{"mealie:a1", "Tacos", 1}}) {
		t.Errorf("green pepper refs = %v", got)
	}
	if got := refsOf(listedItem(t, ta, "Lime", false)); !sameRefs(got, []ref{{"mealie:a1", "Tacos", 2}}) {
		t.Errorf("lime refs = %v", got)
	}
	if got := refsOf(listedItem(t, ta, "Salt", false)); len(got) != 0 {
		t.Errorf("salt refs = %v", got)
	}
	secs, _ := resp.Obj()["sections"].([]any)
	if got := refsOf(findItem(secs, "Lime", false)); len(got) != 1 {
		t.Errorf("response lime refs = %v", got)
	}
	for _, e := range c.Events() {
		if e["type"] == "grocery.updated" {
			p := e["payload"].(map[string]any)
			if got := refsOf(findItem(p["sections"].([]any), "Lime", false)); len(got) != 1 {
				t.Errorf("broadcast lime refs = %v", got)
			}
		}
	}
}

func TestMealieRefTitleFollowsCacheElseStoredName(t *testing.T) {
	ta := newItemizeApp(t)
	seedMealieRecipe(t, ta, "a1", "Tacos")
	itemizeRecipes(t, ta, []map[string]any{line("Lime", "a1", "Tacos"), line("Rice", "zz", "Old curry")})

	if got := refsOf(listedItem(t, ta, "Rice", false)); !sameRefs(got, []ref{{"mealie:zz", "Old curry", 1}}) {
		t.Errorf("rice refs = %v", got)
	}
	seedMealieRecipe(t, ta, "a1", "Street tacos")
	if got := refsOf(listedItem(t, ta, "Lime", false)); !sameRefs(got, []ref{{"mealie:a1", "Street tacos", 1}}) {
		t.Errorf("lime refs = %v", got)
	}
	ta.App.DB.Where("1 = 1").Delete(&models.MealieRecipe{})
	if got := refsOf(listedItem(t, ta, "Lime", false)); !sameRefs(got, []ref{{"mealie:a1", "Tacos", 1}}) {
		t.Errorf("lime refs after recipe gone = %v", got)
	}
}

func TestMealieRefsSitBesideRecipeKeeperRefs(t *testing.T) {
	ta := newItemizeApp(t)
	sec := seedGrocerySection(t, ta, "Produce", 0)
	seedGroceryItem(t, ta, sec.ID, "Lemon", 0, false)
	seedRecipeKeeperLink(t, ta, "Lemon", false, "rk-item-1", "a1", "RK pie")
	var before int64
	ta.App.DB.Model(&models.RecipeKeeperLink{}).Count(&before)
	itemizeRecipes(t, ta, []map[string]any{line("Lemon", "a1", "Tacos")})

	if got := refsOf(listedItem(t, ta, "Lemon", false)); !sameRefs(got, []ref{{"a1", "RK pie", 1}, {"mealie:a1", "Tacos", 1}}) {
		t.Errorf("lemon refs = %v", got)
	}
	var after int64
	ta.App.DB.Model(&models.RecipeKeeperLink{}).Count(&after)
	if after != before {
		t.Errorf("recipe keeper links %d -> %d", before, after)
	}
}

func TestMealieRefsFollowCheckOffRenameAndQuantity(t *testing.T) {
	ta := newItemizeApp(t)
	itemizeRecipes(t, ta, []map[string]any{line("Lime", "a1", "Tacos"), line("Lime", "a1", "Tacos")})
	id := listedItem(t, ta, "Lime", false)["id"].(string)

	if resp := ta.PATCH("/api/grocery/items/"+id, map[string]any{"quantity": "1"}); resp.Status != 200 {
		t.Fatalf("patch qty: %d", resp.Status)
	}
	if got := refsOf(listedItem(t, ta, "Lime", false)); !sameRefs(got, []ref{{"mealie:a1", "Tacos", 2}}) {
		t.Errorf("after decrease = %v", got)
	}
	ta.PATCH("/api/grocery/items/"+id, map[string]any{"checked": true})
	if got := refsOf(listedItem(t, ta, "Lime", true)); len(got) != 1 {
		t.Errorf("after check-off = %v", got)
	}
	ta.PATCH("/api/grocery/items/"+id, map[string]any{"checked": false, "name": "Key lime"})
	if got := refsOf(listedItem(t, ta, "Key lime", false)); len(got) != 1 {
		t.Errorf("after rename = %v", got)
	}
}

func TestMealieRefsSurviveDeleteUndoAndClearUndo(t *testing.T) {
	ta := newItemizeApp(t)
	itemizeRecipes(t, ta, []map[string]any{line("Lime", "a1", "Tacos")})
	lime := listedItem(t, ta, "Lime", false)
	sectionID := lime["section_id"].(string)

	ta.DELETE("/api/grocery/items/" + lime["id"].(string))
	ta.POST("/api/grocery/items", map[string]any{"section_id": sectionID, "name": "Lime"})
	if got := refsOf(listedItem(t, ta, "Lime", false)); len(got) != 1 {
		t.Errorf("after delete + re-add = %v", got)
	}

	ta.DELETE("/api/grocery/items?mode=all")
	ta.PUT("/api/grocery", map[string]any{"sections": []map[string]any{{
		"name": "Produce", "items": []map[string]any{{"name": "Lime", "quantity": nil, "checked": false, "store_id": nil}},
	}}})
	if got := refsOf(listedItem(t, ta, "Lime", false)); len(got) != 1 {
		t.Errorf("after clear + replace = %v", got)
	}
}

func TestMealieRefsOfDeletedRowsExpire(t *testing.T) {
	ta := newItemizeApp(t)
	now := enableMealie(t, ta, &fakeMealie{})
	itemizeRecipes(t, ta, []map[string]any{line("Lime", "a1", "Tacos")})
	lime := listedItem(t, ta, "Lime", false)
	ta.DELETE("/api/grocery/items/" + lime["id"].(string))

	*now = now.Add(mealieLinkRetention + time.Minute)
	itemizeRecipes(t, ta, []map[string]any{line("Salt", "", "")})
	ta.POST("/api/grocery/items", map[string]any{"section_id": lime["section_id"], "name": "Lime"})
	if got := refsOf(listedItem(t, ta, "Lime", false)); len(got) != 0 {
		t.Errorf("expired refs came back: %v", got)
	}
	var n int64
	ta.App.DB.Model(&models.MealieLink{}).Count(&n)
	if n != 0 {
		t.Errorf("links left = %d", n)
	}
}

func TestItemizeNewRowDropsStaleLinksOfItsKey(t *testing.T) {
	ta := newItemizeApp(t)
	itemizeRecipes(t, ta, []map[string]any{line("Lime", "a1", "Tacos")})
	ta.DELETE("/api/grocery/items/" + listedItem(t, ta, "Lime", false)["id"].(string))
	itemizeRecipes(t, ta, []map[string]any{line("Lime", "b2", "Curry")})

	if got := refsOf(listedItem(t, ta, "Lime", false)); !sameRefs(got, []ref{{"mealie:b2", "Curry", 1}}) {
		t.Errorf("lime refs = %v", got)
	}
}

func TestItemizeUndoAndRedoAttribution(t *testing.T) {
	ta := newItemizeApp(t)
	sec := seedGrocerySection(t, ta, "Produce", 0)
	seedGroceryItem(t, ta, sec.ID, "Red pepper", 0, false)
	first := itemizeRecipes(t, ta, []map[string]any{line("Red pepper", "b2", "Curry")})
	resp := itemizeRecipes(t, ta, []map[string]any{line("Red pepper", "a1", "Tacos")})
	batch, _ := resp.Obj()["batch"].(string)
	if batch == "" || batch == first.Obj()["batch"] {
		t.Fatalf("batch = %q", batch)
	}

	c := ta.Collect(TestSub)
	undo := ta.PATCH("/api/grocery/itemize/"+batch, map[string]any{"undone": true})
	if undo.Status != 200 {
		t.Fatalf("undo status = %d: %s", undo.Status, undo.Body)
	}
	want := []ref{{"mealie:b2", "Curry", 1}}
	if got := refsOf(listedItem(t, ta, "Red pepper", false)); !sameRefs(got, want) {
		t.Errorf("after undo = %v", got)
	}
	if got := refsOf(findItem(undo.Obj()["sections"].([]any), "Red pepper", false)); !sameRefs(got, want) {
		t.Errorf("undo response = %v", got)
	}
	if n := countEventsOfType(c.Events(), "grocery.updated"); n != 1 {
		t.Errorf("grocery.updated events = %d", n)
	}

	ta.PATCH("/api/grocery/itemize/"+batch, map[string]any{"undone": false})
	if got := refsOf(listedItem(t, ta, "Red pepper", false)); !sameRefs(got, []ref{{"mealie:b2", "Curry", 1}, {"mealie:a1", "Tacos", 1}}) {
		t.Errorf("after redo = %v", got)
	}
}

func TestItemizeAttributionPatchValidates(t *testing.T) {
	ta := newItemizeApp(t)
	if resp := ta.PATCH("/api/grocery/itemize/not-a-uuid", map[string]any{"undone": true}); resp.Status != 422 {
		t.Errorf("bad id status = %d", resp.Status)
	}
	if resp := ta.PATCH("/api/grocery/itemize/00000000-0000-0000-0000-000000000001", map[string]any{}); resp.Status != 422 {
		t.Errorf("missing undone status = %d", resp.Status)
	}
	if resp := ta.PATCH("/api/grocery/itemize/00000000-0000-0000-0000-000000000001", map[string]any{"undone": true}); resp.Status != 200 {
		t.Errorf("unknown batch status = %d", resp.Status)
	}
}

func TestItemizeAttributionWorksWithMealieOff(t *testing.T) {
	ta := newTestApp(t)
	resp := ta.PATCH("/api/grocery/itemize/00000000-0000-0000-0000-000000000001", map[string]any{"undone": true})
	if resp.Status != 200 {
		t.Fatalf("status = %d", resp.Status)
	}
}

// An undone batch's links outlive a new itemize of the same name, so its redo still works.
func TestItemizeNewRowKeepsUndoneBatchLinks(t *testing.T) {
	ta := newItemizeApp(t)
	first := itemizeRecipes(t, ta, []map[string]any{line("Shallot", "a1", "Tacos")})
	batch := first.Obj()["batch"].(string)
	ta.DELETE("/api/grocery/items/" + listedItem(t, ta, "Shallot", false)["id"].(string))
	ta.PATCH("/api/grocery/itemize/"+batch, map[string]any{"undone": true})
	itemizeRecipes(t, ta, []map[string]any{line("Shallot", "b2", "Curry")})

	ta.PATCH("/api/grocery/itemize/"+batch, map[string]any{"undone": false})
	if got := refsOf(listedItem(t, ta, "Shallot", false)); !sameRefs(got, []ref{{"mealie:a1", "Tacos", 1}, {"mealie:b2", "Curry", 1}}) {
		t.Errorf("shallot refs = %v", got)
	}
}

// A row deleted outside the handlers (Recipe Keeper sync) leaves links never marked detached.
func TestItemizeNewRowDropsLinksOfRowDeletedBySync(t *testing.T) {
	ta := newItemizeApp(t)
	itemizeRecipes(t, ta, []map[string]any{line("Lime", "a1", "Tacos")})
	ta.App.DB.Where("LOWER(name) = ?", "lime").Delete(&models.GroceryItem{})
	itemizeRecipes(t, ta, []map[string]any{line("Lime", "b2", "Curry")})

	if got := refsOf(listedItem(t, ta, "Lime", false)); !sameRefs(got, []ref{{"mealie:b2", "Curry", 1}}) {
		t.Errorf("lime refs = %v", got)
	}
}

func TestItemizeRepeatedLinesCountEachOccurrence(t *testing.T) {
	ta := newItemizeApp(t)
	seedMealieRecipe(t, ta, "a1", "Pasta")
	itemizeRecipes(t, ta, []map[string]any{
		line("Red pepper", "a1", "Pasta"),
		line("Red pepper", "a1", "Pasta"),
	})
	if got := refsOf(listedItem(t, ta, "Red pepper", false)); !sameRefs(got, []ref{{"mealie:a1", "Pasta", 2}}) {
		t.Fatalf("first itemize refs = %v", got)
	}

	second := itemizeRecipes(t, ta, []map[string]any{
		line("Red pepper", "a1", "Pasta"),
		line("Red pepper", "a1", "Pasta"),
	})
	if got := refsOf(listedItem(t, ta, "Red pepper", false)); !sameRefs(got, []ref{{"mealie:a1", "Pasta", 4}}) {
		t.Fatalf("second itemize refs = %v", got)
	}

	batch, _ := second.Obj()["batch"].(string)
	ta.PATCH("/api/grocery/itemize/"+batch, map[string]any{"undone": true})
	if got := refsOf(listedItem(t, ta, "Red pepper", false)); !sameRefs(got, []ref{{"mealie:a1", "Pasta", 2}}) {
		t.Errorf("after undo = %v", got)
	}
	ta.PATCH("/api/grocery/itemize/"+batch, map[string]any{"undone": false})
	if got := refsOf(listedItem(t, ta, "Red pepper", false)); !sameRefs(got, []ref{{"mealie:a1", "Pasta", 4}}) {
		t.Errorf("after redo = %v", got)
	}
}

// Sub-recipe lines arrive attributed to the sub-recipe; one batch undoes and redoes both.
func TestItemizeSubrecipeLinesAttributeToSubrecipe(t *testing.T) {
	ta := newItemizeApp(t)
	seedMealieRecipe(t, ta, "s1", "Salad")
	resp := itemizeRecipes(t, ta, []map[string]any{
		line("Lettuce", "s1", "Salad"),
		line("Olive oil", "dz", "Dressing"),
		line("Olive oil", "s1", "Salad"),
	})
	batch, _ := resp.Obj()["batch"].(string)
	want := []ref{{"mealie:dz", "Dressing", 1}, {"mealie:s1", "Salad", 1}}
	if got := refsOf(listedItem(t, ta, "Olive oil", false)); !sameRefs(got, want) {
		t.Fatalf("olive oil = %v", got)
	}
	ta.PATCH("/api/grocery/itemize/"+batch, map[string]any{"undone": true})
	if got := refsOf(listedItem(t, ta, "Olive oil", false)); len(got) != 0 {
		t.Errorf("after undo = %v", got)
	}
	ta.PATCH("/api/grocery/itemize/"+batch, map[string]any{"undone": false})
	if got := refsOf(listedItem(t, ta, "Olive oil", false)); !sameRefs(got, want) {
		t.Errorf("after redo = %v", got)
	}
}
