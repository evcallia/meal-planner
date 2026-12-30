package mealie

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"os"
	"reflect"
	"sort"
	"strings"
	"sync"
	"testing"

	"mealplanner/internal/recipeimport"
)

type rec struct {
	Method, Path, Query, CT, Auth string
	Body                          []byte
}

type fake struct {
	mu   sync.Mutex
	reqs []rec
	h    func(w http.ResponseWriter, r *http.Request, body []byte)
	// catalog, when set, answers food/unit/label calls inside recipeServer.
	catalog func(w http.ResponseWriter, r *http.Request, body []byte) bool
}

func (f *fake) server(t *testing.T) *httptest.Server {
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		b, _ := io.ReadAll(r.Body)
		f.mu.Lock()
		f.reqs = append(f.reqs, rec{r.Method, r.URL.Path, r.URL.RawQuery, r.Header.Get("Content-Type"), r.Header.Get("Authorization"), b})
		f.mu.Unlock()
		f.h(w, r, b)
	}))
	t.Cleanup(s.Close)
	return s
}

func js(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(code)
	json.NewEncoder(w).Encode(v)
}

func organizerHandler(existing map[string][]map[string]any) func(w http.ResponseWriter, r *http.Request, b []byte) {
	return func(w http.ResponseWriter, r *http.Request, b []byte) {
		kind := strings.TrimPrefix(r.URL.Path, "/api/organizers/")
		if r.Method == "GET" {
			js(w, 200, map[string]any{"items": existing[kind]})
			return
		}
		var in map[string]any
		json.Unmarshal(b, &in)
		js(w, 201, map[string]any{"id": "new-" + in["name"].(string), "name": in["name"], "slug": "s"})
	}
}

func TestEnsureTagCreatesWhenMissing(t *testing.T) {
	f := &fake{h: organizerHandler(nil)}
	s := f.server(t)
	c := New(s.URL, "tok", s.Client())
	o, err := c.EnsureTag(context.Background(), "Dessert")
	if err != nil || o["id"] != "new-Dessert" {
		t.Fatalf("o=%v err=%v", o, err)
	}
	if f.reqs[0].Path != "/api/organizers/tags" || f.reqs[0].Query != "perPage=-1" || f.reqs[1].Method != "POST" {
		t.Fatalf("reqs %+v", f.reqs)
	}
}

func TestEnsureTagSeesOrganizersChangedInMealie(t *testing.T) {
	existing := map[string][]map[string]any{}
	f := &fake{h: organizerHandler(existing)}
	s := f.server(t)
	c := New(s.URL, "tok", s.Client())
	if _, err := c.EnsureTag(context.Background(), "Dessert"); err != nil {
		t.Fatal(err)
	}
	existing["tags"] = []map[string]any{{"id": "t2", "name": "Dessert", "slug": "dessert"}}
	o, err := c.EnsureTag(context.Background(), "dessert")
	if err != nil || o["id"] != "t2" {
		t.Fatalf("stale organizer: o=%v err=%v", o, err)
	}
}

func TestEnsureCategoryReusesExisting(t *testing.T) {
	f := &fake{h: organizerHandler(map[string][]map[string]any{"categories": {{"id": "c1", "name": "Dinner", "slug": "dinner"}}})}
	s := f.server(t)
	o, err := New(s.URL, "tok", s.Client()).EnsureCategory(context.Background(), "dINNER")
	if err != nil || o["id"] != "c1" {
		t.Fatalf("o=%v err=%v", o, err)
	}
	for _, r := range f.reqs {
		if r.Method == "POST" {
			t.Fatal("unexpected POST")
		}
	}
}

func recipeServer(t *testing.T, f *fake) *httptest.Server {
	fixture, err := os.ReadFile("testdata/recipe.json")
	if err != nil {
		t.Fatal(err)
	}
	org := organizerHandler(map[string][]map[string]any{"categories": {{"id": "c1", "name": "Dinner"}}})
	f.h = func(w http.ResponseWriter, r *http.Request, b []byte) {
		switch {
		case strings.HasPrefix(r.URL.Path, "/api/organizers/"):
			org(w, r, b)
		case f.catalog != nil && f.catalog(w, r, b):
		case r.Method == "POST" && r.URL.Path == "/api/recipes":
			js(w, 201, "my-slug")
		case r.Method == "GET" && r.URL.Path == "/api/recipes/my-slug":
			w.Header().Set("Content-Type", "application/json")
			w.Write(fixture)
		case r.Method == "PUT" && r.URL.Path == "/api/recipes/my-slug":
			js(w, 200, map[string]any{"slug": "my-slug"})
		default:
			w.WriteHeader(404)
		}
	}
	return f.server(t)
}

