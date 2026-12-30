import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getDays, type ItemizeResult, type MealieRecipe } from '../api/client';
import { useOnlineStatus } from '../hooks/useOnlineStatus';
import type { DayData } from '../types';
import { decodeHtmlEntities } from '../utils/html';
import { splitHtmlLines } from '../utils/htmlLines';
import { lineRecipes, recipeMissing } from '../utils/mealieLink';
import { matchRecipes } from './RecipeSuggestions';
import { ItemizeReview, formatMealDate, type ItemizeSelection, type RecipeApp } from './ItemizeReview';

const INITIAL_DAYS = 8;
const MORE_DAYS = 7;

interface ItemizeFromMealsProps {
  recipes: MealieRecipe[];
  sync: (force?: boolean) => Promise<boolean>;
  publicUrl?: string;
  app?: RecipeApp;
  onClose: () => void;
  onAdded: (result: ItemizeResult, added: number) => void;
}

function dateOffset(start: Date, offset: number): string {
  const d = new Date(start);
  d.setDate(d.getDate() + offset);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

// Lines with several recipes key each recipe; a line with one keeps the line's key.
const mealKey = (date: string, lineIndex: number, recipeId?: string) =>
  `meal:${date}:${lineIndex}${recipeId ? `:${recipeId}` : ''}`;

function lineText(html: string): string {
  return decodeHtmlEntities(html.replace(/<[^>]*>/g, '')).trim();
}

export function ItemizeFromMeals({ recipes, sync, publicUrl, app, onClose, onAdded }: ItemizeFromMealsProps) {
  const isOnline = useOnlineStatus();
  const [days, setDays] = useState<DayData[]>([]);
  const [loadedDays, setLoadedDays] = useState(0);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [selected, setSelected] = useState<Map<string, ItemizeSelection>>(new Map());
  const [query, setQuery] = useState('');
  const [review, setReview] = useState<ItemizeSelection[] | null>(null);
  const loadingRef = useRef(false);
  // Fixed at open so paging past midnight doesn't skip a day.
  const startRef = useRef(new Date());

  const loadDays = useCallback(async (from: number, count: number) => {
    if (loadingRef.current) return;
    loadingRef.current = true;
    setLoading(true);
    setLoadError(false);
    try {
      const more = await getDays(dateOffset(startRef.current, from), dateOffset(startRef.current, from + count - 1));
      setDays(prev => [...prev, ...more.filter(d => !prev.some(p => p.date === d.date))]);
      setLoadedDays(from + count);
    } catch {
      setLoadError(true);
    } finally {
      loadingRef.current = false;
      setLoading(false);
    }
  }, []);

  useEffect(() => { void sync(); }, [sync]);

  useEffect(() => {
    if (isOnline && loadedDays === 0) void loadDays(0, INITIAL_DAYS);
  }, [isOnline, loadedDays, loadDays]);

  const recipeById = useMemo(() => new Map(recipes.map(r => [r.id, r])), [recipes]);
  const results = useMemo(() => matchRecipes(query, recipes), [query, recipes]);
  const searched = Array.from(selected.values()).filter(s => !s.meal);

  const toggle = (sel: ItemizeSelection) => {
    setSelected(prev => {
      const next = new Map(prev);
      if (next.has(sel.key)) next.delete(sel.key);
      else next.set(sel.key, sel);
      return next;
    });
  };

  // Keyed by recipe id, so adding the same recipe again keeps one selection.
  const addSearched = (r: MealieRecipe) => {
    setSelected(prev => new Map(prev).set(`search:${r.id}`, { key: `search:${r.id}`, recipeId: r.id, name: r.name }));
    setQuery('');
  };

  // Meal lines in calendar order, then searched recipes.
  const goNext = () => {
    const all = Array.from(selected.values());
    const meals = all.filter(s => s.meal).sort((a, b) =>
      a.meal!.date.localeCompare(b.meal!.date) || a.meal!.line_index - b.meal!.line_index);
    setReview([...meals, ...all.filter(s => !s.meal)]);
  };

  return (
    <div className="fixed inset-0 z-50 bg-white dark:bg-gray-900 flex flex-col" role="dialog" aria-label="Add from meals">
      {review ? (
        <ItemizeReview selections={review} recipes={recipes} publicUrl={publicUrl} app={app} onBack={() => setReview(null)} onDone={onAdded} />
      ) : (
        <>
          <div className="flex items-center gap-2 px-4 py-3 border-b border-gray-200 dark:border-gray-700">
            <button onClick={onClose} aria-label="Close" className="text-gray-400 hover:text-gray-600 dark:hover:text-gray-200">
              <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
              </svg>
            </button>
            <h2 className="flex-1 text-center text-base font-semibold text-gray-900 dark:text-gray-100">Add from meals</h2>
            <span className="w-5" />
          </div>

          <div className="flex-1 overflow-y-auto px-4 py-3 space-y-4">
            {!isOnline && (
              <p className="text-sm text-amber-700 dark:text-amber-400">Itemizing needs a connection.</p>
            )}

            <div>
              <input
                type="search"
                value={query}
                onChange={e => setQuery(e.target.value)}
                placeholder="Search recipes"
                className="w-full px-3 py-2 text-sm border border-gray-300 dark:border-gray-600 rounded-lg bg-gray-50 dark:bg-gray-700 text-gray-900 dark:text-gray-100 focus:outline-hidden focus:ring-2 focus:ring-blue-500"
              />
              {results.length > 0 && (
                <ul className="mt-1 glass rounded-lg divide-y divide-gray-100 dark:divide-gray-700">
                  {results.map(r => (
                    <li key={r.id}>
                      <button
                        onClick={() => addSearched(r)}
                        aria-label={`Add ${r.name}`}
                        className="w-full text-left px-3 py-2 text-sm text-gray-800 dark:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-800"
                      >
                        {r.name}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              {searched.length > 0 && (
                <div role="group" aria-labelledby="itemize-added-recipes" className="mt-3">
                  <h3 id="itemize-added-recipes" className="text-xs font-semibold uppercase tracking-wide text-gray-500 dark:text-gray-400 mb-1">
                    Added recipes
                  </h3>
                  <ul className="space-y-1">
                    {searched.map(s => (
                      <li key={s.key} className="flex items-center gap-2 text-sm text-gray-800 dark:text-gray-200">
                        <span className="flex-1 min-w-0">{s.name}</span>
                        <button
                          onClick={() => toggle(s)}
                          aria-label={`Remove ${s.name}`}
                          className="p-1 text-gray-400 hover:text-gray-600 dark:hover:text-gray-200"
                        >
                          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                          </svg>
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>

            {days.map(day => {
              const lines = splitHtmlLines(day.meal_note?.notes ?? '');
              const itemized = new Set((day.meal_note?.items ?? []).filter(i => i.itemized).map(i => i.line_index));
              return (
                <div key={day.date} data-testid="itemize-day" data-date={day.date}>
                  <h3 className="text-xs font-semibold uppercase tracking-wide text-gray-500 dark:text-gray-400 mb-1">
                    {formatMealDate(day.date)}
                  </h3>
                  {lines.length === 0 ? (
                    <p className="text-sm text-gray-400 dark:text-gray-500">No meals</p>
                  ) : (
                    <ul className="space-y-1">
                      {lines.map((line, i) => {
                        const text = lineText(line);
                        const linked = lineRecipes(line);
                        // Not itemized is shown only where a recipe can be picked.
                        const badge = (id: string | null) => itemized.has(i) ? (
                          <span className="shrink-0 text-xs px-1.5 py-0.5 rounded bg-green-100 text-green-700 dark:bg-green-900/40 dark:text-green-300">Itemized</span>
                        ) : id && (
                          <span className="shrink-0 text-xs px-1.5 py-0.5 rounded bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300">Not itemized</span>
                        );
                        const checkbox = (key: string, id: string | null, name: string, label: string) => (
                          <label className={`flex-1 min-w-0 flex items-center gap-2 text-sm ${id ? 'text-gray-800 dark:text-gray-200' : 'text-gray-400 dark:text-gray-500'}`}>
                            <input
                              type="checkbox"
                              disabled={!id}
                              checked={selected.has(key)}
                              onChange={() => id && toggle({ key, recipeId: id, name, meal: { date: day.date, line_index: i } })}
                              className="w-4 h-4"
                            />
                            <span className="flex-1 min-w-0">{label}</span>
                          </label>
                        );
                        if (linked.length > 1) {
                          return (
                            <li key={i} role="group" aria-label={text}>
                              <p className="text-sm text-gray-500 dark:text-gray-400">{text}</p>
                              <ul className="ml-6 space-y-1">
                                {linked.map(r => {
                                  const name = recipeById.get(r.id)?.name ?? r.name;
                                  const id = recipeMissing(r.id, recipes) ? null : r.id;
                                  return (
                                    <li key={r.id} className="flex items-center gap-2">
                                      {checkbox(mealKey(day.date, i, r.id), id, name, name)}
                                      {badge(id)}
                                    </li>
                                  );
                                })}
                              </ul>
                            </li>
                          );
                        }
                        const linkedId = linked[0]?.id ?? null;
                        const id = recipeMissing(linkedId, recipes) ? null : linkedId;
                        return (
                          <li key={i} className="flex items-center gap-2">
                            {checkbox(mealKey(day.date, i), id, (id && recipeById.get(id)?.name) || text, text)}
                            {badge(id)}
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </div>
              );
            })}

            {loading && (
              <div className="flex justify-center py-3">
                <div className="animate-spin rounded-full h-6 w-6 border-b-2 border-blue-500" />
              </div>
            )}
            {loadError && (
              <div className="flex items-center gap-2 text-sm text-red-600 dark:text-red-400">
                <span className="flex-1">Couldn't load meals.</span>
                <button
                  onClick={() => void loadDays(loadedDays, loadedDays === 0 ? INITIAL_DAYS : MORE_DAYS)}
                  disabled={!isOnline}
                  className="text-blue-500 hover:text-blue-700 dark:text-blue-400 disabled:text-gray-400"
                >
                  Retry
                </button>
              </div>
            )}
            {loadedDays > 0 && !loading && (
              <button
                onClick={() => void loadDays(loadedDays, MORE_DAYS)}
                disabled={!isOnline}
                className="w-full py-2 text-sm text-blue-500 hover:text-blue-700 dark:text-blue-400 disabled:text-gray-400"
              >
                Show more
              </button>
            )}
          </div>

          <div className="flex items-center gap-3 px-4 py-3 border-t border-gray-200 dark:border-gray-700">
            <span className="flex-1 text-sm text-gray-600 dark:text-gray-400">{selected.size} selected</span>
            <button
              onClick={goNext}
              disabled={!isOnline || selected.size === 0}
              className="px-6 py-2 text-sm font-medium text-white bg-blue-500 hover:bg-blue-600 disabled:bg-gray-300 dark:disabled:bg-gray-600 rounded-lg transition-colors"
            >
              Next
            </button>
          </div>
        </>
      )}
    </div>
  );
}
