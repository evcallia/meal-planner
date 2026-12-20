import { useLayoutEffect, useState } from 'react';
import { createPortal } from 'react-dom';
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
  anchor: HTMLElement;
}

const GAP = 4;
const MIN_HEIGHT = 120;

interface Placement { left: number; width: number; top: number; above: boolean; maxHeight: number }

// Under the anchor; above it when the visible space below is too short.
// Above is top + translate, not bottom: bottom would depend on window.innerHeight,
// which the iOS keyboard leaves out of step with the visual viewport.
function place(anchor: HTMLElement): Placement {
  const r = anchor.getBoundingClientRect();
  const vv = window.visualViewport;
  const viewTop = vv ? vv.offsetTop : 0;
  const viewBottom = vv ? vv.offsetTop + vv.height : window.innerHeight;
  const below = viewBottom - r.bottom - 2 * GAP;
  const aboveSpace = r.top - viewTop - 2 * GAP;
  if (below >= MIN_HEIGHT || below >= aboveSpace) {
    return { left: r.left, width: r.width, top: r.bottom + GAP, above: false, maxHeight: Math.max(below, 0) };
  }
  return { left: r.left, width: r.width, top: r.top - GAP, above: true, maxHeight: aboveSpace };
}

// Portaled and fixed: the day card's backdrop-filter is a stacking context,
// so in-card z-index can't lift the list above the floating buttons.
export function RecipeSuggestions({ recipes, active, onPick, anchor }: RecipeSuggestionsProps) {
  const [pos, setPos] = useState<Placement>(() => place(anchor));

  useLayoutEffect(() => {
    const update = () => setPos(place(anchor));
    update();
    const vv = window.visualViewport;
    window.addEventListener('scroll', update, true);
    window.addEventListener('resize', update);
    vv?.addEventListener('resize', update);
    vv?.addEventListener('scroll', update);
    return () => {
      window.removeEventListener('scroll', update, true);
      window.removeEventListener('resize', update);
      vv?.removeEventListener('resize', update);
      vv?.removeEventListener('scroll', update);
    };
  }, [anchor, recipes]);

  return createPortal(
    <ul
      role="listbox"
      aria-label="Mealie recipes"
      style={{ position: 'fixed', left: pos.left, width: pos.width, top: pos.top, transform: pos.above ? 'translateY(-100%)' : undefined, maxHeight: pos.maxHeight }}
      className="z-40 overflow-y-auto rounded-md border border-gray-200 dark:border-gray-600 bg-white dark:bg-gray-800 shadow-lg text-sm"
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
    </ul>,
    document.body
  );
}
