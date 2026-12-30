// Package recipeimport builds the Claude request for cookbook-photo import and
// defines the shape of its structured result.
package recipeimport

import (
	_ "embed"
	"encoding/base64"
	"encoding/json"
	"errors"
	"strings"
)

//go:embed prompt.txt
var prompt string

//go:embed schema.json
var schemaJSON []byte

//go:embed vocabulary.json
var vocabularyJSON []byte

type imageSource struct {
	Type      string `json:"type"`
	MediaType string `json:"media_type"`
	Data      string `json:"data"`
}

// contentBlock serves both image and text blocks; unused fields are omitted.
type contentBlock struct {
	Type   string       `json:"type"`
	Source *imageSource `json:"source,omitempty"`
	Text   string       `json:"text,omitempty"`
}

type message struct {
	Role    string         `json:"role"`
	Content []contentBlock `json:"content"`
}

type request struct {
	Type    string  `json:"type"`
	Message message `json:"message"`
}

// Catalog is Mealie's current foods, units and labels, sent with the prompt so
// Claude reuses existing names. Empty when Mealie was unreachable.
type Catalog struct {
	Foods, Units, Labels []string
}

func (c Catalog) text() string {
	var b strings.Builder
	if len(c.Foods) > 0 {
		b.WriteString("Food list: " + strings.Join(c.Foods, "; ") + "\n")
	}
	if len(c.Units) > 0 {
		b.WriteString("Unit list: " + strings.Join(c.Units, "; ") + "\n")
	}
	return b.String()
}

// BuildRequest returns one newline-terminated stream-json user message: an
// image block per JPEG in page order, the prompt, then the catalog if any.
func BuildRequest(images [][]byte, cat Catalog) ([]byte, error) {
	if len(images) == 0 {
		return nil, errors.New("recipeimport: at least one image is required")
	}
	blocks := make([]contentBlock, 0, len(images)+1)
	for _, img := range images {
		blocks = append(blocks, contentBlock{
			Type: "image",
			Source: &imageSource{
				Type:      "base64",
				MediaType: "image/jpeg",
				Data:      base64.StdEncoding.EncodeToString(img),
			},
		})
	}
	blocks = append(blocks, contentBlock{Type: "text", Text: prompt})
	if t := cat.text(); t != "" {
		blocks = append(blocks, contentBlock{Type: "text", Text: t})
	}
	line, err := json.Marshal(request{Type: "user", Message: message{Role: "user", Content: blocks}})
	if err != nil {
		return nil, err
	}
	return append(line, '\n'), nil
}

// Schema returns schema.json with the category and tag enums filled in from
// vocabulary.json, and the ingredient label limited to labels when given.
func Schema(labels []string) []byte {
	var vocab struct {
		Categories []string `json:"categories"`
		Tags       []string `json:"tags"`
	}
	var schema map[string]any
	if err := json.Unmarshal(vocabularyJSON, &vocab); err != nil {
		panic(err)
	}
	if err := json.Unmarshal(schemaJSON, &schema); err != nil {
		panic(err)
	}
	props := schema["properties"].(map[string]any)["recipes"].(map[string]any)["items"].(map[string]any)["properties"].(map[string]any)
	cats := props["categories"].(map[string]any)
	cats["minItems"] = 1
	cats["items"].(map[string]any)["enum"] = vocab.Categories
	props["tags"].(map[string]any)["items"].(map[string]any)["enum"] = vocab.Tags
	if len(labels) > 0 {
		ing := props["ingredients"].(map[string]any)["items"].(map[string]any)["properties"].(map[string]any)
		enum := make([]any, 0, len(labels)+1)
		for _, l := range labels {
			enum = append(enum, l)
		}
		ing["label"].(map[string]any)["enum"] = append(enum, nil)
	}
	out, err := json.Marshal(schema)
	if err != nil {
		panic(err)
	}
	return out
}
