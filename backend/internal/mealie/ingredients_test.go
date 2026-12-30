package mealie

import (
	"context"
	"errors"
	"reflect"
	"sort"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"
)

func notes(ns ...string) []RawIngredient {
	out := []RawIngredient{}
	for _, n := range ns {
		out = append(out, RawIngredient{Note: n})
	}
	return out
}

func texts(ls []Line) []string {
	out := []string{}
	for _, l := range ls {
		out = append(out, l.Text)
	}
	return out
}

func TestIngredientLinesUsesNoteWhenNoFood(t *testing.T) {
	got := texts(IngredientLines(notes("Red Pepper")))
	if want := []string{"Red Pepper"}; !reflect.DeepEqual(got, want) {
		t.Fatalf("got %v want %v", got, want)
	}
}

func TestIngredientLinesUsesFoodNameWhenParsed(t *testing.T) {
	ing := RawIngredient{Note: "diced", Display: "1 red pepper diced", Food: &Food{Name: "red pepper"}}
	got := texts(IngredientLines([]RawIngredient{ing}))
	if want := []string{"Red Pepper"}; !reflect.DeepEqual(got, want) {
		t.Fatalf("got %v want %v", got, want)
	}
}

func TestIngredientLinesNamelessFoodKeepsDisplay(t *testing.T) {
	ing := RawIngredient{Note: "diced", Display: "1 red pepper diced", Food: &Food{}}
	got := IngredientLines([]RawIngredient{ing})
	if want := []Line{{Text: "1 red pepper diced"}}; !reflect.DeepEqual(got, want) {
		t.Fatalf("got %+v want %+v", got, want)
	}
}

func qp(f float64) *float64 { return &f }

func parsed(q float64, unit *Unit, food string) RawIngredient {
	return RawIngredient{Quantity: qp(q), Unit: unit, Food: &Food{Name: food}, Note: "a note"}
}

func TestIngredientLinesParsedQuantities(t *testing.T) {
	cases := []struct {
		name string
		ing  RawIngredient
		want Line
	}{
		{"no unit", parsed(2, nil, "apples"), Line{Text: "Apples", Quantity: 2}},
		{"count unit by name", parsed(2, &Unit{Name: "can"}, "tomatoes"), Line{Text: "Tomatoes", Quantity: 2}},
		{"count unit plural, any case", parsed(3, &Unit{Name: "x", PluralName: "Heads"}, "garlic"), Line{Text: "Garlic", Quantity: 3}},
		{"title case keeps minor words and acronyms", parsed(0, nil, "zucchini or BBQ sauce"), Line{Text: "Zucchini or BBQ Sauce"}},
		{"clove is part of an item", parsed(3, &Unit{Name: "clove", PluralName: "cloves"}, "garlic"), Line{Text: "Garlic"}},
		{"count unit by abbreviation", parsed(1, &Unit{Name: "packet-ish", Abbreviation: "Pkg."}, "yeast"), Line{Text: "Yeast", Quantity: 1}},
		{"count unit by alias", parsed(2, &Unit{Name: "tin", Aliases: []Alias{{Name: "cans"}}}, "beans"), Line{Text: "Beans", Quantity: 2}},
		{"irregular plural", parsed(2, &Unit{PluralName: "loaves"}, "bread"), Line{Text: "Bread", Quantity: 2}},
		{"nameless unit", parsed(2, &Unit{}, "eggs"), Line{Text: "Eggs", Quantity: 2}},
		{"measure unit", parsed(1, &Unit{Name: "cup", PluralName: "cups", Abbreviation: "c"}, "flour"), Line{Text: "Flour"}},
		{"weight unit", parsed(2, &Unit{Name: "pound", Abbreviation: "lb"}, "beef"), Line{Text: "Beef"}},
		{"fraction rounds up", parsed(0.5, nil, "onion"), Line{Text: "Onion", Quantity: 1}},
		{"fraction above one", parsed(1.25, &Unit{Name: "head"}, "lettuce"), Line{Text: "Lettuce", Quantity: 2}},
		{"float noise stays whole", parsed(2.0000000001, nil, "limes"), Line{Text: "Limes", Quantity: 2}},
		{"zero is none", parsed(0, nil, "salt"), Line{Text: "Salt"}},
		{"negative is none", parsed(-1, nil, "salt"), Line{Text: "Salt"}},
		{"no quantity", RawIngredient{Food: &Food{Name: "pepper"}}, Line{Text: "Pepper"}},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			got := IngredientLines([]RawIngredient{c.ing})
			if len(got) != 1 || got[0] != c.want {
				t.Fatalf("got %+v want %+v", got, c.want)
			}
		})
	}
}

