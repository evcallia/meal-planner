package mealie

import (
	"reflect"
	"testing"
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
	got := texts(IngredientLines(notes("Red pepper")))
	if want := []string{"Red pepper"}; !reflect.DeepEqual(got, want) {
		t.Fatalf("got %v want %v", got, want)
	}
}

func TestIngredientLinesUsesDisplayWithFood(t *testing.T) {
	ing := RawIngredient{Note: "diced", Display: "1 red pepper diced", Food: &Food{Name: "red pepper"}}
	got := texts(IngredientLines([]RawIngredient{ing}))
	if want := []string{"1 red pepper diced"}; !reflect.DeepEqual(got, want) {
		t.Fatalf("got %v want %v", got, want)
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

func TestIngredientLinesDropsBlank(t *testing.T) {
	got := IngredientLines(notes("  "))
	if got == nil || len(got) != 0 {
		t.Fatalf("got %#v want empty non-nil", got)
	}
}

func TestIngredientLinesCarriesFoodLabel(t *testing.T) {
	got := IngredientLines([]RawIngredient{
		{Display: "1 onion", Food: &Food{Name: "onion", Label: &Label{Name: " Produce "}}},
		{Display: "2 eggs", Food: &Food{Name: "egg"}},
		{Note: "Salt"},
	})
	want := []Line{{Text: "1 onion", Label: "Produce"}, {Text: "2 eggs"}, {Text: "Salt"}}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("got %+v want %+v", got, want)
	}
}