func putBody(t *testing.T, f *fake) map[string]any {
	for _, r := range f.reqs {
		if r.Method == "PUT" {
			var m map[string]any
			if err := json.Unmarshal(r.Body, &m); err != nil {
				t.Fatal(err)
			}
			return m
		}
	}
	t.Fatal("no PUT")
	return nil
}

func TestCreateRecipeSequence(t *testing.T) {
	f := &fake{}
	s := recipeServer(t, f)
	c := New(s.URL, "tok", s.Client())
	slug, err := createRecipe(c, context.Background(), recipeimport.MealieRecipe{
		Name: "Soup", OrgURL: "Book", Source: "Book, pg. 3", Description: "d", Notes: "n", RecipeYield: "4",
		PrepTime: "5 min", PerformTime: "10 min", TotalTime: "15 min",
		Ingredients: []recipeimport.MealieIngredient{{Note: "1 cup a"}, {Note: "2 b"}}, Steps: []string{"Mix", "Bake"},
		Categories: []string{"Dinner"}, Tags: []string{"Quick"},
	})
	if err != nil || slug != "my-slug" {
		t.Fatalf("slug=%q err=%v", slug, err)
	}
	for _, r := range f.reqs {
		if r.Auth != "Bearer tok" {
			t.Fatalf("%s %s auth %q", r.Method, r.Path, r.Auth)
		}
	}
	var seq []string
	for _, r := range f.reqs {
		if r.Path == "/api/recipes" || strings.HasPrefix(r.Path, "/api/recipes/") {
			seq = append(seq, r.Method)
		}
	}
	if strings.Join(seq, ",") != "POST,GET,PUT" {
		t.Fatalf("seq %v", seq)
	}
	m := putBody(t, f)
	ings := m["recipeIngredient"].([]any)
	if len(ings) != 2 || ings[0].(map[string]any)["note"] != "1 cup a" || ings[1].(map[string]any)["display"] != "2 b" {
		t.Fatalf("ings %v", ings)
	}
	if id, _ := ings[0].(map[string]any)["referenceId"].(string); len(id) != 36 {
		t.Fatalf("referenceId %v", ings[0])
	}
	steps := m["recipeInstructions"].([]any)
	st := steps[0].(map[string]any)
	if st["text"] != "Mix" || len(st["id"].(string)) != 36 || len(st["ingredientReferences"].([]any)) != 0 {
		t.Fatalf("steps %v", steps)
	}
	if m["name"] != "Salmon Cakes" || m["orgURL"] != "Book" || m["recipeYield"] != "4" || m["prepTime"] != "5 min" ||
		m["performTime"] != "10 min" || m["totalTime"] != "15 min" || m["description"] != "d" {
		t.Fatalf("fields %v", m)
	}
	if st, _ := m["settings"].(map[string]any); st == nil || st["showAssets"] != true {
		t.Fatalf("settings %v", m["settings"])
	}
	notes := m["notes"].([]any)
	if len(notes) != 2 || notes[0].(map[string]any)["title"] != "Source" ||
		notes[0].(map[string]any)["text"] != "Book, pg. 3" || notes[1].(map[string]any)["text"] != "n" {
		t.Fatalf("notes %v", notes)
	}
	if _, ok := m["settings"]; !ok {
		t.Fatal("unknown field settings lost")
	}
	if tags := m["tags"].([]any); tags[0].(map[string]any)["name"] != "Quick" {
		t.Fatalf("tags %v", tags)
	}
}

func TestCreateRecipeSetsCategories(t *testing.T) {
	f := &fake{}
	s := recipeServer(t, f)
	_, err := createRecipe(New(s.URL, "tok", s.Client()), context.Background(),
		recipeimport.MealieRecipe{Name: "x", Categories: []string{"dinner", "Lunch"}})
	if err != nil {
		t.Fatal(err)
	}
	cats := putBody(t, f)["recipeCategory"].([]any)
	if len(cats) != 2 || cats[0].(map[string]any)["name"] != "Dinner" || cats[1].(map[string]any)["name"] != "Lunch" {
		t.Fatalf("cats %v", cats)
	}
}

