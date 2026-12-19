package recipeimport

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"os"
	"reflect"
	"testing"
)

type vocab struct {
	Categories []string `json:"categories"`
	Tags       []string `json:"tags"`
}

func TestBuildRequestOneImageBlockPerPageInOrder(t *testing.T) {
	imgs := [][]byte{[]byte("first-jpeg"), []byte("second-jpeg")}
	line, err := BuildRequest(imgs)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.HasSuffix(line, []byte("\n")) || bytes.Count(line, []byte("\n")) != 1 {
		t.Fatalf("want exactly one newline-terminated line")
	}
	var req struct {
		Type    string `json:"type"`
		Message struct {
			Role    string `json:"role"`
			Content []struct {
				Type   string `json:"type"`
				Text   string `json:"text"`
				Source struct {
					Type      string `json:"type"`
					MediaType string `json:"media_type"`
					Data      string `json:"data"`
				} `json:"source"`
			} `json:"content"`
		} `json:"message"`
	}
	if err := json.Unmarshal(line, &req); err != nil {
		t.Fatal(err)
	}
	if req.Type != "user" || req.Message.Role != "user" {
		t.Fatalf("bad envelope: %+v", req)
	}
	c := req.Message.Content
	if len(c) != 3 {
		t.Fatalf("content len = %d, want 3", len(c))
	}
	for i, img := range imgs {
		if c[i].Type != "image" || c[i].Source.Type != "base64" || c[i].Source.MediaType != "image/jpeg" {
			t.Fatalf("block %d: %+v", i, c[i])
		}
		got, err := base64.StdEncoding.DecodeString(c[i].Source.Data)
		if err != nil || !bytes.Equal(got, img) {
			t.Fatalf("block %d data mismatch", i)
		}
	}
	if c[2].Type != "text" || c[2].Text != prompt {
		t.Fatalf("last block is not the prompt text")
	}
}

func TestBuildRequestRejectsZeroImages(t *testing.T) {
	if _, err := BuildRequest(nil); err == nil {
		t.Fatal("want error for zero images")
	}
}

func TestSchemaRequiresContainsRecipeAndRecipes(t *testing.T) {
	var s struct {
		Required []string `json:"required"`
	}
	if err := json.Unmarshal(Schema(), &s); err != nil {
		t.Fatal(err)
	}
	have := map[string]bool{}
	for _, r := range s.Required {
		have[r] = true
	}
	if !have["contains_recipe"] || !have["recipes"] {
		t.Fatalf("required = %v", s.Required)
	}
}

func TestSchemaEnumsComeFromVocabulary(t *testing.T) {
	var v vocab
	if err := json.Unmarshal(vocabularyJSON, &v); err != nil {
		t.Fatal(err)
	}
	var s struct {
		Properties struct {
			Recipes struct {
				Items struct {
					Properties struct {
						Categories struct {
							MinItems int `json:"minItems"`
							Items    struct {
								Enum []string `json:"enum"`
							} `json:"items"`
						} `json:"categories"`
						Tags struct {
							Items struct {
								Enum []string `json:"enum"`
							} `json:"items"`
						} `json:"tags"`
					} `json:"properties"`
				} `json:"items"`
			} `json:"recipes"`
		} `json:"properties"`
	}
	if err := json.Unmarshal(Schema(), &s); err != nil {
		t.Fatal(err)
	}
	p := s.Properties.Recipes.Items.Properties
	if !reflect.DeepEqual(p.Categories.Items.Enum, v.Categories) {
		t.Fatalf("categories enum = %v", p.Categories.Items.Enum)
	}
	if !reflect.DeepEqual(p.Tags.Items.Enum, v.Tags) {
		t.Fatalf("tags enum = %v", p.Tags.Items.Enum)
	}
	if p.Categories.MinItems != 1 {
		t.Fatalf("categories minItems = %d", p.Categories.MinItems)
	}
	for _, sys := range []string{"photo-import", "incomplete", "possible-duplicate"} {
		for _, e := range append(append([]string{}, p.Categories.Items.Enum...), p.Tags.Items.Enum...) {
			if e == sys {
				t.Fatalf("system tag %q in enum", sys)
			}
		}
	}
}

func TestResultUnmarshalsSample(t *testing.T) {
	raw, err := os.ReadFile("testdata/result-sample.json")
	if err != nil {
		t.Fatal(err)
	}
	var r ExtractResult
	if err := json.Unmarshal(raw, &r); err != nil {
		t.Fatal(err)
	}
	if !r.ContainsRecipe || len(r.Recipes) != 1 {
		t.Fatalf("result = %+v", r)
	}
	rec := r.Recipes[0]
	if rec.Ingredients[0].Kind != "header" || rec.Ingredients[1].Kind != "item" {
		t.Fatalf("ingredients = %+v", rec.Ingredients)
	}
	if rec.DishPhoto == nil || rec.DishPhoto.Page != 1 || rec.DishPhoto.Box[2] != 0.9 {
		t.Fatalf("dish_photo = %+v", rec.DishPhoto)
	}
	if rec.Page == nil || *rec.Page != "59" {
		t.Fatalf("page = %v", rec.Page)
	}
}

// The claude CLI refuses --json-schema when the schema carries a "$schema" key.
func TestSchemaHasNoDollarSchema(t *testing.T) {
	var s map[string]any
	if err := json.Unmarshal(Schema(), &s); err != nil {
		t.Fatal(err)
	}
	if _, ok := s["$schema"]; ok {
		t.Fatal("Schema() must not contain $schema")
	}
}
