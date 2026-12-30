package app

import (
	"fmt"
	"strings"
	"testing"

	"mealplanner/internal/mealie"
	"mealplanner/internal/models"
)

func qtyLine(name string, quantity int, recipeID, recipeName string) map[string]any {
	m := line(name, recipeID, recipeName)
	m["quantity"] = quantity
	return m
}

func TestIngredientsReturnQuantities(t *testing.T) {
	ta := newTestApp(t)
	f := &fakeMealie{
		ingredients: []mealie.Line{{Text: "Apples", Quantity: 2, Detail: "2 apples, cored", Header: "CRUST"}, {Text: "Flour"}},
		subrecipes: []mealie.Subrecipe{
			{ID: "d1", Name: "Dressing", Path: []string{}, Lines: []mealie.Line{{Text: "Garlic", Quantity: 3, Header: "Sauce"}}},
		},
	}
	enableMealie(t, ta, f)
	ta.App.DB.Create(&models.MealieRecipe{ID: "r1", Slug: "pie", Name: "Pie"})
	resp := ta.GET("/api/mealie/recipes/r1/ingredients")
	want := `{"details":["2 apples, cored",""],"headers":["CRUST",""],"labels":["",""],"lines":["Apples","Flour"],"plurals":["",""],"quantities":[2,0],"subrecipes":[` +
		`{"details":[""],"error":"","headers":["Sauce"],"hint":"","id":"d1","labels":[""],"lines":["Garlic"],"name":"Dressing","path":[],"plurals":[""],"quantities":[3]}]}` + "\n"
	if resp.Status != 200 || string(resp.Body) != want {
		t.Errorf("status = %d body = %s", resp.Status, resp.Body)
	}
}

func TestItemizeQuantityCreatesRowWithCount(t *testing.T) {
	ta := newItemizeApp(t)
	itemizeRecipes(t, ta, []map[string]any{
		qtyLine("Apples", 2, "a1", "Pie"), qtyLine("Onion", 1, "a1", "Pie"), line("Salt", "a1", "Pie"),
	})
	for name, want := range map[string]string{"Apples": "2", "Onion": "<nil>", "Salt": "<nil>"} {
		rows := groceryRows(t, ta, name)
		if len(rows) != 1 || qty(rows[0]) != want {
			t.Errorf("%s rows = %+v", name, rows)
		}
	}
	if got := refsOf(listedItem(t, ta, "Apples", false)); !sameRefs(got, []ref{{"mealie:a1", "Pie", 2}}) {
		t.Errorf("apples refs = %v", got)
	}
}

func TestItemizeQuantityAddsToExistingCount(t *testing.T) {
	ta := newItemizeApp(t)
	sec := seedGrocerySection(t, ta, "Produce", 0)
	seedGroceryItem(t, ta, sec.ID, "Apples", 0, false)
	lime := seedGroceryItem(t, ta, sec.ID, "Lime", 1, false)
	ta.App.DB.Model(lime).Update("quantity", "3")
	itemizeRecipes(t, ta, []map[string]any{qtyLine("apples", 2, "a1", "Pie"), qtyLine("Lime", 2, "a1", "Pie"), line("Lime", "b2", "Curry")})

	if rows := groceryRows(t, ta, "Apples"); len(rows) != 1 || qty(rows[0]) != "3" {
		t.Errorf("apples = %+v", rows)
	}
	if rows := groceryRows(t, ta, "Lime"); len(rows) != 1 || qty(rows[0]) != "6" {
		t.Errorf("lime = %+v", rows)
	}
}

func TestItemizeQuantityLeavesFreeTextRowAlone(t *testing.T) {
	ta := newItemizeApp(t)
	sec := seedGrocerySection(t, ta, "Meat", 0)
	it := seedGroceryItem(t, ta, sec.ID, "Ground beef", 0, false)
	ta.App.DB.Model(it).Update("quantity", "2 lbs")
	itemizeRecipes(t, ta, []map[string]any{qtyLine("Ground beef", 2, "", "")})

	got := map[string]int{}
	for _, r := range groceryRows(t, ta, "Ground beef") {
		got[qty(r)]++
	}
	if len(got) != 2 || got["2 lbs"] != 1 || got["2"] != 1 {
		t.Fatalf("quantities = %v", got)
	}
}

func TestItemizeRejectsBadQuantity(t *testing.T) {
	ta := newItemizeApp(t)
	for _, q := range []int{-1, maxItemizeQuantity + 1} {
		resp := ta.POST("/api/grocery/itemize", map[string]any{
			"items": []map[string]any{qtyLine("Apples", q, "", "")}, "meals": []map[string]any{},
		})
		if resp.Status != 422 {
			t.Errorf("quantity %d: status = %d", q, resp.Status)
		}
	}
	if rows := groceryRows(t, ta, "Apples"); len(rows) != 0 {
		t.Errorf("rows = %+v", rows)
	}
}

