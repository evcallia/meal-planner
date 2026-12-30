// Package mealie is a minimal client for the Mealie REST API (v3).
package mealie

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime/multipart"
	"net/http"
	"net/textproto"
	"net/url"
	"sort"
	"strings"
	"time"

	"github.com/google/uuid"

	"mealplanner/internal/recipeimport"
)

// Organizer is a Mealie tag or category object, kept as returned so it can be
// echoed back inside a recipe.
type Organizer map[string]any

// Mealie is the surface the import processor depends on.
type Mealie interface {
	NameExists(ctx context.Context, name string) (bool, error)
	CreateEmpty(ctx context.Context, name string) (string, error)
	UpdateRecipe(ctx context.Context, slug string, r recipeimport.MealieRecipe) error
	EnsureTag(ctx context.Context, name string) (Organizer, error)
	EnsureCategory(ctx context.Context, name string) (Organizer, error)
	UploadAsset(ctx context.Context, slug, name string, jpg []byte) error
	AssetNames(ctx context.Context, slug string) ([]string, error)
	SetImage(ctx context.Context, slug string, jpg []byte) error
}

var _ Mealie = (*Client)(nil)

// ErrNotFound wraps a 404 from Mealie.
var ErrNotFound = errors.New("not found")

const (
	requestTimeout  = 2 * time.Minute // whole request, upload included; covers a proxy waking Mealie
	maxResponseSize = 16 << 20
)

type Client struct {
	base, token string
	hc          *http.Client
}

func New(baseURL, token string, hc *http.Client) *Client {
	if hc == nil {
		hc = &http.Client{Timeout: requestTimeout}
	}
	return &Client{
		base:  strings.TrimRight(baseURL, "/"),
		token: token,
		hc:    hc,
	}
}

// RecipeURL is the browser link to a recipe; "home" is the Mealie group slug.
func RecipeURL(publicURL, slug string) string {
	return strings.TrimRight(publicURL, "/") + "/g/home/r/" + slug
}

// do sends one authenticated request. When out is non-nil the response must
// be JSON; an HTML/other 200 is a proxy page shown while Mealie starts.
func (c *Client) do(ctx context.Context, method, path, query, contentType string, body []byte, out any) error {
	u := c.base + path
	if query != "" {
		u += "?" + query
	}
	var rd io.Reader
	if body != nil {
		rd = bytes.NewReader(body)
	}
	req, err := http.NewRequestWithContext(ctx, method, u, rd)
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+c.token)
	if contentType != "" {
		req.Header.Set("Content-Type", contentType)
	}
	resp, err := c.hc.Do(req)
	if err != nil {
		return fmt.Errorf("mealie %s %s: %w", method, path, err)
	}
	defer resp.Body.Close()
	data, err := io.ReadAll(io.LimitReader(resp.Body, maxResponseSize+1))
	if err != nil {
		return fmt.Errorf("mealie %s %s: read body: %w", method, path, err)
	}
	if len(data) > maxResponseSize {
		return fmt.Errorf("mealie %s %s: response too large", method, path)
	}
	if resp.StatusCode < 200 || resp.StatusCode > 299 {
		snippet := string(data)
		if c.token != "" {
			snippet = strings.ReplaceAll(snippet, c.token, "***")
		}
		if len(snippet) > 200 {
			snippet = snippet[:200]
		}
		if resp.StatusCode == http.StatusNotFound {
			return fmt.Errorf("mealie %s %s: status %d: %s: %w", method, path, resp.StatusCode, snippet, ErrNotFound)
		}
		return fmt.Errorf("mealie %s %s: status %d: %s", method, path, resp.StatusCode, snippet)
	}
	if out == nil {
		return nil
	}
	if ct := resp.Header.Get("Content-Type"); !strings.Contains(strings.ToLower(ct), "json") {
		return fmt.Errorf("mealie %s %s: mealie not awake (status %d, content-type %q)", method, path, resp.StatusCode, ct)
	}
	if err := json.Unmarshal(data, out); err != nil {
		return fmt.Errorf("mealie %s %s: decode: %w", method, path, err)
	}
	return nil
}

func (c *Client) doJSON(ctx context.Context, method, path, query string, in, out any) error {
	var b []byte
	if in != nil {
		var err error
		if b, err = json.Marshal(in); err != nil {
			return err
		}
	}
	ct := ""
	if b != nil {
		ct = "application/json"
	}
	return c.do(ctx, method, path, query, ct, b, out)
}

// RecipeSummary is the list-view identity of a Mealie recipe.
type RecipeSummary struct{ ID, Slug, Name string }

const (
	listPageSize = 200
	maxListPages = 100
)

