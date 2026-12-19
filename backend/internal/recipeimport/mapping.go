package recipeimport

import (
	"regexp"
	"strings"
)

// MealieRecipe is the Mealie-shaped form of one extracted recipe.
type MealieRecipe struct {
	Name, OrgURL, Description, Notes              string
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
	default:
		m.OrgURL = book + " pg. " + page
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

	if len(r.IngredientLines) > 0 {
		fixed := make([]string, len(r.IngredientLines))
		for i, l := range r.IngredientLines {
			fixed[i] = FixMixedNumbers(l)
		}
		m.Steps = append(m.Steps, strings.Join(fixed, "\n"))
	}
	m.Steps = append(m.Steps, r.Steps...)

	m.Tags = append(append([]string(nil), r.Tags...), "photo-import")
	if r.Incomplete {
		m.Tags = append(m.Tags, "incomplete")
	}
	return m
}
