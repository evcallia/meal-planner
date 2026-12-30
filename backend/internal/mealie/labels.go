package mealie

import (
	"context"
	"net/url"
	"strings"
)

// foodWritable are the IngredientFoodCreate fields PUT /api/foods/{id} accepts.
var foodWritable = []string{
	"id", "name", "pluralName", "description", "extras", "labelId",
	"aliases", "substitutions", "householdsWithIngredientFood",
}

type labelSummary struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

// LabelResult is what SetFoodLabel did.
type LabelResult int

const (
	NoFood         LabelResult = iota // no food has the name; nothing written
	LabelUnchanged                    // the food already had the label
	LabelChanged
)

// SetFoodLabel gives the food named foodName (case-insensitive) the label
// named labelName, creating the label when missing.
func (c *Client) SetFoodLabel(ctx context.Context, foodName, labelName string) (LabelResult, error) {
	foodName, labelName = strings.TrimSpace(foodName), strings.TrimSpace(labelName)
	if foodName == "" || labelName == "" {
		return NoFood, nil
	}
	food, err := c.findFood(ctx, foodName)
	if err != nil || food == nil {
		return NoFood, err
	}
	labelID, err := c.ensureLabel(ctx, labelName)
	if err != nil {
		return NoFood, err
	}
	if cur, _ := food["labelId"].(string); strings.EqualFold(cur, labelID) {
		return LabelUnchanged, nil
	}
	body := make(map[string]any, len(foodWritable))
	for _, k := range foodWritable {
		if v, ok := food[k]; ok {
			body[k] = v
		}
	}
	body["labelId"] = labelID
	id, _ := food["id"].(string)
	if err := c.doJSON(ctx, "PUT", "/api/foods/"+url.PathEscape(id), "", body, nil); err != nil {
		return NoFood, err
	}
	return LabelChanged, nil
}

// findFood returns the food whose name matches exactly, ignoring case, or nil.
func (c *Client) findFood(ctx context.Context, name string) (map[string]any, error) {
	q := url.Values{"search": {name}, "perPage": {"50"}}
	var page struct {
		Items []map[string]any `json:"items"`
	}
	if err := c.doJSON(ctx, "GET", "/api/foods", q.Encode(), nil, &page); err != nil {
		return nil, err
	}
	for _, f := range page.Items {
		if n, _ := f["name"].(string); strings.EqualFold(strings.TrimSpace(n), name) {
			if id, _ := f["id"].(string); id != "" {
				return f, nil
			}
		}
	}
	return nil, nil
}

func (c *Client) ensureLabel(ctx context.Context, name string) (string, error) {
	var page struct {
		Items []labelSummary `json:"items"`
	}
	if err := c.doJSON(ctx, "GET", "/api/groups/labels", "perPage=-1", nil, &page); err != nil {
		return "", err
	}
	for _, l := range page.Items {
		if strings.EqualFold(strings.TrimSpace(l.Name), name) {
			return l.ID, nil
		}
	}
	var created labelSummary
	if err := c.doJSON(ctx, "POST", "/api/groups/labels", "", map[string]string{"name": name}, &created); err != nil {
		return "", err
	}
	return created.ID, nil
}