// ListRecipes returns every recipe, ordered by name so paging is stable.
func (c *Client) ListRecipes(ctx context.Context) ([]RecipeSummary, error) {
	out := []RecipeSummary{}
	for page := 1; page <= maxListPages; page++ {
		var res struct {
			Items []struct {
				ID   string `json:"id"`
				Slug string `json:"slug"`
				Name string `json:"name"`
			} `json:"items"`
			TotalPages int `json:"total_pages"`
		}
		q := fmt.Sprintf("page=%d&perPage=%d&orderBy=name&orderDirection=asc", page, listPageSize)
		if err := c.doJSON(ctx, http.MethodGet, "/api/recipes", q, nil, &res); err != nil {
			return nil, err
		}
		for _, it := range res.Items {
			out = append(out, RecipeSummary{ID: it.ID, Slug: it.Slug, Name: it.Name})
		}
		// A full page keeps paging even when total_pages is missing.
		if len(res.Items) == 0 || (page >= res.TotalPages && len(res.Items) < listPageSize) {
			return out, nil
		}
	}
	return nil, fmt.Errorf("mealie list recipes: more than %d pages", maxListPages)
}

// RecipeIngredients returns the recipe's ingredients as text lines with
// labels, plus those of the recipes it references.
func (c *Client) RecipeIngredients(ctx context.Context, slug string) (Ingredients, error) {
	return ExpandIngredients(ctx, c.rawRecipe, slug)
}

// rawRecipe reads one recipe; key is its slug or id.
func (c *Client) rawRecipe(ctx context.Context, key string) (RawRecipe, error) {
	var res RawRecipe
	err := c.doJSON(ctx, http.MethodGet, "/api/recipes/"+url.PathEscape(key), "", nil, &res)
	return res, err
}

// NameExists reports whether a recipe with exactly this name (trimmed,
// case-insensitive) exists; Mealie's search is fuzzy so results are re-checked.
func (c *Client) NameExists(ctx context.Context, name string) (bool, error) {
	q := "search=" + url.QueryEscape(name) + "&perPage=50"
	var res struct {
		Items []struct {
			Name string `json:"name"`
		} `json:"items"`
	}
	if err := c.doJSON(ctx, http.MethodGet, "/api/recipes", q, nil, &res); err != nil {
		return false, err
	}
	want := strings.ToLower(strings.TrimSpace(name))
	for _, it := range res.Items {
		if strings.ToLower(strings.TrimSpace(it.Name)) == want {
			return true, nil
		}
	}
	return false, nil
}

func (c *Client) EnsureTag(ctx context.Context, name string) (Organizer, error) {
	return c.ensure(ctx, "tags", name)
}

func (c *Client) EnsureCategory(ctx context.Context, name string) (Organizer, error) {
	return c.ensure(ctx, "categories", name)
}

// ensure looks the organizer up on every call (no cache, so a Mealie-side
// delete or wipe is picked up) and creates it when missing.
func (c *Client) ensure(ctx context.Context, kind, name string) (Organizer, error) {
	name = strings.TrimSpace(name)
	path := "/api/organizers/" + kind
	var list struct {
		Items []Organizer `json:"items"`
	}
	if err := c.doJSON(ctx, http.MethodGet, path, "perPage=-1", nil, &list); err != nil {
		return nil, err
	}
	for _, o := range list.Items {
		if n, _ := o["name"].(string); strings.EqualFold(strings.TrimSpace(n), name) {
			return o, nil
		}
	}
	var created Organizer
	if err := c.doJSON(ctx, http.MethodPost, path, "", map[string]string{"name": name}, &created); err != nil {
		return nil, err
	}
	return created, nil
}

func (c *Client) organizers(ctx context.Context, names []string, f func(context.Context, string) (Organizer, error)) ([]Organizer, error) {
	out := []Organizer{}
	for _, n := range names {
		if strings.TrimSpace(n) == "" {
			continue
		}
		o, err := f(ctx, n)
		if err != nil {
			return nil, err
		}
		out = append(out, o)
	}
	return out, nil
}

// CreateEmpty creates a bare recipe and returns its slug.
func (c *Client) CreateEmpty(ctx context.Context, name string) (string, error) {
	var slug string
	if err := c.doJSON(ctx, http.MethodPost, "/api/recipes", "", map[string]string{"name": name}, &slug); err != nil {
		return "", err
	}
	return slug, nil
}

