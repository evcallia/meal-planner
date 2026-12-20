import type { MealieRecipe } from '../api/client';

const WORD_SPLIT = /[^\p{L}\p{N}]+/u;

function words(s: string): string[] {
  return s.toLowerCase().split(WORD_SPLIT).filter(Boolean);
}

// Every query word must prefix some word of the name, case-insensitively.
export function matchRecipes(query: string, recipes: MealieRecipe[], limit = 6): MealieRecipe[] {
  if (query.trim().length < 2) return [];
  const q = words(query);
  if (q.length === 0) return [];
  const out: MealieRecipe[] = [];
  for (const r of recipes) {
    const name = words(r.name);
    if (q.every(w => name.some(n => n.startsWith(w)))) {
      out.push(r);
      if (out.length >= limit) break;
    }
  }
  return out;
}

interface RecipeSuggestionsProps {
  recipes: MealieRecipe[];
  active: number;
  onPick: (recipe: MealieRecipe) => void;
}

export function RecipeSuggestions({ recipes, active, onPick }: RecipeSuggestionsProps) {
  return (
    <ul
      role="listbox"
      aria-label="Mealie recipes"
      className="mt-2 rounded-md border border-gray-200 dark:border-gray-600 overflow-hidden text-sm"
    >
      {recipes.map((r, i) => (
        <li
          key={r.id}
          role="option"
          aria-selected={i === active}
          // Picks on press with default prevented so the editor keeps focus (and the card stays in edit mode).
          onMouseDown={(e) => { e.preventDefault(); onPick(r); }}
          className={`px-3 py-2 cursor-pointer text-gray-800 dark:text-gray-200 ${
            i === active ? 'bg-blue-100 dark:bg-blue-900/40' : 'hover:bg-gray-100 dark:hover:bg-gray-700'
          }`}
        >
          {r.name}
        </li>
      ))}
    </ul>
  );
}
