package mealie

import (
	"context"
	"errors"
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
// as is a line that references a recipe (see ExpandIngredients).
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

// Subrecipe errors.
const (
	SubNotFound = "not_found"
	SubFailed   = "failed"
	SubTooDeep  = "too_deep"
)

// MaxSubrecipeDepth is how many levels of referenced recipes are followed.
const MaxSubrecipeDepth = 3

// Subrecipe is a referenced recipe's lines; Err is set instead when it could not be read.
type Subrecipe struct {
	ID    string
	Name  string
	Lines []Line
	Err   string
}

// Ingredients is a recipe's own lines plus those of the recipes it references,
// depth first, one entry per reference.
type Ingredients struct {
	Lines      []Line
	Subrecipes []Subrecipe
}

// RawRecipe is the part of a fetched recipe that expansion reads.
type RawRecipe struct {
	ID          string          `json:"id"`
	Slug        string          `json:"slug"`
	Name        string          `json:"name"`
	Ingredients []RawIngredient `json:"recipeIngredient"`
}

// FetchRecipe reads one recipe by slug or id; ErrNotFound marks a missing one.
type FetchRecipe func(ctx context.Context, key string) (RawRecipe, error)

// ExpandIngredients reads a recipe and, recursively, the recipes it references.
// Only the top-level fetch can fail the call; a recipe already in the chain is skipped.
func ExpandIngredients(ctx context.Context, fetch FetchRecipe, slug string) (Ingredients, error) {
	top, err := fetch(ctx, slug)
	if err != nil {
		return Ingredients{}, err
	}
	chain := withKeys(nil, slug, top.ID, top.Slug)
	return Ingredients{
		Lines:      IngredientLines(top.Ingredients),
		Subrecipes: expandRefs(ctx, fetch, top.Ingredients, chain, 1, []Subrecipe{}),
	}, nil
}

func expandRefs(ctx context.Context, fetch FetchRecipe, ings []RawIngredient, chain map[string]bool, depth int, out []Subrecipe) []Subrecipe {
	for _, ing := range ings {
		ref := ing.ReferencedRecipe
		key := ref.key()
		if key == "" || chain[key] || chain[strings.TrimSpace(ref.Slug)] {
			continue
		}
		sub := Subrecipe{ID: strings.TrimSpace(ref.ID), Name: strings.TrimSpace(ref.Name), Lines: []Line{}}
		if depth > MaxSubrecipeDepth {
			sub.Err = SubTooDeep
			out = append(out, sub)
			continue
		}
		r, err := fetch(ctx, key)
		switch {
		case errors.Is(err, ErrNotFound):
			sub.Err = SubNotFound
		case err != nil:
			sub.Err = SubFailed
		case chain[r.ID]:
			continue
		}
		if sub.ID == "" {
			sub.ID = r.ID
		}
		if sub.Name == "" {
			sub.Name = strings.TrimSpace(r.Name)
		}
		if sub.Err != "" {
			out = append(out, sub)
			continue
		}
		sub.Lines = IngredientLines(r.Ingredients)
		out = append(out, sub)
		out = expandRefs(ctx, fetch, r.Ingredients, withKeys(chain, key, r.ID, r.Slug), depth+1, out)
	}
	return out
}

// withKeys copies chain and adds the non-blank keys, so siblings don't share ancestors.
func withKeys(chain map[string]bool, keys ...string) map[string]bool {
	out := make(map[string]bool, len(chain)+len(keys))
	for k := range chain {
		out[k] = true
	}
	for _, k := range keys {
		if k = strings.TrimSpace(k); k != "" {
			out[k] = true
		}
	}
	return out
}
