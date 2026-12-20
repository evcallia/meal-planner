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

func TestIngredientLinesUsesNoteWhenNoFood(t *testing.T) {
	got := IngredientLines(notes("Red pepper"))
	if want := []string{"Red pepper"}; !reflect.DeepEqual(got, want) {
		t.Fatalf("got %v want %v", got, want)
	}
}

func TestIngredientLinesUsesDisplayWithFood(t *testing.T) {
	ing := RawIngredient{Note: "diced", Display: "1 red pepper diced", Food: &struct{ Name string }{Name: "red pepper"}}
	got := IngredientLines([]RawIngredient{ing})
	if want := []string{"1 red pepper diced"}; !reflect.DeepEqual(got, want) {
		t.Fatalf("got %v want %v", got, want)
	}
}

func TestIngredientLinesSkipsAllCapsHeaders(t *testing.T) {
	got := IngredientLines(notes("CRUMB TOPPING", "Flour", "use Dizzy Cook dressing"))
	if want := []string{"Flour", "use Dizzy Cook dressing"}; !reflect.DeepEqual(got, want) {
		t.Fatalf("got %v want %v", got, want)
	}
}

func TestIngredientLinesIgnoresSectionTitle(t *testing.T) {
	got := IngredientLines([]RawIngredient{{Title: "Sauce", Note: "Soy sauce"}})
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