func TestCreateRecipeEncodesEmptyAsArrays(t *testing.T) {
	f := &fake{}
	s := recipeServer(t, f)
	if _, err := createRecipe(New(s.URL, "tok", s.Client()), context.Background(), recipeimport.MealieRecipe{Name: "x"}); err != nil {
		t.Fatal(err)
	}
	var raw map[string]json.RawMessage
	for _, r := range f.reqs {
		if r.Method == "PUT" {
			json.Unmarshal(r.Body, &raw)
		}
	}
	for _, k := range []string{"recipeIngredient", "recipeInstructions", "recipeCategory", "tags", "notes"} {
		if string(raw[k]) != "[]" {
			t.Errorf("%s = %s, want []", k, raw[k])
		}
	}
}

func TestNameExists(t *testing.T) {
	f := &fake{h: func(w http.ResponseWriter, r *http.Request, _ []byte) {
		js(w, 200, map[string]any{"items": []map[string]any{{"name": "Chili Soup"}, {"name": " chili "}}})
	}}
	s := f.server(t)
	c := New(s.URL, "tok", s.Client())
	if ok, err := c.NameExists(context.Background(), "Chili"); err != nil || !ok {
		t.Fatalf("ok=%v err=%v", ok, err)
	}
	if ok, _ := c.NameExists(context.Background(), "Soup"); ok {
		t.Fatal("substring must not match")
	}
	if f.reqs[0].Path != "/api/recipes" || f.reqs[0].Query != "search=Chili&perPage=50" {
		t.Fatalf("req %+v", f.reqs[0])
	}
}

func TestUploadAssetMultipartFields(t *testing.T) {
	f := &fake{h: func(w http.ResponseWriter, r *http.Request, _ []byte) { js(w, 200, map[string]any{}) }}
	s := f.server(t)
	if err := New(s.URL, "tok", s.Client()).UploadAsset(context.Background(), "my-slug", "page-1", []byte("JPG")); err != nil {
		t.Fatal(err)
	}
	r := f.reqs[0]
	if r.Method != "POST" || r.Path != "/api/recipes/my-slug/assets" {
		t.Fatalf("%s %s", r.Method, r.Path)
	}
	fields, file := parseMultipart(t, r)
	if fields["name"] != "page-1" || fields["icon"] == "" || fields["extension"] != "jpg" || file != "JPG" {
		t.Fatalf("fields %v file %q", fields, file)
	}
}

func TestAssetNames(t *testing.T) {
	f := &fake{h: func(w http.ResponseWriter, r *http.Request, _ []byte) {
		js(w, 200, map[string]any{"slug": "my-slug", "assets": []map[string]any{
			{"name": "page-1", "icon": "mdi-file-image", "fileName": "page-1.jpg"},
			{"name": "page-2", "icon": "mdi-file-image", "fileName": "page-2.jpg"},
		}})
	}}
	s := f.server(t)
	got, err := New(s.URL, "tok", s.Client()).AssetNames(context.Background(), "my-slug")
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 2 || got[0] != "page-1" || got[1] != "page-2" {
		t.Fatalf("names %v", got)
	}
	if r := f.reqs[0]; r.Method != "GET" || r.Path != "/api/recipes/my-slug" {
		t.Fatalf("%s %s", r.Method, r.Path)
	}
}

func TestDefaultClientHasTimeout(t *testing.T) {
	if c := New("http://m", "tok", nil); c.hc.Timeout <= 0 {
		t.Fatalf("timeout %v", c.hc.Timeout)
	}
}

func TestOversizedResponseRejected(t *testing.T) {
	f := &fake{h: func(w http.ResponseWriter, r *http.Request, _ []byte) {
		w.Header().Set("Content-Type", "application/json")
		w.Write([]byte(`"`))
		w.Write([]byte(strings.Repeat("a", maxResponseSize)))
		w.Write([]byte(`"`))
	}}
	s := f.server(t)
	_, err := New(s.URL, "tok", s.Client()).CreateEmpty(context.Background(), "x")
	if err == nil || !strings.Contains(err.Error(), "too large") {
		t.Fatalf("err %v", err)
	}
}