// UpdateRecipe fills in an existing recipe. The full GET body is sent back on
// PUT so fields not set here are preserved; safe to repeat.
func (c *Client) UpdateRecipe(ctx context.Context, slug string, r recipeimport.MealieRecipe) error {
	cats, err := c.organizers(ctx, r.Categories, c.EnsureCategory)
	if err != nil {
		return err
	}
	tags, err := c.organizers(ctx, r.Tags, c.EnsureTag)
	if err != nil {
		return err
	}
	path := "/api/recipes/" + url.PathEscape(slug)
	m := map[string]any{}
	if err := c.doJSON(ctx, http.MethodGet, path, "", nil, &m); err != nil {
		return err
	}
	ings, err := c.ingredients(ctx, r.Ingredients)
	if err != nil {
		return err
	}
	steps := make([]any, 0, len(r.Steps))
	for _, s := range r.Steps {
		steps = append(steps, map[string]any{
			"id": uuid.NewString(), "title": "", "summary": "", "text": s,
			"ingredientReferences": []any{},
		})
	}
	notes := []any{}
	// Mealie shows orgURL only when it is a web link, so the book goes in a note too.
	if r.Source != "" {
		notes = append(notes, map[string]any{"title": "Source", "text": r.Source})
	}
	if r.Notes != "" {
		notes = append(notes, map[string]any{"title": "", "text": r.Notes})
	}
	// name, slug and ids stay as the GET returned them: Mealie renames a
	// duplicate to "<name> (1)", and a PUT with the original name is rejected.
	m["orgURL"] = r.OrgURL
	settings, _ := m["settings"].(map[string]any)
	if settings == nil {
		settings = map[string]any{}
	}
	settings["showAssets"] = true
	m["settings"] = settings
	m["description"] = r.Description
	m["notes"] = notes
	m["recipeYield"] = r.RecipeYield
	m["prepTime"] = r.PrepTime
	m["performTime"] = r.PerformTime
	m["totalTime"] = r.TotalTime
	m["recipeIngredient"] = ings
	m["recipeInstructions"] = steps
	m["recipeCategory"] = cats
	m["tags"] = tags
	if err := c.doJSON(ctx, http.MethodPut, path, "", m, &map[string]any{}); err != nil {
		return err
	}
	return nil
}

func multipartBody(fields [][2]string, fileField, fileName string, data []byte) (string, []byte, error) {
	var buf bytes.Buffer
	w := multipart.NewWriter(&buf)
	for _, f := range fields {
		if err := w.WriteField(f[0], f[1]); err != nil {
			return "", nil, err
		}
	}
	h := textproto.MIMEHeader{}
	h.Set("Content-Disposition", fmt.Sprintf(`form-data; name=%q; filename=%q`, fileField, fileName))
	h.Set("Content-Type", "image/jpeg")
	pw, err := w.CreatePart(h)
	if err != nil {
		return "", nil, err
	}
	if _, err := pw.Write(data); err != nil {
		return "", nil, err
	}
	if err := w.Close(); err != nil {
		return "", nil, err
	}
	return w.FormDataContentType(), buf.Bytes(), nil
}

// UploadAsset attaches a JPEG to the recipe as a file asset.
func (c *Client) UploadAsset(ctx context.Context, slug, name string, jpg []byte) error {
	ct, body, err := multipartBody([][2]string{{"name", name}, {"icon", "mdi-file-image"}, {"extension", "jpg"}}, "file", name+".jpg", jpg)
	if err != nil {
		return err
	}
	return c.do(ctx, http.MethodPost, "/api/recipes/"+url.PathEscape(slug)+"/assets", "", ct, body, nil)
}

// AssetNames lists the names of the recipe's assets.
func (c *Client) AssetNames(ctx context.Context, slug string) ([]string, error) {
	var res struct {
		Assets []struct {
			Name string `json:"name"`
		} `json:"assets"`
	}
	if err := c.doJSON(ctx, http.MethodGet, "/api/recipes/"+url.PathEscape(slug), "", nil, &res); err != nil {
		return nil, err
	}
	names := make([]string, 0, len(res.Assets))
	for _, a := range res.Assets {
		names = append(names, a.Name)
	}
	return names, nil
}

// SetImage replaces the recipe's cover image.
func (c *Client) SetImage(ctx context.Context, slug string, jpg []byte) error {
	ct, body, err := multipartBody([][2]string{{"extension", "jpg"}}, "image", "image.jpg", jpg)
	if err != nil {
		return err
	}
	return c.do(ctx, http.MethodPut, "/api/recipes/"+url.PathEscape(slug)+"/image", "", ct, body, nil)
}

type catalogItem = map[string]any

// catalog holds Mealie's foods, units and labels for one recipe update.
type catalog struct {
	foods, units, labels []catalogItem
}

func (c *Client) list(ctx context.Context, path string) ([]catalogItem, error) {
	var res struct {
		Items []catalogItem `json:"items"`
	}
	if err := c.doJSON(ctx, http.MethodGet, path, "perPage=-1", nil, &res); err != nil {
		return nil, err
	}
	return res.Items, nil
}