func TestIngredientLinesUnparsedUnchanged(t *testing.T) {
	q := qp(2)
	got := IngredientLines([]RawIngredient{
		{Note: "2 apples", Display: "2 apples", Quantity: q},
		{Note: "4 Shallot", Quantity: q, Unit: &Unit{Name: "can"}},
	})
	want := []Line{{Text: "2 apples"}, {Text: "4 Shallot"}}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("got %+v want %+v", got, want)
	}
}

func TestIngredientLinesMixedRecipe(t *testing.T) {
	got := IngredientLines([]RawIngredient{
		{Note: "SAUCE"},
		{Note: "Red Pepper"},
		parsed(2, nil, "apples"),
		parsed(1, &Unit{Name: "cup"}, "flour"),
		{Note: "use Dizzy Cook dressing"},
	})
	want := []Line{{Text: "Red Pepper", Header: "SAUCE"}, {Text: "Apples", Quantity: 2}, {Text: "Flour"}, {Text: "use Dizzy Cook dressing"}}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("got %+v want %+v", got, want)
	}
}

func TestIngredientLinesSkipsAllCapsHeaders(t *testing.T) {
	got := texts(IngredientLines(notes("CRUMB TOPPING", "Flour", "use Dizzy Cook dressing")))
	if want := []string{"Flour", "use Dizzy Cook dressing"}; !reflect.DeepEqual(got, want) {
		t.Fatalf("got %v want %v", got, want)
	}
}

func TestIngredientLinesIgnoresSectionTitle(t *testing.T) {
	got := texts(IngredientLines([]RawIngredient{{Title: "Sauce", Note: "Soy sauce"}}))
	if want := []string{"Soy sauce"}; !reflect.DeepEqual(got, want) {
		t.Fatalf("got %v want %v", got, want)
	}
}

func TestIngredientLinesDetailIsDisplayWhenItAddsSomething(t *testing.T) {
	got := IngredientLines([]RawIngredient{
		{Display: " 2 cups flour, sifted ", Quantity: qp(2), Unit: &Unit{Name: "cup"}, Food: &Food{Name: "flour"}},
		{Display: "olive oil", Food: &Food{Name: "olive oil"}},
		{Note: "1 tsp salt", Display: "1 tsp salt"},
		{Display: "Avocados", Quantity: qp(0), Food: &Food{Name: "Avocado"}},
		{Display: "Shallots, minced", Note: "minced", Food: &Food{Name: "Shallot"}},
		{Display: "2 Shallots", Quantity: qp(2), Food: &Food{Name: "Shallot", PluralName: "shallots"}},
		{Display: "2 Shallots, minced", Quantity: qp(2), Note: "minced", Food: &Food{Name: "Shallot", PluralName: "Shallots"}},
	})
	want := []Line{{Text: "Flour", Detail: "2 cups flour, sifted"}, {Text: "Olive Oil"}, {Text: "1 tsp salt"},
		{Text: "Avocado"}, {Text: "Shallot", Detail: "Shallots, minced"},
		{Text: "Shallot", Quantity: 2, Plural: "Shallots"},
		{Text: "Shallot", Quantity: 2, Plural: "Shallots", Detail: "2 Shallots, minced"}}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("got %+v want %+v", got, want)
	}
}

func TestIngredientLinesHeadersGoOnTheNextLine(t *testing.T) {
	got := IngredientLines([]RawIngredient{
		{Note: "CRUMB TOPPING"},
		{Note: "Flour"},
		{Note: "Sugar"},
		{Title: " Sauce ", Note: "SOY MIX"},
		{Note: "DRESSING", ReferencedRecipe: &RecipeRef{ID: "d1"}},
		{Display: "1 cup oil", Quantity: qp(1), Unit: &Unit{Name: "cup"}, Food: &Food{Name: "oil"}},
		{Note: "GARNISH"},
	})
	want := []Line{
		{Text: "Flour", Header: "CRUMB TOPPING"},
		{Text: "Sugar"},
		{Text: "Oil", Detail: "1 cup oil", Header: "Sauce · SOY MIX"},
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("got %+v want %+v", got, want)
	}
}