func TestSetImage(t *testing.T) {
	f := &fake{h: func(w http.ResponseWriter, r *http.Request, _ []byte) { js(w, 200, map[string]any{}) }}
	s := f.server(t)
	if err := New(s.URL, "tok", s.Client()).SetImage(context.Background(), "my-slug", []byte("JPG")); err != nil {
		t.Fatal(err)
	}
	r := f.reqs[0]
	fields, file := parseMultipart(t, r)
	if r.Method != "PUT" || r.Path != "/api/recipes/my-slug/image" || fields["extension"] != "jpg" || file != "JPG" {
		t.Fatalf("%+v %v %q", r, fields, file)
	}
}

func parseMultipart(t *testing.T, r rec) (map[string]string, string) {
	_, params, err := mime.ParseMediaType(r.CT)
	if err != nil {
		t.Fatal(err)
	}
	mr := multipart.NewReader(strings.NewReader(string(r.Body)), params["boundary"])
	fields, file := map[string]string{}, ""
	for {
		p, err := mr.NextPart()
		if err != nil {
			break
		}
		b, _ := io.ReadAll(p)
		if p.FormName() == "file" || p.FormName() == "image" {
			file = string(b)
		} else {
			fields[p.FormName()] = string(b)
		}
	}
	return fields, file
}

func TestServerErrorIsReturned(t *testing.T) {
	f := &fake{h: func(w http.ResponseWriter, r *http.Request, _ []byte) {
		w.WriteHeader(500)
		w.Write([]byte("boom tok-secret"))
	}}
	s := f.server(t)
	_, err := createRecipe(New(s.URL, "tok-secret", s.Client()), context.Background(), recipeimport.MealieRecipe{Name: "x"})
	if err == nil || !strings.Contains(err.Error(), "500") || !strings.Contains(err.Error(), "/api/recipes") || !strings.Contains(err.Error(), "POST") {
		t.Fatalf("err = %v", err)
	}
}

func TestNotAwakeWhenHTMLReturned(t *testing.T) {
	f := &fake{h: func(w http.ResponseWriter, r *http.Request, _ []byte) {
		w.Header().Set("Content-Type", "text/html")
		w.Write([]byte("<html>starting</html>"))
	}}
	s := f.server(t)
	_, err := New(s.URL, "tok", s.Client()).NameExists(context.Background(), "x")
	if err == nil || !strings.Contains(err.Error(), "not awake") {
		t.Fatalf("err = %v", err)
	}
}

func TestRecipeURL(t *testing.T) {
	if got := RecipeURL("https://r.example/", "a-b"); got != "https://r.example/g/home/r/a-b" {
		t.Fatal(got)
	}
}

func TestCreateEmptyThenUpdateRecipe(t *testing.T) {
	f := &fake{}
	s := recipeServer(t, f)
	c := New(s.URL, "tok", s.Client())
	slug, err := c.CreateEmpty(context.Background(), "Soup")
	if err != nil || slug != "my-slug" {
		t.Fatalf("slug=%q err=%v", slug, err)
	}
	for _, r := range f.reqs {
		if r.Method == "PUT" {
			t.Fatal("CreateEmpty must not PUT")
		}
	}
	if err := c.UpdateRecipe(context.Background(), slug, recipeimport.MealieRecipe{Name: "Soup", Steps: []string{"Mix"}}); err != nil {
		t.Fatal(err)
	}
	if putBody(t, f)["recipeInstructions"] == nil {
		t.Fatal("update did not PUT the recipe")
	}
}

func createRecipe(c *Client, ctx context.Context, r recipeimport.MealieRecipe) (string, error) {
	slug, err := c.CreateEmpty(ctx, r.Name)
	if err != nil {
		return "", err
	}
	return slug, c.UpdateRecipe(ctx, slug, r)
}

