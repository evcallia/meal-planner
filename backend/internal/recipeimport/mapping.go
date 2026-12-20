package recipeimport

import (
	"regexp"
	"strings"
)

// MealieRecipe is the Mealie-shaped form of one extracted recipe.
type MealieRecipe struct {
	Name, OrgURL, Source, Description, Notes      string
	RecipeYield, PrepTime, PerformTime, TotalTime string
	Ingredients                                   []string
	Steps                                         []string
	Categories                                    []string
	Tags                                          []string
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

	for _, ing := range r.Ingredients {
		text := strings.TrimSpace(ing.Text)
		if text == "" {
			continue
		}
		if ing.Kind == "header" {
			text = strings.ToUpper(text)
		}
		m.Ingredients = append(m.Ingredients, text)
	}

	if s := ingredientStep(r.IngredientLines); s != "" {
		m.Steps = append(m.Steps, s)
	}
	m.Steps = append(m.Steps, r.Steps...)

	m.Tags = append(append([]string(nil), r.Tags...), "photo-import")
	if r.Incomplete {
		m.Tags = append(m.Tags, "incomplete")
	}
	return m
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
