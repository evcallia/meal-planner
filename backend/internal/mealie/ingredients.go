package mealie

import (
	"strings"
	"unicode"
)

// RawIngredient is the subset of a Mealie recipeIngredient used to build a line.
type RawIngredient struct {
	Note    string `json:"note"`
	Display string `json:"display"`
	Title   string `json:"title"`
	Food    *Food  `json:"food"`
	// ReferencedRecipe makes the line stand for another recipe's ingredients.
	ReferencedRecipe *RecipeRef `json:"referencedRecipe"`
}

// RecipeRef is the part of a referenced recipe used to fetch it.
type RecipeRef struct {
	ID   string `json:"id"`
	Slug string `json:"slug"`
	Name string `json:"name"`
}

// key is what GET /api/recipes/{slug} accepts: the id, else the slug.
func (r *RecipeRef) key() string {
	if r == nil {
		return ""
	}
	if id := strings.TrimSpace(r.ID); id != "" {
		return id
	}
	return strings.TrimSpace(r.Slug)
}

// Food is a parsed ingredient's food; Label is its shopping category, if set.
type Food struct {
	Name  string `json:"name"`
	Label *Label `json:"label"`
}

// Label is a Mealie food label.
type Label struct {
	Name string `json:"name"`
}

// Line is one ingredient line and its food's label ("" when none).
type Line struct {
	Text  string
	Label string
}

// IngredientLines turns Mealie ingredients into plain text lines. Display is
// used only when a food is parsed (it is the rendered quantity+unit+food+note);
// otherwise Note holds the raw text. Title is a section label and is ignored,
// as is a line that references a recipe (see ExpandIngredients); a reference
// with no id or slug stays a line, falling back to Display.
func IngredientLines(ings []RawIngredient) []Line {
	out := []Line{}
	for _, ing := range ings {
		if ing.ReferencedRecipe.key() != "" {
			continue
		}
		line := strings.TrimSpace(ing.Note)
		if ing.Food != nil && strings.TrimSpace(ing.Display) != "" {
			line = strings.TrimSpace(ing.Display)
		}
		if line == "" && ing.ReferencedRecipe != nil {
			line = strings.TrimSpace(ing.Display)
		}
		if line == "" || isAllCapsHeader(line) {
			continue
		}
		l := Line{Text: line}
		if ing.Food != nil && ing.Food.Label != nil {
			l.Label = strings.TrimSpace(ing.Food.Label.Name)
		}
		out = append(out, l)
	}
	return out
}

// isAllCapsHeader reports a line with letters and no lowercase ("CRUMB TOPPING").
func isAllCapsHeader(s string) bool {
	hasUpper := false
	for _, r := range s {
		if unicode.IsLower(r) {
			return false
		}
		if unicode.IsUpper(r) {
			hasUpper = true
		}
	}
	return hasUpper
}
