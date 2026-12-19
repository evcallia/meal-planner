package recipeimport

import (
	"reflect"
	"testing"
)

func sp(s string) *string { return &s }

func TestHeadersBecomeCapsNotes(t *testing.T) {
	r := RecipeResult{Ingredients: []Ingredient{
		{Kind: "header", Text: " sauce "},
		{Kind: "item", Text: "  1 cup milk "},
		{Kind: "item", Text: "   "},
		{Kind: "header", Text: ""},
	}}
	got := ToMealie(r, "").Ingredients
	want := []string{"SAUCE", "1 cup milk"}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("got %q want %q", got, want)
	}
}

func item(s string) Ingredient   { return Ingredient{Kind: "item", Text: s} }
func header(s string) Ingredient { return Ingredient{Kind: "header", Text: s} }

func TestStepOneIsIngredientLinesJoined(t *testing.T) {
	r := RecipeResult{IngredientLines: []Ingredient{item("1 cup flour"), item("2 eggs")}, Steps: []string{"Mix", "Bake"}}
	got := ToMealie(r, "").Steps
	want := []string{"- 1 cup flour\n- 2 eggs", "Mix", "Bake"}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("got %q want %q", got, want)
	}
}

func TestStepOneSectionsSeparatedByBlankLine(t *testing.T) {
	r := RecipeResult{IngredientLines: []Ingredient{
		header("Crumb Topping"), item("1/2 cup flour"), item(" "),
		header("Icing"), item("3/4 cup powdered sugar"), item("1 tbsp milk"),
	}}
	want := "Crumb Topping\n- 1/2 cup flour\n\nIcing\n- 3/4 cup powdered sugar\n- 1 tbsp milk"
	if got := ToMealie(r, "").Steps[0]; got != want {
		t.Fatalf("got %q want %q", got, want)
	}
}

func TestStepOneOmittedWithoutLines(t *testing.T) {
	r := RecipeResult{Steps: []string{"Mix"}}
	if got := ToMealie(r, "").Steps; !reflect.DeepEqual(got, []string{"Mix"}) {
		t.Fatalf("got %q", got)
	}
}

func TestStepOneFixesMixedNumbers(t *testing.T) {
	r := RecipeResult{IngredientLines: []Ingredient{item("11/2 cups flour")}}
	if got := ToMealie(r, "").Steps[0]; got != "- 1 1/2 cups flour" {
		t.Fatalf("got %q", got)
	}
}

func TestOrgURL(t *testing.T) {
	cases := []struct{ book, page, want, source string }{
		{"Thrive", "59", "Thrive pg. 59", "Thrive, pg. 59"},
		{"Thrive", "", "Thrive", "Thrive"},
		{"", "59", "", ""},
		{" Thrive ", " 59 ", "Thrive pg. 59", "Thrive, pg. 59"},
	}
	for _, c := range cases {
		r := RecipeResult{Page: sp(c.page)}
		got := ToMealie(r, c.book)
		if got.OrgURL != c.want || got.Source != c.source {
			t.Errorf("(%q,%q): got %q/%q want %q/%q", c.book, c.page, got.OrgURL, got.Source, c.want, c.source)
		}
	}
	if got := ToMealie(RecipeResult{}, "Thrive").OrgURL; got != "Thrive" {
		t.Errorf("nil page: got %q", got)
	}
}

func TestFixMixedNumbers(t *testing.T) {
	cases := map[string]string{
		"11/2 cups": "1 1/2 cups",
		"13/4":      "1 3/4",
		"21/2":      "2 1/2",
		"1/2":       "1/2",
		"350/400":   "350/400",
		"12/24":     "12/24",
		"13/2":      "13/2",
	}
	for in, want := range cases {
		if got := FixMixedNumbers(in); got != want {
			t.Errorf("%q: got %q want %q", in, got, want)
		}
	}
}

func TestIncompleteAddsTag(t *testing.T) {
	got := ToMealie(RecipeResult{Tags: []string{"Pasta"}, Incomplete: true}, "").Tags
	want := []string{"Pasta", "photo-import", "incomplete"}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("got %q want %q", got, want)
	}
}

func TestPhotoImportTagAlways(t *testing.T) {
	got := ToMealie(RecipeResult{}, "").Tags
	if !reflect.DeepEqual(got, []string{"photo-import"}) {
		t.Fatalf("got %q", got)
	}
}

func TestCategoriesAndTagsPassThrough(t *testing.T) {
	r := RecipeResult{Categories: []string{"Main Dish"}, Tags: []string{"Pasta", "Vegetarian"}}
	m := ToMealie(r, "")
	if !reflect.DeepEqual(m.Categories, []string{"Main Dish"}) {
		t.Errorf("categories %q", m.Categories)
	}
	if !reflect.DeepEqual(m.Tags, []string{"Pasta", "Vegetarian", "photo-import"}) {
		t.Errorf("tags %q", m.Tags)
	}
}

func TestScalarFields(t *testing.T) {
	r := RecipeResult{
		Name: "Soup", Servings: sp("4"), PrepTime: sp("10 min"), CookTime: sp("20 min"),
		TotalTime: sp("30 min"), Description: sp("Tasty"), Notes: sp("Freezes well"),
	}
	m := ToMealie(r, "")
	if m.Name != "Soup" || m.RecipeYield != "4" || m.PrepTime != "10 min" || m.PerformTime != "20 min" ||
		m.TotalTime != "30 min" || m.Description != "Tasty" || m.Notes != "Freezes well" {
		t.Fatalf("got %+v", m)
	}
	e := ToMealie(RecipeResult{}, "")
	if e.RecipeYield != "" || e.Notes != "" || e.Description != "" {
		t.Fatalf("nil fields not empty: %+v", e)
	}
}