func TestIngredientLinesNewTitleReplacesAnEmptySection(t *testing.T) {
	got := IngredientLines([]RawIngredient{
		{Title: "For the dressing", Note: "see dressing", ReferencedRecipe: &RecipeRef{ID: "d1"}},
		{Title: "Salad", Note: "Lettuce"},
	})
	want := []Line{{Text: "Lettuce", Header: "Salad"}}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("got %+v want %+v", got, want)
	}
}

func TestIngredientLinesDropsBlank(t *testing.T) {
	got := IngredientLines(notes("  "))
	if got == nil || len(got) != 0 {
		t.Fatalf("got %#v want empty non-nil", got)
	}
}

func TestIngredientLinesCarriesFoodLabel(t *testing.T) {
	got := IngredientLines([]RawIngredient{
		{Display: "1 onion", Quantity: qp(1), Food: &Food{Name: "onion", Label: &Label{Name: " Produce "}}},
		{Display: "2 eggs", Quantity: qp(2), Food: &Food{Name: "egg"}},
		{Note: "Salt"},
	})
	want := []Line{{Text: "Onion", Label: "Produce", Quantity: 1, Detail: "1 onion"}, {Text: "Egg", Quantity: 2, Detail: "2 eggs"}, {Text: "Salt"}}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("got %+v want %+v", got, want)
	}
}

// fakeRecipes serves recipes by id or slug and records each fetch.
type fakeRecipes struct {
	mu      sync.Mutex
	byKey   map[string]RawRecipe
	failing map[string]bool
	slow    map[string]bool
	fetched []string
}

func newFakeRecipes(rs ...RawRecipe) *fakeRecipes {
	f := &fakeRecipes{byKey: map[string]RawRecipe{}, failing: map[string]bool{}}
	for _, r := range rs {
		f.byKey[r.ID] = r
		f.byKey[r.Slug] = r
	}
	return f
}

func (f *fakeRecipes) fetch(ctx context.Context, key string) (RawRecipe, error) {
	f.mu.Lock()
	f.fetched = append(f.fetched, key)
	slow := f.slow[key]
	f.mu.Unlock()
	if slow {
		<-ctx.Done()
		return RawRecipe{}, ctx.Err()
	}
	if f.failing[key] {
		return RawRecipe{}, errors.New("boom")
	}
	r, ok := f.byKey[key]
	if !ok {
		return RawRecipe{}, ErrNotFound
	}
	return r, nil
}

func ref(id, name string) RawIngredient {
	return RawIngredient{Note: "see " + name, ReferencedRecipe: &RecipeRef{ID: id, Slug: id + "-slug", Name: name}}
}

func recipe(id string, ings ...RawIngredient) RawRecipe {
	return RawRecipe{ID: id, Slug: id + "-slug", Name: "R " + id, Ingredients: ings}
}

func subSummary(subs []Subrecipe) []string {
	out := []string{}
	for _, s := range subs {
		out = append(out, s.ID+":"+s.Err+":"+strings.Join(texts(s.Lines), ","))
	}
	return out
}

func TestIngredientLinesSkipsReferenceLines(t *testing.T) {
	got := texts(IngredientLines([]RawIngredient{{Note: "Lettuce"}, ref("d", "Dressing")}))
	if want := []string{"Lettuce"}; !reflect.DeepEqual(got, want) {
		t.Fatalf("got %v", got)
	}
}

func TestIngredientLinesKeepsReferenceWithoutIdOrSlug(t *testing.T) {
	ings := []RawIngredient{{Note: "Dressing", ReferencedRecipe: &RecipeRef{Name: "Dressing"}}}
	if got := texts(IngredientLines(ings)); !reflect.DeepEqual(got, []string{"Dressing"}) {
		t.Fatalf("got %v", got)
	}
}

