package recipeimport

// ExtractResult is the structured output Claude returns, matching schema.json.
type ExtractResult struct {
	ContainsRecipe bool           `json:"contains_recipe"`
	Recipes        []RecipeResult `json:"recipes"`
}

// RecipeResult is one transcribed recipe. Nullable schema fields are pointers.
type RecipeResult struct {
	Name            string       `json:"name"`
	Page            *string      `json:"page"`
	Servings        *string      `json:"servings"`
	PrepTime        *string      `json:"prep_time"`
	CookTime        *string      `json:"cook_time"`
	TotalTime       *string      `json:"total_time"`
	Description     *string      `json:"description"`
	IngredientLines []Ingredient `json:"ingredient_lines"`
	Ingredients     []Ingredient `json:"ingredients"`
	Steps           []string     `json:"steps"`
	DishPhoto       *DishPhoto   `json:"dish_photo"`
	Categories      []string     `json:"categories"`
	Tags            []string     `json:"tags"`
	Incomplete      bool         `json:"incomplete"`
	Notes           *string      `json:"notes"`
}

// Ingredient Kind is "header" or "item". Text is the line as printed; the
// parsed fields are nil in results from before ingredients were parsed.
type Ingredient struct {
	Kind     string   `json:"kind"`
	Text     string   `json:"text"`
	Quantity *float64 `json:"quantity,omitempty"`
	Unit     *string  `json:"unit,omitempty"`
	Food     *string  `json:"food,omitempty"`
	Note     *string  `json:"note,omitempty"`
	Label    *string  `json:"label,omitempty"`
}

// DishPhoto Page is 1-based; Box is [x0, y0, x1, y1] as fractions of the page.
type DishPhoto struct {
	Page int        `json:"page"`
	Box  [4]float64 `json:"box"`
}
