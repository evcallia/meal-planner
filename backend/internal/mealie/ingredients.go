package mealie

import (
	"strings"
	"unicode"
)

// RawIngredient is the subset of a Mealie recipeIngredient used to build a line.
type RawIngredient struct {
	Note    string                 `json:"note"`
	Display string                 `json:"display"`
	Title   string                 `json:"title"`
	Food    *struct{ Name string } `json:"food"`
}

// IngredientLines turns Mealie ingredients into plain text lines. Display is
// used only when a food is parsed (it is the rendered quantity+unit+food+note);
// otherwise Note holds the raw text. Title is a section label and is ignored.
func IngredientLines(ings []RawIngredient) []string {
	out := []string{}
	for _, ing := range ings {
		line := strings.TrimSpace(ing.Note)
		if ing.Food != nil && strings.TrimSpace(ing.Display) != "" {
			line = strings.TrimSpace(ing.Display)
		}
		if line == "" || isAllCapsHeader(line) {
			continue
		}
		out = append(out, line)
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