func TestExpandNoReferencesMatchesIngredientLines(t *testing.T) {
	f := newFakeRecipes(recipe("a", RawIngredient{Note: "Salt"}))
	got, err := ExpandIngredients(context.Background(), f.fetch, "a-slug")
	if err != nil || !reflect.DeepEqual(texts(got.Lines), []string{"Salt"}) || len(got.Subrecipes) != 0 {
		t.Fatalf("got %+v err %v", got, err)
	}
}

func TestExpandNestedDepthFirstWithLabels(t *testing.T) {
	f := newFakeRecipes(
		recipe("a", RawIngredient{Note: "Lettuce"}, ref("b", "Dressing"), ref("d", "Croutons")),
		recipe("b", RawIngredient{Display: "Olive oil", Food: &Food{Label: &Label{Name: "Pantry"}}}, ref("c", "Garlic paste")),
		recipe("c", RawIngredient{Note: "Garlic"}),
		recipe("d", RawIngredient{Note: "Bread"}),
	)
	got, err := ExpandIngredients(context.Background(), f.fetch, "a-slug")
	if err != nil {
		t.Fatal(err)
	}
	want := []string{"b::Olive oil", "c::Garlic", "d::Bread"}
	if s := subSummary(got.Subrecipes); !reflect.DeepEqual(s, want) {
		t.Fatalf("subs = %v", s)
	}
	if got.Subrecipes[0].Name != "Dressing" || got.Subrecipes[0].Lines[0].Label != "Pantry" ||
		got.Subrecipes[0].Hint != "see Dressing" || !reflect.DeepEqual(got.Subrecipes[1].Path, []string{"Dressing"}) {
		t.Errorf("sub = %+v", got.Subrecipes[0])
	}
	sort.Strings(f.fetched)
	if !reflect.DeepEqual(f.fetched, []string{"a-slug", "b", "c", "d"}) {
		t.Errorf("fetched = %v", f.fetched)
	}
}

func TestExpandParsesSubrecipeLines(t *testing.T) {
	f := newFakeRecipes(
		recipe("a", RawIngredient{Note: "Lettuce"}, ref("b", "Dressing")),
		recipe("b", parsed(2, &Unit{Name: "head"}, "garlic"), parsed(3, &Unit{Name: "cloves"}, "shallot"), parsed(0.25, &Unit{Name: "cup"}, "olive oil"), RawIngredient{Note: "Salt"}),
	)
	got, err := ExpandIngredients(context.Background(), f.fetch, "a-slug")
	if err != nil {
		t.Fatal(err)
	}
	want := []Line{{Text: "Garlic", Quantity: 2}, {Text: "Shallot"}, {Text: "Olive Oil"}, {Text: "Salt"}}
	if len(got.Subrecipes) != 1 || !reflect.DeepEqual(got.Subrecipes[0].Lines, want) {
		t.Fatalf("subs = %+v", got.Subrecipes)
	}
	if !reflect.DeepEqual(got.Lines, []Line{{Text: "Lettuce"}}) {
		t.Errorf("lines = %+v", got.Lines)
	}
}

func TestExpandSkipsRecipesAlreadyInChain(t *testing.T) {
	f := newFakeRecipes(
		recipe("a", ref("b", "B"), ref("a", "Self")),
		recipe("b", RawIngredient{Note: "Egg"}, ref("a", "A")),
	)
	got, err := ExpandIngredients(context.Background(), f.fetch, "a-slug")
	if err != nil {
		t.Fatal(err)
	}
	if s := subSummary(got.Subrecipes); !reflect.DeepEqual(s, []string{"b::Egg"}) {
		t.Fatalf("subs = %v", s)
	}
}

func TestExpandSkipsSlugOnlyReferenceThatResolvesToAncestor(t *testing.T) {
	f := newFakeRecipes(
		recipe("a", ref("b", "B")),
		recipe("b", RawIngredient{ReferencedRecipe: &RecipeRef{Slug: "a-renamed"}}),
	)
	f.byKey["a-renamed"] = f.byKey["a"]
	got, _ := ExpandIngredients(context.Background(), f.fetch, "a-slug")
	if s := subSummary(got.Subrecipes); !reflect.DeepEqual(s, []string{"b::"}) {
		t.Fatalf("subs = %v", s)
	}
}

