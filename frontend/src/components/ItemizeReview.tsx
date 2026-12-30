import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, getMealieIngredients, itemizeGroceries, type ItemizeResult, type MealieRecipe, type MealieSubrecipe } from '../api/client';
import { appRecipeUrl, recipeUrl } from '../utils/mealieLink';
import { useOnlineStatus } from '../hooks/useOnlineStatus';
import { useScrollIntoViewOnEdit } from '../hooks/useScrollIntoViewOnEdit';

export interface ItemizeMealLine {
  date: string;
  line_index: number;
}

// One recipe picked for itemizing; a recipe found by search has no meal line.
export interface ItemizeSelection {
  key: string;
  recipeId: string;
  name: string;
  meal?: ItemizeMealLine;
}

interface ReviewLine {
  text: string;
  ticked: boolean;
  // Mealie's food label for the original line; kept when the text is edited.
  label: string;
  // How many to add, 1 to MAX_QUANTITY; Mealie's count when it gave one.
  qty: number;
  // Mealie's text with measurements, shown under the line.
  detail?: string;
  // A section header from the recipe, shown above the line.
  header?: string;
  // Mealie's plural name, shown instead of text for a count above one until the text is edited.
  plural?: string;
}

// The recipe's own lines (sub false) or a referenced recipe's; lines are attributed to recipeId.
// path names the sub-recipes it is nested under; ancestors are their ids plus the selection's.
interface LineGroup {
  gid: number;
  recipeId: string;
  name: string;
  sub: boolean;
  hint?: string;
  path: string[];
  ancestors: string[];
  error?: string;
  loading?: boolean;
  lines: ReviewLine[];
}

type SectionState =
  | { status: 'loading' }
  | { status: 'error' }
  | { status: 'gone' }
  | { status: 'loaded'; groups: LineGroup[] };

export interface RecipeApp {
  name: string;
  link: string;
}

interface ItemizeReviewProps {
  selections: ItemizeSelection[];
  // Synced recipes, for the Mealie and app links beside each recipe's name.
  recipes?: MealieRecipe[];
  publicUrl?: string;
  app?: RecipeApp;
  onBack: () => void;
  // added: the number of lines sent.
  onDone: (result: ItemizeResult, added: number) => void;
}

export function formatMealDate(date: string): string {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
}

// Match the server's itemize limits.
const MAX_QUANTITY = 999;
const MAX_ITEMS = 500;

type LineSource = Pick<MealieSubrecipe, 'lines' | 'labels' | 'quantities' | 'details' | 'headers' | 'plurals'>;

const toLines = ({ lines, labels, quantities, details, headers, plurals }: LineSource): ReviewLine[] =>
  lines.map((text, i) => {
    const q = quantities?.[i] ?? 0;
    const detail = details?.[i]?.trim();
    const header = headers?.[i]?.trim();
    const plural = plurals?.[i]?.trim();
    return {
      text, ticked: true, label: labels?.[i]?.trim() ?? '', qty: Math.min(Math.max(q, 1), MAX_QUANTITY),
      ...(detail ? { detail } : {}), ...(header ? { header } : {}), ...(plural ? { plural } : {}),
    };
  });

let nextGid = 0;

// subGroups maps the server's depth-first sub-recipes under a group with the given path and
// ancestors, dropping any that repeat an ancestor along with what is nested under them.
function subGroups(subs: MealieSubrecipe[], path: string[], ancestors: string[]): LineGroup[] {
  const out: LineGroup[] = [];
  const stack: string[] = [];
  let skipBelow = -1;
  for (const r of subs) {
    const depth = r.path?.length ?? 0;
    if (skipBelow >= 0 && depth > skipBelow) continue;
    skipBelow = -1;
    stack.length = depth;
    if (ancestors.includes(r.id) || stack.includes(r.id)) {
      skipBelow = depth;
      continue;
    }
    out.push({
      gid: nextGid++, recipeId: r.id, name: r.name.trim() || 'Linked recipe', sub: true,
      ...(r.hint ? { hint: r.hint } : {}),
      path: [...path, ...(r.path ?? [])], ancestors: [...ancestors, ...stack],
      ...(r.error ? { error: r.error } : {}),
      lines: r.error ? [] : toLines(r),
    });
    stack.push(r.id);
  }
  return out;
}

