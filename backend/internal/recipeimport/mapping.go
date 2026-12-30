package recipeimport

import (
	"regexp"
	"strings"
)

// MealieRecipe is the Mealie-shaped form of one extracted recipe.
type MealieRecipe struct {
	Name, OrgURL, Source, Description, Notes      string
	RecipeYield, PrepTime, PerformTime, TotalTime string
	Ingredients                                   []MealieIngredient
	Steps                                         []string
	Categories                                    []string
	Tags                                          []string
}

// MealieIngredient is one parsed ingredient line. Food, Unit and Label are
// names the client resolves to Mealie objects; an empty Food is a note-only line.
type MealieIngredient struct {
	Title, OriginalText     string
	Quantity                float64
	Unit, Food, Label, Note string
}

var mixedNumberRe = regexp.MustCompile(`\b([1-9])([1-9])/([2-8])\b`)

// FixMixedNumbers rewrites OCR-fused mixed numbers ("11/2" -> "1 1/2").
// Only when the fraction is proper (numerator < denominator); "13/2" stays.
func FixMixedNumbers(s string) string {
	return mixedNumberRe.ReplaceAllStringFunc(s, func(m string) string {
		// Match shape is fixed: digit, digit, '/', digit.
		if m[1] < m[3] {
			return m[:1] + " " + m[1:]
		}
		return m
	})
}

func deref(p *string) string {
	if p == nil {
		return ""
	}
	return *p
}

// ToMealie maps one extracted recipe to Mealie fields. The possible-duplicate
// tag is not added here.
func ToMealie(r RecipeResult, book string) MealieRecipe {
	m := MealieRecipe{
		Name:        r.Name,
		Description: deref(r.Description),
		Notes:       deref(r.Notes),
		RecipeYield: deref(r.Servings),
		PrepTime:    deref(r.PrepTime),
		PerformTime: deref(r.CookTime),
		TotalTime:   deref(r.TotalTime),
		Categories:  append([]string(nil), r.Categories...),
	}

	book, page := strings.TrimSpace(book), strings.TrimSpace(deref(r.Page))
	switch {
	case book == "":
	case page == "":
		m.OrgURL = book
		m.Source = book
	default:
		m.OrgURL = book + " pg. " + page
		m.Source = book + ", pg. " + page
	}

	if len(r.IngredientLines) > 0 {
		m.Ingredients, m.Steps = legacyIngredients(r)
	} else {
		m.Ingredients = parsedIngredients(r.Ingredients)
	}
	m.Steps = append(m.Steps, r.Steps...)

	m.Tags = append(append([]string(nil), r.Tags...), "photo-import")
	if r.Incomplete {
		m.Tags = append(m.Tags, "incomplete")
	}
	return m
}

func trimmed(p *string) string { return strings.TrimSpace(deref(p)) }

// parsedIngredients turns each header into the Title of the next item.
func parsedIngredients(in []Ingredient) []MealieIngredient {
	var out []MealieIngredient
	title := ""
	for _, ing := range in {
		text := strings.TrimSpace(FixMixedNumbers(ing.Text))
		if ing.Kind == "header" {
			title = text
			continue
		}
		food := CanonicalFood(trimmed(ing.Food))
		note := trimmed(ing.Note)
		if food == "" && note == "" {
			note = text
		}
		if food == "" && note == "" {
			continue
		}
		mi := MealieIngredient{
			Title: title, OriginalText: text, Unit: trimmed(ing.Unit), Food: food,
			Label: trimmed(ing.Label), Note: TrimFoodFromNote(food, note),
		}
		if ing.Quantity != nil && *ing.Quantity > 0 {
			mi.Quantity = *ing.Quantity
		}
		out = append(out, mi)
		title = ""
	}
	return out
}

// legacyIngredients maps a result from before ingredients were parsed:
// names as note-only lines, the printed list as step 1.
func legacyIngredients(r RecipeResult) ([]MealieIngredient, []string) {
	var ings []MealieIngredient
	for _, ing := range r.Ingredients {
		text := strings.TrimSpace(ing.Text)
		if text == "" {
			continue
		}
		if ing.Kind == "header" {
			text = strings.ToUpper(text)
		}
		ings = append(ings, MealieIngredient{Note: text})
	}
	var steps []string
	if s := ingredientStep(r.IngredientLines); s != "" {
		steps = append(steps, s)
	}
	return ings, steps
}

var (
	saltRe   = regexp.MustCompile(`(?i)^(?:(?:kosher|sea|flaky|fine|coarse|table)\s+)*(?:sea\s+)?salt$`)
	pepperRe = regexp.MustCompile(`(?i)^(?:(?:freshly|fresh|cracked|ground|black)\s+)*pepper$`)
	oilRe    = regexp.MustCompile(`(?i)^(?:(?:vegetable|avocado|canola|grapeseed|neutral|mild|high-heat|cooking)\s+)+oil(\s+spray)?$`)
)

// CanonicalFood folds every plain salt into Salt, plain pepper into Black Pepper,
// and neutral cooking oils (vegetable, avocado, canola…) into Olive Oil.
func CanonicalFood(food string) string {
	switch {
	case saltRe.MatchString(food):
		return "Salt"
	case pepperRe.MatchString(food):
		return "Black Pepper"
	case oilRe.MatchString(food):
		if oilRe.FindStringSubmatch(food)[1] != "" {
			return "Olive Oil Spray"
		}
		return "Olive Oil"
	}
	return food
}

var (
	parenRe = regexp.MustCompile(`\([^)]*\)`)
	spaceRe = regexp.MustCompile(`\s{2,}`)
	commaRe = regexp.MustCompile(`(\s*,\s*){2,}`)
	edgeRe  = regexp.MustCompile(`^[\s,;:-]+|[\s,;:-]+$`)
)

// TrimFoodFromNote removes the food's name from its note. A note naming
// alternatives ("or") is kept whole, and so is a name inside parentheses.
func TrimFoodFromNote(food, note string) string {
	if food == "" || note == "" || strings.Contains(" "+strings.ToLower(parenRe.ReplaceAllString(note, ""))+" ", " or ") {
		return note
	}
	re := regexp.MustCompile(`(?i)(^|[^\w-])` + regexp.QuoteMeta(food) + `(?:e?s)?($|[^\w-])`)
	loc := re.FindStringSubmatchIndex(note)
	if loc == nil || strings.Count(note[:loc[0]], "(") > strings.Count(note[:loc[0]], ")") {
		return note
	}
	out := note[:loc[3]] + " " + note[loc[4]:]
	if food == "Salt" {
		out = regexp.MustCompile(`(?i)\b(kosher|sea)\b`).ReplaceAllString(out, "")
	}
	out = commaRe.ReplaceAllString(spaceRe.ReplaceAllString(out, " "), ", ")
	out = strings.ReplaceAll(strings.ReplaceAll(out, "( ", "("), " ,", ",")
	return edgeRe.ReplaceAllString(out, "")
}

// ingredientStep renders the printed lines as Markdown: "- " items, each
// header on its own line with a blank line before every section but the first.
func ingredientStep(lines []Ingredient) string {
	var b strings.Builder
	for _, l := range lines {
		text := strings.TrimSpace(FixMixedNumbers(l.Text))
		if text == "" {
			continue
		}
		if l.Kind == "header" {
			if b.Len() > 0 {
				b.WriteString("\n")
			}
			b.WriteString(text + "\n")
			continue
		}
		b.WriteString("- " + text + "\n")
	}
	return strings.TrimRight(b.String(), "\n")
}
