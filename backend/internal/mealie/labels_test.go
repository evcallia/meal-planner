package mealie

import (
	"context"
	"encoding/json"
	"net/http"
	"testing"
)

func labelHandler(foods []map[string]any, labels []map[string]any) func(w http.ResponseWriter, r *http.Request, b []byte) {
	return func(w http.ResponseWriter, r *http.Request, b []byte) {
		switch {
		case r.Method == "GET" && r.URL.Path == "/api/foods":
			js(w, 200, map[string]any{"items": foods})
		case r.Method == "GET" && r.URL.Path == "/api/groups/labels":
			js(w, 200, map[string]any{"items": labels})
		case r.Method == "POST" && r.URL.Path == "/api/groups/labels":
			js(w, 201, map[string]any{"id": "new-label", "name": "Canned Goods & Soups"})
		case r.Method == "PUT":
			js(w, 200, map[string]any{})
		default:
			w.WriteHeader(404)
		}
	}
}

func beans() map[string]any {
	return map[string]any{
		"id": "f1", "name": "Canned Beans", "pluralName": nil, "description": "", "extras": map[string]any{},
		"labelId": "wheat", "aliases": []any{}, "substitutions": []any{}, "householdsWithIngredientFood": []any{},
		"label": map[string]any{"id": "wheat", "name": "Grains, Pasta & Rice"}, "recipeCount": 3,
	}
}

func TestSetFoodLabelExistingLabel(t *testing.T) {
	f := &fake{h: labelHandler(
		[]map[string]any{{"id": "f0", "name": "Canned Beans Extra"}, beans()},
		[]map[string]any{{"id": "cg", "name": "canned goods & soups"}},
	)}
	c := New(f.server(t).URL, "tok", nil)
	res, err := c.SetFoodLabel(context.Background(), "canned beans", "Canned Goods & Soups")
	if err != nil || res != LabelChanged {
		t.Fatalf("res=%v err=%v", res, err)
	}
	last := f.reqs[len(f.reqs)-1]
	if last.Method != "PUT" || last.Path != "/api/foods/f1" {
		t.Fatalf("last request %s %s", last.Method, last.Path)
	}
	var body map[string]any
	json.Unmarshal(last.Body, &body)
	if body["labelId"] != "cg" || body["name"] != "Canned Beans" {
		t.Fatalf("body %v", body)
	}
	if _, ok := body["label"]; ok {
		t.Fatal("read-only label field sent")
	}
	if _, ok := body["recipeCount"]; ok {
		t.Fatal("read-only recipeCount sent")
	}
}

func TestSetFoodLabelCreatesLabel(t *testing.T) {
	f := &fake{h: labelHandler([]map[string]any{beans()}, nil)}
	c := New(f.server(t).URL, "tok", nil)
	if _, err := c.SetFoodLabel(context.Background(), "Canned Beans", "Canned Goods & Soups"); err != nil {
		t.Fatal(err)
	}
	var posted, put bool
	for _, r := range f.reqs {
		if r.Method == "POST" && r.Path == "/api/groups/labels" {
			var in map[string]any
			json.Unmarshal(r.Body, &in)
			posted = in["name"] == "Canned Goods & Soups"
		}
		if r.Method == "PUT" {
			var in map[string]any
			json.Unmarshal(r.Body, &in)
			put = in["labelId"] == "new-label"
		}
	}
	if !posted || !put {
		t.Fatalf("posted=%v put=%v reqs=%v", posted, put, f.reqs)
	}
}

func TestSetFoodLabelNoMatchOrUnchanged(t *testing.T) {
	f := &fake{h: labelHandler([]map[string]any{{"id": "f0", "name": "Canned Beans Extra"}}, nil)}
	c := New(f.server(t).URL, "tok", nil)
	res, err := c.SetFoodLabel(context.Background(), "Canned Beans", "Canned Goods & Soups")
	if err != nil || res != NoFood || len(f.reqs) != 1 {
		t.Fatalf("res=%v err=%v reqs=%d", res, err, len(f.reqs))
	}

	f = &fake{h: labelHandler([]map[string]any{beans()}, []map[string]any{{"id": "wheat", "name": "Grains, Pasta & Rice"}})}
	c = New(f.server(t).URL, "tok", nil)
	if res, err := c.SetFoodLabel(context.Background(), "Canned Beans", "Grains, Pasta & Rice"); err != nil || res != LabelUnchanged {
		t.Fatalf("res=%v err=%v", res, err)
	}
	for _, r := range f.reqs {
		if r.Method != "GET" {
			t.Fatalf("unexpected write %s %s", r.Method, r.Path)
		}
	}
}