func TestIngredientLinesUnresolvableReferenceFallsBackToDisplay(t *testing.T) {
	ings := []RawIngredient{{Display: "1/4 cup dressing", ReferencedRecipe: &RecipeRef{Name: "Dressing"}}}
	if got := texts(IngredientLines(ings)); !reflect.DeepEqual(got, []string{"1/4 cup dressing"}) {
		t.Fatalf("got %v", got)
	}
}

func TestExpandHintPrefersDisplay(t *testing.T) {
	r := ref("b", "Dressing")
	r.Display = "1/4 cup Dressing"
	f := newFakeRecipes(recipe("a", r), recipe("b", RawIngredient{Note: "Oil"}))
	got, _ := ExpandIngredients(context.Background(), f.fetch, "a-slug")
	if got.Subrecipes[0].Hint != "1/4 cup Dressing" {
		t.Fatalf("hint = %q", got.Subrecipes[0].Hint)
	}
}

func TestExpandFetchesARepeatedRecipeOnce(t *testing.T) {
	f := newFakeRecipes(
		recipe("a", ref("b", "B"), ref("c", "C"), ref("d", "D")),
		recipe("b", ref("d", "D")),
		recipe("c", RawIngredient{ReferencedRecipe: &RecipeRef{Slug: "d-slug", Name: "D"}}),
		recipe("d", RawIngredient{Note: "Oil"}),
	)
	got, _ := ExpandIngredients(context.Background(), f.fetch, "a-slug")
	if s := subSummary(got.Subrecipes); !reflect.DeepEqual(s, []string{"b::", "d::Oil", "c::", "d::Oil", "d::Oil"}) {
		t.Fatalf("subs = %v", s)
	}
	sort.Strings(f.fetched)
	if !reflect.DeepEqual(f.fetched, []string{"a-slug", "b", "c", "d"}) {
		t.Errorf("fetched = %v", f.fetched)
	}
}

func TestExpandDeadlineKeepsParentAndFailsUnfinishedSubs(t *testing.T) {
	f := newFakeRecipes(
		recipe("a", RawIngredient{Note: "Lettuce"}, ref("b", "B"), ref("c", "C")),
		recipe("b", RawIngredient{Note: "Oil"}),
		recipe("c", RawIngredient{Note: "Bread"}),
	)
	f.slow = map[string]bool{"c": true}
	start := time.Now()
	got, err := expandIngredients(context.Background(), f.fetch, "a-slug", time.Now().Add(50*time.Millisecond))
	if err != nil {
		t.Fatal(err)
	}
	if time.Since(start) > 2*time.Second {
		t.Errorf("deadline not applied")
	}
	if !reflect.DeepEqual(texts(got.Lines), []string{"Lettuce"}) {
		t.Errorf("lines = %v", texts(got.Lines))
	}
	if s := subSummary(got.Subrecipes); !reflect.DeepEqual(s, []string{"b::Oil", "c:" + SubFailed + ":"}) {
		t.Fatalf("subs = %v", s)
	}
}

func TestExpandPastDeadlineFetchesNoSubs(t *testing.T) {
	f := newFakeRecipes(recipe("a", ref("b", "B")), recipe("b", RawIngredient{Note: "Oil"}))
	got, err := expandIngredients(context.Background(), f.fetch, "a-slug", time.Now().Add(-time.Second))
	if err != nil {
		t.Fatal(err)
	}
	if s := subSummary(got.Subrecipes); !reflect.DeepEqual(s, []string{"b:" + SubFailed + ":"}) || len(f.fetched) != 1 {
		t.Fatalf("subs = %v fetched = %v", s, f.fetched)
	}
}

func TestExpandCapsFetches(t *testing.T) {
	rs := []RawRecipe{}
	refs := []RawIngredient{}
	for i := 0; i < MaxSubrecipeFetches+2; i++ {
		id := "s" + strconv.Itoa(i)
		refs = append(refs, ref(id, id))
		rs = append(rs, recipe(id, RawIngredient{Note: "x"}))
	}
	f := newFakeRecipes(append(rs, recipe("a", refs...))...)
	got, _ := ExpandIngredients(context.Background(), f.fetch, "a-slug")
	if len(f.fetched) != MaxSubrecipeFetches+1 || len(got.Subrecipes) != MaxSubrecipeFetches+2 {
		t.Fatalf("fetched = %d subs = %d", len(f.fetched), len(got.Subrecipes))
	}
	for i, s := range got.Subrecipes {
		if want := i >= MaxSubrecipeFetches; (s.Err == SubTooMany) != want || s.ID != "s"+strconv.Itoa(i) {
			t.Errorf("sub %d = %+v", i, s)
		}
	}
}