// dupServer mimics Mealie's name collisions: a taken name creates "<slug>-1"
// named "<name> (1)", and a PUT whose name slugifies to another recipe's slug
// is rejected.
func dupServer(t *testing.T, f *fake, taken string) *httptest.Server {
	takenSlug := strings.ToLower(strings.ReplaceAll(taken, " ", "-"))
	f.h = func(w http.ResponseWriter, r *http.Request, b []byte) {
		switch {
		case strings.HasPrefix(r.URL.Path, "/api/organizers/"):
			organizerHandler(nil)(w, r, b)
		case f.catalog != nil && f.catalog(w, r, b):
		case r.Method == "POST" && r.URL.Path == "/api/recipes":
			var in map[string]string
			json.Unmarshal(b, &in)
			if strings.EqualFold(in["name"], taken) {
				js(w, 201, takenSlug+"-1")
				return
			}
			js(w, 201, "fresh")
		case r.Method == "GET" && strings.HasPrefix(r.URL.Path, "/api/recipes/"):
			name := "fresh"
			if strings.HasSuffix(r.URL.Path, "-1") {
				name = taken + " (1)"
			}
			js(w, 200, map[string]any{"id": "id-1", "slug": strings.TrimPrefix(r.URL.Path, "/api/recipes/"), "name": name, "groupId": "g"})
		case r.Method == "PUT" && strings.HasPrefix(r.URL.Path, "/api/recipes/"):
			var in map[string]any
			json.Unmarshal(b, &in)
			if n, _ := in["name"].(string); strings.EqualFold(n, taken) {
				js(w, 400, map[string]any{"detail": map[string]string{"message": "Recipe already exists"}})
				return
			}
			js(w, 200, in)
		default:
			w.WriteHeader(404)
		}
	}
	return f.server(t)
}

func TestUpdateRecipeKeepsServerName(t *testing.T) {
	f := &fake{}
	s := dupServer(t, f, "Lamb Burgers")
	c := New(s.URL, "tok", s.Client())
	slug, err := createRecipe(c, context.Background(), recipeimport.MealieRecipe{Name: "Lamb Burgers", Steps: []string{"Grill"}})
	if err != nil {
		t.Fatalf("duplicate name must not fail: %v", err)
	}
	if slug != "lamb-burgers-1" {
		t.Fatalf("slug %q", slug)
	}
	m := putBody(t, f)
	if m["name"] != "Lamb Burgers (1)" || m["slug"] != "lamb-burgers-1" || m["id"] != "id-1" || m["groupId"] != "g" {
		t.Fatalf("server-owned fields overwritten: %v", m)
	}
}

func TestListRecipesPages(t *testing.T) {
	f := &fake{h: func(w http.ResponseWriter, r *http.Request, _ []byte) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Query().Get("page") {
		case "1":
			w.Write([]byte(`{"page":1,"per_page":200,"total":3,"total_pages":2,"items":[{"id":"a","slug":"tacos","name":"Tacos"},{"id":"b","slug":"soup","name":"Soup"}]}`))
		case "2":
			w.Write([]byte(`{"page":2,"per_page":200,"total":3,"total_pages":2,"items":[{"id":"c","slug":"pie","name":"Pie"}]}`))
		default:
			w.WriteHeader(400)
		}
	}}
	c := New(f.server(t).URL, "tok", nil)
	got, err := c.ListRecipes(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	want := []RecipeSummary{{"a", "tacos", "Tacos"}, {"b", "soup", "Soup"}, {"c", "pie", "Pie"}}
	if len(got) != 3 || got[0] != want[0] || got[1] != want[1] || got[2] != want[2] {
		t.Fatalf("got %v want %v", got, want)
	}
	if len(f.reqs) != 2 || f.reqs[0].Auth != "Bearer tok" || !strings.Contains(f.reqs[0].Query, "perPage=200") {
		t.Fatalf("reqs %+v", f.reqs)
	}
}

func TestListRecipesMissingTotalPages(t *testing.T) {
	f := &fake{h: func(w http.ResponseWriter, r *http.Request, _ []byte) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Query().Get("page") {
		case "1":
			items := make([]string, listPageSize)
			for i := range items {
				items[i] = fmt.Sprintf(`{"id":"i%d","slug":"s%d","name":"N%d"}`, i, i, i)
			}
			w.Write([]byte(`{"items":[` + strings.Join(items, ",") + `]}`))
		case "2":
			w.Write([]byte(`{"items":[{"id":"z","slug":"zz","name":"Zz"}]}`))
		default:
			w.WriteHeader(400)
		}
	}}
	c := New(f.server(t).URL, "tok", nil)
	got, err := c.ListRecipes(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != listPageSize+1 || got[listPageSize].ID != "z" {
		t.Fatalf("got %d recipes", len(got))
	}
	if len(f.reqs) != 2 || !strings.Contains(f.reqs[0].Query, "orderBy=name&orderDirection=asc") {
		t.Fatalf("reqs %+v", f.reqs)
	}
}