// Undo and redo replay what the client does: per-item edits plus the attribution patch.
func TestItemizeQuantityUndoRedoRestoresCounts(t *testing.T) {
	ta := newItemizeApp(t)
	sec := seedGrocerySection(t, ta, "Produce", 0)
	lime := seedGroceryItem(t, ta, sec.ID, "Lime", 0, false)
	ta.App.DB.Model(lime).Update("quantity", "3")
	resp := itemizeRecipes(t, ta, []map[string]any{qtyLine("Lime", 2, "a1", "Pie"), qtyLine("Apples", 4, "a1", "Pie")})
	body := resp.Obj()
	bumped := body["bumped"].([]any)
	if len(bumped) != 1 || bumped[0].(map[string]any)["previous_quantity"] != "3" {
		t.Fatalf("bumped = %v", bumped)
	}
	created := body["created"].([]any)
	apples := findItem(body["sections"].([]any), "Apples", false)
	if len(created) != 1 || apples == nil || apples["quantity"] != "4" {
		t.Fatalf("created = %v apples = %v", created, apples)
	}
	limeID, batch := lime.ID.String(), body["batch"].(string)

	ta.DELETE("/api/grocery/items/" + created[0].(string))
	ta.PATCH("/api/grocery/items/"+limeID, map[string]any{"quantity": "3"})
	ta.PATCH("/api/grocery/itemize/"+batch, map[string]any{"undone": true})
	if rows := groceryRows(t, ta, "Lime"); len(rows) != 1 || qty(rows[0]) != "3" {
		t.Errorf("lime after undo = %+v", rows)
	}
	if got := refsOf(listedItem(t, ta, "Lime", false)); len(got) != 0 {
		t.Errorf("lime refs after undo = %v", got)
	}
	if rows := groceryRows(t, ta, "Apples"); len(rows) != 0 {
		t.Errorf("apples after undo = %+v", rows)
	}

	ta.POST("/api/grocery/items", map[string]any{"section_id": apples["section_id"], "name": "Apples", "quantity": "4"})
	ta.PATCH("/api/grocery/items/"+limeID, map[string]any{"quantity": "5"})
	ta.PATCH("/api/grocery/itemize/"+batch, map[string]any{"undone": false})
	if rows := groceryRows(t, ta, "Lime"); len(rows) != 1 || qty(rows[0]) != "5" {
		t.Errorf("lime after redo = %+v", rows)
	}
	if rows := groceryRows(t, ta, "Apples"); len(rows) != 1 || qty(rows[0]) != "4" {
		t.Errorf("apples after redo = %+v", rows)
	}
	if got := refsOf(listedItem(t, ta, "Apples", false)); !sameRefs(got, []ref{{"mealie:a1", "Pie", 4}}) {
		t.Errorf("apples refs after redo = %v", got)
	}
	if got := refsOf(listedItem(t, ta, "Lime", false)); !sameRefs(got, []ref{{"mealie:a1", "Pie", 2}}) {
		t.Errorf("lime refs after redo = %v", got)
	}
}

func TestItemizeQuantityStoresOneLinkPerLine(t *testing.T) {
	ta := newItemizeApp(t)
	itemizeRecipes(t, ta, []map[string]any{qtyLine("Apples", maxItemizeQuantity, "a1", "Pie"), line("Apples", "a1", "Pie")})
	var links []models.MealieLink
	ta.App.DB.Order("seq").Find(&links)
	if len(links) != 2 || links[0].Units != maxItemizeQuantity || links[1].Units != 1 {
		t.Fatalf("links = %+v", links)
	}
	if got := refsOf(listedItem(t, ta, "Apples", false)); !sameRefs(got, []ref{{"mealie:a1", "Pie", maxItemizeQuantity + 1}}) {
		t.Errorf("refs = %v", got)
	}
}

func TestMealieRefsReadZeroUnitsAsOne(t *testing.T) {
	ta := newItemizeApp(t)
	itemizeRecipes(t, ta, []map[string]any{line("Lime", "a1", "Tacos")})
	ta.App.DB.Model(&models.MealieLink{}).Where("1 = 1").Update("units", 0)
	if got := refsOf(listedItem(t, ta, "Lime", false)); !sameRefs(got, []ref{{"mealie:a1", "Tacos", 1}}) {
		t.Errorf("refs = %v", got)
	}
}

func TestItemizeCapsRequestSize(t *testing.T) {
	ta := newItemizeApp(t)
	many := func(n int, f func(i int) map[string]any) []map[string]any {
		out := make([]map[string]any, n)
		for i := range out {
			out[i] = f(i)
		}
		return out
	}
	long := strings.Repeat("x", maxItemizeText+1)
	cases := map[string]map[string]any{
		"items": {"items": many(maxItemizeItems+1, func(i int) map[string]any { return line(fmt.Sprint("Item ", i), "", "") }), "meals": []any{}},
		"meals": {"items": []any{}, "meals": many(maxItemizeItems+1, func(i int) map[string]any {
			return map[string]any{"date": "2024-02-15", "line_index": i}
		})},
		"name":        {"items": []map[string]any{line(long, "", "")}, "meals": []any{}},
		"recipe_id":   {"items": []map[string]any{line("Lime", long, "")}, "meals": []any{}},
		"recipe_name": {"items": []map[string]any{line("Lime", "a1", long)}, "meals": []any{}},
		"category":    {"items": []map[string]any{{"name": "Lime", "category": long}}, "meals": []any{}},
	}
	for name, body := range cases {
		if resp := ta.POST("/api/grocery/itemize", body); resp.Status != 422 {
			t.Errorf("%s: status = %d", name, resp.Status)
		}
	}
	var rows, links int64
	ta.App.DB.Model(&models.GroceryItem{}).Count(&rows)
	ta.App.DB.Model(&models.MealieLink{}).Count(&links)
	if rows != 0 || links != 0 {
		t.Errorf("rows = %d links = %d", rows, links)
	}
	ok := many(maxItemizeItems, func(i int) map[string]any { return line(fmt.Sprint("Item ", i), "a1", "Pie") })
	ok[0]["name"] = strings.Repeat("y", maxItemizeText)
	itemizeRecipes(t, ta, ok)
}
