package mealie

import (
	"context"
	"errors"
	"strings"
	"sync"
	"time"
)

// Subrecipe errors.
const (
	SubNotFound = "not_found"
	SubFailed   = "failed"
	SubTooDeep  = "too_deep"
	SubTooMany  = "too_many"
)

// Limits on following referenced recipes within one ExpandIngredients call;
// past MaxSubrecipes one too_many entry marks that some were left out.
const (
	MaxSubrecipeDepth   = 3
	MaxSubrecipeFetches = 25
	MaxSubrecipes       = 40
	SubrecipeBudget     = 3 * time.Second // from the call's start; must stay under the browser's API timeout
	subrecipeWorkers    = 4
)

// Subrecipe is a referenced recipe's lines; Err is set instead when it could
// not be read. Hint is the referencing line's text; Path names the
// sub-recipes it is nested under, outermost first.
type Subrecipe struct {
	ID    string
	Name  string
	Hint  string
	Path  []string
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
// It is called concurrently.
type FetchRecipe func(ctx context.Context, key string) (RawRecipe, error)

// ExpandIngredients reads a recipe and, recursively, the recipes it references.
// Only the top-level fetch can fail the call; a recipe already in the chain is skipped.
func ExpandIngredients(ctx context.Context, fetch FetchRecipe, slug string) (Ingredients, error) {
	return expandIngredients(ctx, fetch, slug, time.Now().Add(SubrecipeBudget))
}

type fetched struct {
	r   RawRecipe
	err error
}

// subNode is one reference; children are filled once its recipe is read.
type subNode struct {
	sub      Subrecipe
	key      string
	chain    map[string]bool
	depth    int
	omit     bool // a cycle, or past the entry cap's marker
	children []*subNode
}

func expandIngredients(ctx context.Context, fetch FetchRecipe, slug string, deadline time.Time) (Ingredients, error) {
	top, err := fetch(ctx, slug)
	if err != nil {
		return Ingredients{}, err
	}
	subCtx, cancel := context.WithDeadline(ctx, deadline)
	defer cancel()

	memo := map[string]fetched{}
	fetches, entries := 0, 0
	roots := childNodes(top.Ingredients, withKeys(nil, slug, top.ID, top.Slug), []string{}, 1)
	// Level by level so caps apply in a fixed order whatever the fetch timing.
	for level := roots; len(level) > 0; {
		toFetch := []string{}
		queued := map[string]bool{}
		for _, n := range level {
			entries++
			switch {
			case entries == MaxSubrecipes+1:
				n.sub.Err = SubTooMany
			case entries > MaxSubrecipes+1:
				n.sub.Err, n.omit = SubTooMany, true
			case n.depth > MaxSubrecipeDepth:
				n.sub.Err = SubTooDeep
			case hasMemo(memo, n.key) || queued[n.key]:
			case fetches >= MaxSubrecipeFetches:
				n.sub.Err = SubTooMany
			default:
				fetches++
				queued[n.key] = true
				toFetch = append(toFetch, n.key)
			}
		}
		fetchAll(subCtx, fetch, toFetch, memo)
		next := []*subNode{}
		for _, n := range level {
			if n.sub.Err != "" {
				continue
			}
			f := memo[n.key]
			switch {
			case errors.Is(f.err, ErrNotFound):
				n.sub.Err = SubNotFound
			case f.err != nil:
				n.sub.Err = SubFailed
			case n.chain[f.r.ID]:
				n.omit = true
				continue
			}
			if n.sub.ID == "" {
				n.sub.ID = f.r.ID
			}
			if n.sub.Name == "" {
				n.sub.Name = strings.TrimSpace(f.r.Name)
			}
			if n.sub.Err != "" {
				continue
			}
			n.sub.Lines = IngredientLines(f.r.Ingredients)
			path := append(append([]string{}, n.sub.Path...), n.sub.Name)
			n.children = childNodes(f.r.Ingredients, withKeys(n.chain, n.key, f.r.ID, f.r.Slug), path, n.depth+1)
			next = append(next, n.children...)
		}
		level = next
	}
	return Ingredients{Lines: IngredientLines(top.Ingredients), Subrecipes: flatten(roots, []Subrecipe{})}, nil
}

// childNodes lists the references in ings that are not already in the chain.
func childNodes(ings []RawIngredient, chain map[string]bool, path []string, depth int) []*subNode {
	out := []*subNode{}
	for _, ing := range ings {
		ref := ing.ReferencedRecipe
		key := ref.key()
		if key == "" || chain[key] || chain[strings.TrimSpace(ref.Slug)] {
			continue
		}
		hint := strings.TrimSpace(ing.Display)
		if hint == "" {
			hint = strings.TrimSpace(ing.Note)
		}
		out = append(out, &subNode{
			sub: Subrecipe{
				ID: strings.TrimSpace(ref.ID), Name: strings.TrimSpace(ref.Name),
				Hint: hint, Path: path, Lines: []Line{},
			},
			key: key, chain: chain, depth: depth,
		})
	}
	return out
}

func hasMemo(memo map[string]fetched, key string) bool {
	_, ok := memo[key]
	return ok
}

// fetchAll reads keys with bounded concurrency into memo, also under each
// recipe's id and slug. Keys not started before ctx ends record ctx's error.
func fetchAll(ctx context.Context, fetch FetchRecipe, keys []string, memo map[string]fetched) {
	results := make([]fetched, len(keys))
	sem := make(chan struct{}, subrecipeWorkers)
	var wg sync.WaitGroup
	for i, key := range keys {
		wg.Add(1)
		go func() {
			defer wg.Done()
			select {
			case sem <- struct{}{}:
				defer func() { <-sem }()
			case <-ctx.Done():
				results[i] = fetched{err: ctx.Err()}
				return
			}
			if err := ctx.Err(); err != nil {
				results[i] = fetched{err: err}
				return
			}
			r, err := fetch(ctx, key)
			results[i] = fetched{r: r, err: err}
		}()
	}
	wg.Wait()
	for i, key := range keys {
		memo[key] = results[i]
		if results[i].err == nil {
			for _, alias := range []string{results[i].r.ID, results[i].r.Slug} {
				if alias = strings.TrimSpace(alias); alias != "" && !hasMemo(memo, alias) {
					memo[alias] = results[i]
				}
			}
		}
	}
}

func flatten(nodes []*subNode, out []Subrecipe) []Subrecipe {
	for _, n := range nodes {
		if n.omit {
			continue
		}
		out = append(out, n.sub)
		out = flatten(n.children, out)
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