func TestListRecipesPageCap(t *testing.T) {
	var page strings.Builder
	page.WriteString(`{"items":[`)
	for i := 0; i < listPageSize; i++ {
		if i > 0 {
			page.WriteString(",")
		}
		fmt.Fprintf(&page, `{"id":"i%d","slug":"s%d","name":"N%d"}`, i, i, i)
	}
	page.WriteString(`]}`)
	f := &fake{h: func(w http.ResponseWriter, r *http.Request, _ []byte) {
		w.Header().Set("Content-Type", "application/json")
		w.Write([]byte(page.String()))
	}}
	c := New(f.server(t).URL, "tok", nil)
	if got, err := c.ListRecipes(context.Background()); err == nil || got != nil {
		t.Fatalf("want error and no partial list, got %d recipes, err %v", len(got), err)
	}
	if len(f.reqs) != maxListPages {
		t.Fatalf("requests = %d", len(f.reqs))
	}
}

func TestRecipeIngredientsParsesRecipe(t *testing.T) {
	f := &fake{h: func(w http.ResponseWriter, r *http.Request, _ []byte) {
		if r.URL.Path != "/api/recipes/tacos" {
			w.WriteHeader(404)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		w.Write([]byte(`{"recipeIngredient":[
			{"note":"diced","display":"1 red pepper diced","quantity":1,"food":{"name":"red pepper","label":{"name":"Produce"}}},
			{"note":"Salt","display":"Salt","food":null},
			{"quantity":2,"unit":{"name":"Can","pluralName":"Cans","abbreviation":""},"food":{"name":"tomatoes"}},
			{"quantity":1.5,"unit":{"name":"cup","abbreviation":"c"},"food":{"name":"flour"}},
			{"title":"Sauce","note":"","display":""}]}`))
	}}
	c := New(f.server(t).URL, "tok", nil)
	got, err := c.RecipeIngredients(context.Background(), "tacos")
	if err != nil {
		t.Fatal(err)
	}
	want := []Line{{Text: "Red Pepper", Label: "Produce", Quantity: 1, Detail: "1 red pepper diced"}, {Text: "Salt"}, {Text: "Tomatoes", Quantity: 2}, {Text: "Flour"}}
	if !reflect.DeepEqual(got.Lines, want) || len(got.Subrecipes) != 0 {
		t.Fatalf("got %+v", got)
	}
}

func TestRecipeIngredientsFollowsReferencedRecipe(t *testing.T) {
	var paths []string
	f := &fake{h: func(w http.ResponseWriter, r *http.Request, _ []byte) {
		paths = append(paths, r.URL.Path)
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/api/recipes/salad":
			w.Write([]byte(`{"id":"s1","slug":"salad","name":"Salad","recipeIngredient":[
				{"note":"Lettuce","food":null,"referencedRecipe":null},
				{"note":"use the dressing","quantity":1,"referencedRecipe":{"id":"d1","slug":"dressing","name":"Dressing"}},
				{"note":"croutons","referencedRecipe":{"id":"gone1","slug":"croutons","name":"Croutons"}}]}`))
		case "/api/recipes/d1":
			w.Write([]byte(`{"id":"d1","slug":"dressing","name":"Dressing","recipeIngredient":[
				{"note":"","display":"Olive oil","food":{"name":"olive oil","label":{"name":"Pantry"}}}]}`))
		default:
			w.WriteHeader(404)
		}
	}}
	c := New(f.server(t).URL, "tok", nil)
	got, err := c.RecipeIngredients(context.Background(), "salad")
	if err != nil {
		t.Fatal(err)
	}
	want := Ingredients{
		Lines: []Line{{Text: "Lettuce"}},
		Subrecipes: []Subrecipe{
			{ID: "d1", Name: "Dressing", Hint: "use the dressing", Path: []string{}, Lines: []Line{{Text: "Olive Oil", Label: "Pantry"}}},
			{ID: "gone1", Name: "Croutons", Hint: "croutons", Path: []string{}, Lines: []Line{}, Err: SubNotFound},
		},
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("got %+v", got)
	}
	sort.Strings(paths)
	if !reflect.DeepEqual(paths, []string{"/api/recipes/d1", "/api/recipes/gone1", "/api/recipes/salad"}) {
		t.Errorf("paths = %v", paths)
	}
}