func (c *Client) loadCatalog(ctx context.Context) (catalog, error) {
	var cat catalog
	var err error
	if cat.foods, err = c.list(ctx, "/api/foods"); err != nil {
		return cat, err
	}
	if cat.units, err = c.list(ctx, "/api/units"); err != nil {
		return cat, err
	}
	cat.labels, err = c.list(ctx, "/api/groups/labels")
	return cat, err
}

func names(items []catalogItem) []string {
	out := make([]string, 0, len(items))
	for _, it := range items {
		if n, _ := it["name"].(string); strings.TrimSpace(n) != "" {
			out = append(out, strings.TrimSpace(n))
		}
	}
	sort.Strings(out)
	return out
}

// Catalog returns the food, unit and label names an import prompt is given.
func (c *Client) Catalog(ctx context.Context) (recipeimport.Catalog, error) {
	cat, err := c.loadCatalog(ctx)
	if err != nil {
		return recipeimport.Catalog{}, err
	}
	return recipeimport.Catalog{Foods: names(cat.foods), Units: names(cat.units), Labels: names(cat.labels)}, nil
}

// nameKey folds case, spacing and a plural last word, so "Green Onions"
// finds "green onion".
func nameKey(s string) string {
	words := strings.Fields(strings.ToLower(s))
	if len(words) == 0 {
		return ""
	}
	w := words[len(words)-1]
	switch {
	case strings.HasSuffix(w, "ies") && len(w) > 4:
		w = w[:len(w)-3] + "y"
	case strings.HasSuffix(w, "oes"), strings.HasSuffix(w, "ches"), strings.HasSuffix(w, "shes"),
		strings.HasSuffix(w, "ses") && !strings.HasSuffix(w, "sses"), strings.HasSuffix(w, "xes"):
		w = w[:len(w)-2]
	case strings.HasSuffix(w, "s") && !strings.HasSuffix(w, "ss") && !strings.HasSuffix(w, "us"):
		w = w[:len(w)-1]
	}
	words[len(words)-1] = w
	return strings.Join(words, " ")
}

// find returns the item whose name, plural or abbreviation matches name.
func find(items []catalogItem, name string) catalogItem {
	k := nameKey(name)
	for _, field := range []string{"name", "pluralName", "abbreviation", "pluralAbbreviation"} {
		for _, it := range items {
			if v, _ := it[field].(string); v != "" && nameKey(v) == k {
				return it
			}
		}
	}
	return nil
}

func (c *Client) ensureFood(ctx context.Context, cat *catalog, name, label string) (catalogItem, error) {
	if f := find(cat.foods, name); f != nil {
		return f, nil
	}
	body := map[string]any{"name": name}
	if l := find(cat.labels, label); l != nil {
		body["labelId"] = l["id"]
	}
	var created catalogItem
	if err := c.doJSON(ctx, http.MethodPost, "/api/foods", "", body, &created); err != nil {
		return nil, err
	}
	cat.foods = append(cat.foods, created)
	return created, nil
}

func (c *Client) ensureUnit(ctx context.Context, cat *catalog, name string) (catalogItem, error) {
	if u := find(cat.units, name); u != nil {
		return u, nil
	}
	var created catalogItem
	if err := c.doJSON(ctx, http.MethodPost, "/api/units", "", map[string]any{"name": name}, &created); err != nil {
		return nil, err
	}
	cat.units = append(cat.units, created)
	return created, nil
}

// ingredients resolves each line's food and unit, creating missing ones.
func (c *Client) ingredients(ctx context.Context, in []recipeimport.MealieIngredient) ([]any, error) {
	out := make([]any, 0, len(in))
	var cat *catalog
	for _, ing := range in {
		var food, unit any
		if ing.Food != "" || ing.Unit != "" {
			if cat == nil {
				loaded, err := c.loadCatalog(ctx)
				if err != nil {
					return nil, err
				}
				cat = &loaded
			}
		}
		if ing.Food != "" {
			f, err := c.ensureFood(ctx, cat, ing.Food, ing.Label)
			if err != nil {
				return nil, err
			}
			food = f
		}
		if ing.Unit != "" {
			u, err := c.ensureUnit(ctx, cat, ing.Unit)
			if err != nil {
				return nil, err
			}
			unit = u
		}
		display := ""
		if food == nil && unit == nil {
			display = ing.Note
		}
		out = append(out, map[string]any{
			"quantity": ing.Quantity, "unit": unit, "food": food, "note": ing.Note,
			"display": display, "title": ing.Title, "originalText": ing.OriginalText,
			"referenceId": uuid.NewString(),
		})
	}
	return out, nil
}