func TestExpandCapsEntries(t *testing.T) {
	refs := []RawIngredient{}
	for i := 0; i < MaxSubrecipes+3; i++ {
		refs = append(refs, ref("b", "B"))
	}
	f := newFakeRecipes(recipe("a", refs...), recipe("b", RawIngredient{Note: "Oil"}))
	got, _ := ExpandIngredients(context.Background(), f.fetch, "a-slug")
	if len(got.Subrecipes) != MaxSubrecipes+1 {
		t.Fatalf("subs = %d", len(got.Subrecipes))
	}
	if got.Subrecipes[MaxSubrecipes-1].Err != "" || got.Subrecipes[MaxSubrecipes].Err != SubTooMany {
		t.Errorf("cap at wrong entry: %v", subSummary(got.Subrecipes[MaxSubrecipes-1:]))
	}
}

func TestExpandRepeatsSubrecipeReferencedTwice(t *testing.T) {
	f := newFakeRecipes(
		recipe("a", ref("b", "B"), ref("c", "C")),
		recipe("b", ref("d", "D")),
		recipe("c", ref("d", "D")),
		recipe("d", RawIngredient{Note: "Oil"}),
	)
	got, _ := ExpandIngredients(context.Background(), f.fetch, "a-slug")
	if s := subSummary(got.Subrecipes); !reflect.DeepEqual(s, []string{"b::", "d::Oil", "c::", "d::Oil"}) {
		t.Fatalf("subs = %v", s)
	}
}

func TestExpandSubrecipeFailureKeepsParent(t *testing.T) {
	f := newFakeRecipes(
		recipe("a", RawIngredient{Note: "Lettuce"}, ref("b", "Dressing"), ref("x", "Missing"), ref("c", "Croutons")),
		recipe("b", RawIngredient{Note: "Oil"}),
		recipe("c", RawIngredient{Note: "Bread"}),
	)
	f.failing["b"] = true
	got, err := ExpandIngredients(context.Background(), f.fetch, "a-slug")
	if err != nil {
		t.Fatal(err)
	}
	want := []string{"b:" + SubFailed + ":", "x:" + SubNotFound + ":", "c::Bread"}
	if s := subSummary(got.Subrecipes); !reflect.DeepEqual(s, want) {
		t.Fatalf("subs = %v", s)
	}
	if got.Subrecipes[0].Name != "Dressing" || !reflect.DeepEqual(texts(got.Lines), []string{"Lettuce"}) {
		t.Errorf("got %+v", got)
	}
}

func TestExpandTopLevelFailureIsError(t *testing.T) {
	f := newFakeRecipes()
	if _, err := ExpandIngredients(context.Background(), f.fetch, "nope"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("err = %v", err)
	}
}

func TestExpandStopsAtDepthCap(t *testing.T) {
	ids := []string{"r0", "r1", "r2", "r3", "r4", "r5"}
	rs := []RawRecipe{}
	for i, id := range ids {
		r := recipe(id, RawIngredient{Note: "line " + id})
		if i+1 < len(ids) {
			r.Ingredients = append(r.Ingredients, ref(ids[i+1], "Sub "+ids[i+1]))
		}
		rs = append(rs, r)
	}
	f := newFakeRecipes(rs...)
	got, _ := ExpandIngredients(context.Background(), f.fetch, "r0-slug")
	if len(got.Subrecipes) != MaxSubrecipeDepth+1 {
		t.Fatalf("subs = %v", subSummary(got.Subrecipes))
	}
	last := got.Subrecipes[MaxSubrecipeDepth]
	if last.Err != SubTooDeep || last.Name != "Sub r4" || len(f.fetched) != MaxSubrecipeDepth+1 {
		t.Errorf("last = %+v fetched = %v", last, f.fetched)
	}
}