func TestRecipeIngredientsTopLevel404IsError(t *testing.T) {
	f := &fake{h: func(w http.ResponseWriter, _ *http.Request, _ []byte) { w.WriteHeader(404) }}
	c := New(f.server(t).URL, "tok", nil)
	if _, err := c.RecipeIngredients(context.Background(), "nope"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("err = %v", err)
	}
}

func catalogHandler(foods, units, labels []map[string]any) func(http.ResponseWriter, *http.Request, []byte) bool {
	lists := map[string]*[]map[string]any{"/api/foods": &foods, "/api/units": &units, "/api/groups/labels": &labels}
	return func(w http.ResponseWriter, r *http.Request, b []byte) bool {
		l, ok := lists[r.URL.Path]
		if !ok {
			return false
		}
		if r.Method == "GET" {
			js(w, 200, map[string]any{"items": *l})
			return true
		}
		var in map[string]any
		json.Unmarshal(b, &in)
		in["id"] = "new-" + in["name"].(string)
		*l = append(*l, in)
		js(w, 201, in)
		return true
	}
}

func TestUpdateRecipeResolvesFoodsAndUnits(t *testing.T) {
	f := &fake{catalog: catalogHandler(
		[]map[string]any{{"id": "f1", "name": "Green Onion", "pluralName": "Green Onions"}},
		[]map[string]any{{"id": "u1", "name": "Cup", "abbreviation": "c"}},
		[]map[string]any{{"id": "l1", "name": "Produce"}},
	)}
	s := recipeServer(t, f)
	_, err := createRecipe(New(s.URL, "tok", s.Client()), context.Background(), recipeimport.MealieRecipe{Name: "x",
		Ingredients: []recipeimport.MealieIngredient{
			{Title: "Salad", Quantity: 2, Unit: "cups", Food: "green onions", Note: "sliced", OriginalText: "2 cups scallions, sliced"},
			{Quantity: 1, Food: "Fennel", Label: "Produce"},
			{Quantity: 1, Food: "fennel"},
			{Quantity: 2, Unit: "Sprig", Food: "Thyme"},
			{Note: "Serve with rice"},
		}})
	if err != nil {
		t.Fatal(err)
	}
	ings := putBody(t, f)["recipeIngredient"].([]any)
	get := func(i int, k string) any { return ings[i].(map[string]any)[k] }
	id := func(i int, k string) any { v, _ := get(i, k).(map[string]any); return v["id"] }
	if id(0, "food") != "f1" || id(0, "unit") != "u1" || get(0, "title") != "Salad" || get(0, "quantity") != 2.0 ||
		get(0, "note") != "sliced" || get(0, "originalText") != "2 cups scallions, sliced" {
		t.Fatalf("line 0 %v", ings[0])
	}
	if id(1, "food") != "new-Fennel" || id(2, "food") != "new-Fennel" || id(3, "unit") != "new-Sprig" {
		t.Fatalf("created %v", ings)
	}
	if get(4, "food") != nil || get(4, "display") != "Serve with rice" {
		t.Fatalf("note line %v", ings[4])
	}
	var posts []string
	for _, r := range f.reqs {
		if r.Method == "POST" && r.Path != "/api/recipes" {
			posts = append(posts, r.Path+" "+string(r.Body))
		}
	}
	if len(posts) != 3 || !strings.Contains(posts[0], `"labelId":"l1"`) {
		t.Fatalf("posts %v", posts)
	}
}

func TestCatalogListsNames(t *testing.T) {
	f := &fake{}
	h := catalogHandler([]map[string]any{{"name": "Salt"}, {"name": "Apple"}}, []map[string]any{{"name": "Cup"}}, []map[string]any{{"name": "Produce"}})
	f.h = func(w http.ResponseWriter, r *http.Request, b []byte) { h(w, r, b) }
	s := f.server(t)
	got, err := New(s.URL, "tok", s.Client()).Catalog(context.Background())
	if err != nil || strings.Join(got.Foods, ",") != "Apple,Salt" || got.Units[0] != "Cup" || got.Labels[0] != "Produce" {
		t.Fatalf("got %+v err %v", got, err)
	}
}
