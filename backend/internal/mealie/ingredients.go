package mealie

import (
	"math"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"
)

// RawIngredient is the subset of a Mealie recipeIngredient used to build a line.
type RawIngredient struct {
	Note     string   `json:"note"`
	Display  string   `json:"display"`
	Title    string   `json:"title"`
	Quantity *float64 `json:"quantity"`
	Unit     *Unit    `json:"unit"`
	Food     *Food    `json:"food"`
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
	Name       string `json:"name"`
	PluralName string `json:"pluralName"`
	Label      *Label `json:"label"`
}

// Unit is a parsed ingredient's unit.
type Unit struct {
	Name               string  `json:"name"`
	PluralName         string  `json:"pluralName"`
	Abbreviation       string  `json:"abbreviation"`
	PluralAbbreviation string  `json:"pluralAbbreviation"`
	Aliases            []Alias `json:"aliases"`
}

// Alias is another name for a unit.
type Alias struct {
	Name string `json:"name"`
}

// Label is a Mealie food label.
type Label struct {
	Name string `json:"name"`
}

// Line is one ingredient line, its food's label ("" when none), the
// whole-item count to buy (0 when none is carried) and, for a parsed line,
// Mealie's full text with measurements ("" when it adds nothing). Header is
// the section title or all-caps header line(s) just above it, " · "-joined.
type Line struct {
	Text     string
	Label    string
	Quantity int
	Detail   string
	Header   string
	// Plural is the food's plural name, for showing a count above one.
	Plural string
}

// IngredientLines turns Mealie ingredients into lines. A parsed ingredient
// (a food with a name) becomes the food name plus its count (see itemCount);
// a nameless food keeps Display, otherwise Note holds the raw text. Titles
// and all-caps lines become the next line's Header; headers with no line
// after them are dropped. A line that references a recipe is skipped (see
// ExpandIngredients); a reference with no id or slug falls back to Display.
func IngredientLines(ings []RawIngredient) []Line {
	out := []Line{}
	var headers []string
	add := func(l Line) {
		l.Header = strings.Join(headers, " · ")
		headers = nil
		out = append(out, l)
	}
	for _, ing := range ings {
		if t := strings.TrimSpace(ing.Title); t != "" {
			headers = []string{t}
		}
		if ing.ReferencedRecipe.key() != "" {
			continue
		}
		if ing.Food != nil && strings.TrimSpace(ing.Food.Name) != "" {
			l := Line{Text: titleCase(ing.Food.Name), Quantity: itemCount(ing)}
			if p := titleCase(strings.TrimSpace(ing.Food.PluralName)); p != "" && !strings.EqualFold(p, l.Text) {
				l.Plural = p
			}
			// A bare food line's Display is just its plural name ("Avocados"), so it adds nothing.
			bare := (ing.Quantity == nil || *ing.Quantity == 0) && ing.Unit == nil && strings.TrimSpace(ing.Note) == ""
			d := strings.TrimSpace(ing.Display)
			if !bare && !strings.EqualFold(d, l.Text) && !strings.EqualFold(d, l.Plural) &&
				!strings.EqualFold(d, strconv.Itoa(l.Quantity)+" "+l.Plural) {
				l.Detail = d
			}
			if ing.Food.Label != nil {
				l.Label = strings.TrimSpace(ing.Food.Label.Name)
			}
			add(l)
			continue
		}
		line := unparsedText(ing)
		if line == "" {
			continue
		}
		if isAllCapsHeader(line) {
			headers = append(headers, line)
			continue
		}
		l := Line{Text: line}
		if ing.Food != nil && ing.Food.Label != nil {
			l.Label = strings.TrimSpace(ing.Food.Label.Name)
		}
		add(l)
	}
	return out
}

// unparsedText is the text of a line with no named food: Display for a
// nameless food or an unresolvable reference, else Note.
func unparsedText(ing RawIngredient) string {
	line := strings.TrimSpace(ing.Note)
	if ing.Food != nil && strings.TrimSpace(ing.Display) != "" {
		line = strings.TrimSpace(ing.Display)
	}
	if line == "" && ing.ReferencedRecipe != nil {
		line = strings.TrimSpace(ing.Display)
	}
	return line
}

// countUnits are units that name whole items to buy, singular and plural.
// Clove and stalk are parts of an item (garlic, celery), so they carry no count.
var countUnits = map[string]bool{}

func init() {
	for _, u := range []string{
		"can", "jar", "head", "bunch", "package", "pkg", "bag", "box", "bottle",
		"loaf", "container", "block", "ear", "link", "fillet", "piece",
	} {
		countUnits[u] = true
		countUnits[u+"s"] = true
	}
	for _, u := range []string{"bunches", "boxes", "loaves"} {
		countUnits[u] = true
	}
}

// itemCount is the quantity rounded up when it counts whole items (no unit,
// or a count unit), else 0. Mealie stores an unknown quantity as 0.
func itemCount(ing RawIngredient) int {
	if ing.Quantity == nil || !(*ing.Quantity > 0) || math.IsInf(*ing.Quantity, 0) {
		return 0
	}
	if ing.Unit != nil && !isCountUnit(ing.Unit) {
		return 0
	}
	// The epsilon keeps float noise (2.0000001) from rounding up a whole count.
	q := math.Ceil(*ing.Quantity - 1e-9)
	if q > math.MaxInt32 {
		return 0
	}
	return int(q)
}

// isCountUnit reports a unit with no names, or any name in countUnits.
func isCountUnit(u *Unit) bool {
	names := []string{u.Name, u.PluralName, u.Abbreviation, u.PluralAbbreviation}
	for _, a := range u.Aliases {
		names = append(names, a.Name)
	}
	named := false
	for _, n := range names {
		n = strings.TrimSuffix(strings.ToLower(strings.TrimSpace(n)), ".")
		if n == "" {
			continue
		}
		named = true
		if countUnits[n] {
			return true
		}
	}
	return !named
}

// minorWords stay lowercase in a title unless they come first.
var minorWords = map[string]bool{"a": true, "an": true, "and": true, "as": true, "for": true, "in": true, "of": true, "on": true, "or": true, "the": true, "to": true, "with": true}

// titleCase uppercases the first letter of each word; the rest of a word is kept ("BBQ sauce" → "BBQ Sauce").
func titleCase(s string) string {
	words := strings.Fields(s)
	for i, w := range words {
		if i > 0 && minorWords[strings.ToLower(w)] {
			words[i] = strings.ToLower(w)
			continue
		}
		r, size := utf8.DecodeRuneInString(w)
		words[i] = string(unicode.ToUpper(r)) + w[size:]
	}
	return strings.Join(words, " ")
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