const LINK_CHIP = 'shrink-0 px-2.5 py-1 rounded-full text-xs font-medium bg-gray-100 text-gray-800 hover:bg-gray-200 dark:bg-gray-700 dark:text-gray-100 dark:hover:bg-gray-600';

function RecipeLinks({ recipe, name, publicUrl, app }: { recipe?: MealieRecipe; name: string; publicUrl: string; app?: RecipeApp }) {
  if (!recipe) return null;
  const mealieHref = recipeUrl(recipe, publicUrl);
  const appHref = app ? appRecipeUrl(app.link, recipe.slug, mealieHref) : '';
  return (
    <>
      {mealieHref && (
        <a href={mealieHref} target="_blank" rel="noopener" aria-label={`Open ${name} in Mealie`} className={LINK_CHIP}>Mealie</a>
      )}
      {app && appHref && (
        // No target: a new tab for an app scheme is left blank in a standalone PWA.
        <a href={appHref} aria-label={`Open ${name} in ${app.name}`} className={LINK_CHIP}>{app.name}</a>
      )}
    </>
  );
}

// An emptied line counts as unticked.
const isSent = (l: ReviewLine) => l.ticked && l.text.trim() !== '';

export function ItemizeReview({ selections, recipes, publicUrl = '', app, onBack, onDone }: ItemizeReviewProps) {
  const isOnline = useOnlineStatus();
  const [states, setStates] = useState<Record<string, SectionState>>({});
  const [adding, setAdding] = useState(false);
  const [addError, setAddError] = useState(false);
  // The line being edited, and what it held before, so Escape can put it back.
  const [editing, setEditing] = useState<{ key: string; gid: number; index: number; before: ReviewLine } | null>(null);
  const editRef = useRef<HTMLDivElement>(null);
  useScrollIntoViewOnEdit(editRef, editing !== null);

  const load = useCallback((sel: ItemizeSelection) => {
    setStates(prev => ({ ...prev, [sel.key]: { status: 'loading' } }));
    getMealieIngredients(sel.recipeId)
      .then(res => {
        const groups: LineGroup[] = [
          { gid: nextGid++, recipeId: sel.recipeId, name: sel.name, sub: false, path: [], ancestors: [], lines: toLines(res) },
          ...subGroups(res.subrecipes ?? [], [], [sel.recipeId]),
        ];
        setStates(prev => ({ ...prev, [sel.key]: { status: 'loaded', groups } }));
      })
      .catch((err: unknown) => {
        const status = err instanceof ApiError && err.status === 404 ? 'gone' : 'error';
        setStates(prev => ({ ...prev, [sel.key]: { status } }));
      });
  }, []);

  useEffect(() => {
    selections.forEach(load);
  }, [selections, load]);

  // Replaces one group, found by gid since a retry may finish after others reshaped the list.
  const patchGroup = (key: string, gid: number, next: (g: LineGroup) => LineGroup[]) => {
    setStates(prev => {
      const s = prev[key];
      if (s?.status !== 'loaded') return prev;
      const i = s.groups.findIndex(g => g.gid === gid);
      if (i < 0) return prev;
      return { ...prev, [key]: { ...s, groups: [...s.groups.slice(0, i), ...next(s.groups[i]), ...s.groups.slice(i + 1)] } };
    });
  };

  const updateLine = (key: string, gid: number, index: number, patch: Partial<ReviewLine>) =>
    patchGroup(key, gid, g => [{ ...g, lines: g.lines.map((l, i) => (i === index ? { ...l, ...patch } : l)) }]);

  // Refetches one failed sub-recipe, keeping the rest of the section's edits.
  const retrySub = (key: string, g: LineGroup) => {
    patchGroup(key, g.gid, cur => [{ ...cur, error: undefined, loading: true }]);
    getMealieIngredients(g.recipeId, { ref: true })
      .then(res => patchGroup(key, g.gid, cur => [
        { ...cur, loading: false, lines: toLines(res) },
        ...subGroups(res.subrecipes ?? [], [...cur.path, cur.name], [...cur.ancestors, cur.recipeId]),
      ]))
      .catch((err: unknown) => {
        const error = err instanceof ApiError && err.status === 404 ? 'not_found' : 'failed';
        patchGroup(key, g.gid, cur => [{ ...cur, loading: false, error }]);
      });
  };


  // Only sections that loaded contribute lines and meal lines.
  const loaded = selections.flatMap(sel => {
    const s = states[sel.key];
    return s?.status === 'loaded' ? [{ sel, groups: s.groups }] : [];
  });
  // Each line is attributed to the recipe it was reviewed under, edited or not.
  const items = loaded.flatMap(({ groups }) => groups.flatMap(g => g.lines.filter(isSent).map(l => {
    const quantity = l.qty;
    return {
      name: l.text.trim(), recipe_id: g.recipeId, recipe_name: g.name,
      ...(l.label ? { category: l.label } : {}),
      ...(quantity > 1 ? { quantity } : {}),
    };
  })));
  // One entry per meal line, though several of its recipes may be selected.
  const meals = loaded.flatMap(({ sel }) => (sel.meal ? [sel.meal] : []))
    .filter((m, i, all) => all.findIndex(o => o.date === m.date && o.line_index === m.line_index) === i);
  const count = items.length;
  const tooMany = count > MAX_ITEMS || meals.length > MAX_ITEMS;

  const add = async () => {
    setAdding(true);
    setAddError(false);
    try {
      onDone(await itemizeGroceries({ items, meals }), count);
    } catch {
      setAddError(true);
      setAdding(false);
    }
  };

  return (
    <div className="flex flex-col h-full">
      <div className="flex items-center gap-2 px-4 py-3 border-b border-gray-200 dark:border-gray-700">
        <button onClick={onBack} className="text-sm text-blue-500 hover:text-blue-700 dark:text-blue-400">Back</button>
        <h2 className="flex-1 text-center text-base font-semibold text-gray-900 dark:text-gray-100">Review</h2>
        <span className="w-10" />
      </div>
      <div className="flex-1 overflow-y-auto px-4 py-3 space-y-4">
        {!isOnline && (
          <p className="text-sm text-amber-700 dark:text-amber-400">Itemizing needs a connection.</p>
        )}
        {selections.map(sel => {
          const s = states[sel.key] ?? { status: 'loading' };
          const label = sel.meal ? `${sel.name}, ${formatMealDate(sel.meal.date)}` : sel.name;
          return (
            <section key={sel.key} aria-label={label} className="glass rounded-lg p-3">
              <div className="flex items-start gap-2 mb-2">
                <h3 className="flex-1 min-w-0 text-sm font-semibold text-gray-800 dark:text-gray-200">
                  {sel.name}
                  {sel.meal && <span className="ml-2 font-normal text-gray-500 dark:text-gray-400">{formatMealDate(sel.meal.date)}</span>}
                </h3>
                <RecipeLinks recipe={recipes?.find(x => x.id === sel.recipeId)} name={sel.name} publicUrl={publicUrl} app={app} />
              </div>
              {s.status === 'loading' && (
                <div className="flex justify-center py-3" aria-label="Loading ingredients">
                  <div className="animate-spin rounded-full h-5 w-5 border-b-2 border-blue-500" />
                </div>
              )}
              {s.status === 'error' && (
                <div className="flex items-center gap-2 py-2 text-sm text-red-600 dark:text-red-400">
                  <span className="flex-1">Couldn't load the ingredients.</span>
                  <button onClick={() => load(sel)} className="text-blue-500 hover:text-blue-700 dark:text-blue-400">Retry</button>
                </div>
              )}
              {s.status === 'gone' && (
                <p className="py-2 text-sm text-gray-500 dark:text-gray-400">No longer in Mealie</p>
              )}
              {s.status === 'loaded' && s.groups.length === 1 && s.groups[0].lines.length === 0 && (
                <p className="py-2 text-sm text-gray-500 dark:text-gray-400">No ingredients.</p>
              )}
              {s.status === 'loaded' && s.groups.map((g, gi) => {
                const title = [...g.path, g.name].join(' › ');
                const hasNested = (s.groups[gi + 1]?.path.length ?? 0) > g.path.length;
                return (
                <div
                  key={g.gid}
                  role={g.sub ? 'group' : undefined}
                  aria-label={g.sub ? title : undefined}
                  style={g.sub ? { marginLeft: `${g.path.length * 0.75}rem` } : undefined}
                >
                  {g.sub && (
                    <div className="mt-3 mb-1 flex items-start gap-2">
                      <h4 className="flex-1 min-w-0 text-xs font-semibold uppercase tracking-wide text-gray-500 dark:text-gray-400">{title}</h4>
                      <RecipeLinks recipe={recipes?.find(x => x.id === g.recipeId)} name={g.name} publicUrl={publicUrl} app={app} />
                    </div>
                  )}
                  {g.sub && g.hint && (
                    <p className="text-xs italic text-gray-500 dark:text-gray-400">{g.hint}</p>
                  )}
                  {g.loading && (
                    <p className="py-1 text-sm text-gray-500 dark:text-gray-400" aria-label="Loading ingredients">Loading…</p>
                  )}
                  {g.error === 'failed' && (
                    <div className="flex items-center gap-2 py-1 text-sm text-red-600 dark:text-red-400">
                      <span className="flex-1">Couldn't load this recipe.</span>
                      <button
                        onClick={() => (g.recipeId ? retrySub(sel.key, g) : load(sel))}
                        className="text-blue-500 hover:text-blue-700 dark:text-blue-400"
                      >
                        Retry
                      </button>
                    </div>
                  )}
                  {g.error === 'not_found' && (
                    <p className="py-1 text-sm text-gray-500 dark:text-gray-400">No longer in Mealie</p>
                  )}
                  {g.error === 'too_deep' && (
                    <p className="py-1 text-sm text-gray-500 dark:text-gray-400">Nested too deeply to list</p>
                  )}
                  {g.error === 'too_many' && (
                    <p className="py-1 text-sm text-gray-500 dark:text-gray-400">Some linked recipes not listed</p>
                  )}
                  {g.sub && !g.error && !g.loading && g.lines.length === 0 && !hasNested && (
                    <p className="py-1 text-sm text-gray-500 dark:text-gray-400">No ingredients.</p>
                  )}
                  {g.lines.length > 0 && (() => {
                    const anyTicked = g.lines.some(isSent);
                    return (
                      <div className="flex justify-end">
                        <button
                          onClick={() => patchGroup(sel.key, g.gid, cur => [{ ...cur, lines: cur.lines.map(l => ({ ...l, ticked: !anyTicked })) }])}
                          aria-label={`${anyTicked ? 'Unselect' : 'Select'} all in ${g.name}`}
                          className="text-xs text-blue-500 hover:text-blue-700 dark:text-blue-400"
                        >
                          {anyTicked ? 'Unselect all' : 'Select all'}
                        </button>
                      </div>
                    );
                  })()}
                  {g.lines.length > 0 && (
                    <ul className="mt-1 space-y-1">
                      {g.lines.map((line, i) => (
                        <li key={i}>
                          {line.header && (
                            <p className={`${i > 0 ? 'mt-3' : ''} mb-1 text-xs font-semibold text-gray-600 dark:text-gray-300 border-b border-gray-200 dark:border-gray-700`}>{line.header}</p>
                          )}
                          {editing?.key === sel.key && editing.gid === g.gid && editing.index === i ? (
                            <div
                              ref={editRef}
                              // Leaving the row (not moving between its controls) ends the edit.
                              onBlur={e => { if (!editRef.current?.contains(e.relatedTarget as Node)) setEditing(null); }}
                              className="flex items-center gap-2"
                            >
                              <div className="flex items-center gap-1 shrink-0">
                                <button
                                  type="button"
                                  aria-label="Decrease quantity"
                                  // Keeps focus in the name field, so the tap doesn't end the edit.
                                  onMouseDown={e => e.preventDefault()}
                                  onClick={() => updateLine(sel.key, g.gid, i, { qty: Math.max(1, line.qty - 1) })}
                                  className="w-7 h-7 flex items-center justify-center rounded-sm bg-gray-200 dark:bg-gray-600 text-gray-700 dark:text-gray-200 hover:bg-gray-300 dark:hover:bg-gray-500 text-sm font-bold"
                                >
                                  −
                                </button>
                                <span aria-label="Quantity" className="w-8 text-center text-sm font-medium text-blue-600 dark:text-blue-400">
                                  {line.qty}
                                </span>
                                <button
                                  type="button"
                                  aria-label="Increase quantity"
                                  onMouseDown={e => e.preventDefault()}
                                  onClick={() => updateLine(sel.key, g.gid, i, { qty: Math.min(MAX_QUANTITY, line.qty + 1) })}
                                  className="w-7 h-7 flex items-center justify-center rounded-sm bg-gray-200 dark:bg-gray-600 text-gray-700 dark:text-gray-200 hover:bg-gray-300 dark:hover:bg-gray-500 text-sm font-bold"
                                >
                                  +
                                </button>
                              </div>
                              <input
                                type="text"
                                aria-label="Ingredient"
                                autoFocus
                                value={line.text}
                                onChange={e => updateLine(sel.key, g.gid, i, { text: e.target.value, plural: undefined })}
                                onKeyDown={e => {
                                  if (e.key === 'Enter') setEditing(null);
                                  if (e.key === 'Escape') {
                                    updateLine(sel.key, g.gid, i, editing.before);
                                    setEditing(null);
                                  }
                                }}
                                className="flex-1 min-w-0 bg-white dark:bg-gray-700 border border-gray-300 dark:border-gray-600 rounded-sm text-sm py-0.5 px-2 text-gray-900 dark:text-gray-100 focus:outline-hidden focus:ring-1 focus:ring-blue-500"
                              />
                              <button
                                type="button"
                                aria-label="Cancel edit"
                                onMouseDown={e => e.preventDefault()}
                                onClick={() => {
                                  updateLine(sel.key, g.gid, i, editing.before);
                                  setEditing(null);
                                }}
                                className="w-7 h-7 shrink-0 flex items-center justify-center rounded-sm text-gray-400 hover:text-gray-600 dark:hover:text-gray-300"
                              >
                                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                                </svg>
                              </button>
                            </div>
                          ) : (
                            <div className="flex items-center gap-2">
                              <input
                                type="checkbox"
                                aria-label="Include"
                                checked={isSent(line)}
                                onChange={e => updateLine(sel.key, g.gid, i, { ticked: e.target.checked })}
                                className="w-4 h-4"
                              />
                              <button
                                type="button"
                                aria-label={`Edit ${line.text}`}
                                onClick={() => setEditing({ key: sel.key, gid: g.gid, index: i, before: line })}
                                className={`flex-1 min-w-0 px-2 py-1 text-left text-sm wrap-break-word ${isSent(line) ? 'text-gray-900 dark:text-gray-100' : 'text-gray-400 dark:text-gray-500 line-through'}`}
                              >
                                {line.qty > 1 && (
                                  <span className={`font-medium ${isSent(line) ? 'text-blue-600 dark:text-blue-400' : ''}`}>({line.qty}){' '}</span>
                                )}
                                {line.qty > 1 && line.plural ? line.plural : line.text}
                              </button>
                            </div>
                          )}
                          {line.detail && (
                            <p className="ml-6 px-2 text-xs text-gray-500 dark:text-gray-400">{line.detail}</p>
                          )}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
                );
              })}
            </section>
          );
        })}
        {/* Room to scroll the last rows above the keyboard. */}
        {editing && <div data-testid="keyboard-spacer" aria-hidden="true" className="h-[60vh]" />}
      </div>
      <div className="px-4 py-3 border-t border-gray-200 dark:border-gray-700 space-y-2">
        {tooMany && (
          <p role="alert" className="text-sm text-red-600 dark:text-red-400">Too many items — untick some, max {MAX_ITEMS}</p>
        )}
        {addError && (
          <p role="alert" className="text-sm text-red-600 dark:text-red-400">Couldn't add the items. Try again.</p>
        )}
        <button
          onClick={add}
          disabled={!isOnline || adding || count === 0 || tooMany}
          className="w-full py-2 text-sm font-medium text-white bg-blue-500 hover:bg-blue-600 disabled:bg-gray-300 dark:disabled:bg-gray-600 rounded-lg transition-colors"
        >
          Add {count} {count === 1 ? 'item' : 'items'}
        </button>
      </div>
    </div>
  );
}
