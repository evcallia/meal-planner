import { useCallback, useEffect, useState } from 'react';
import { ApiError, getMealieIngredients, itemizeGroceries, type ItemizeResult } from '../api/client';
import { useOnlineStatus } from '../hooks/useOnlineStatus';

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
}

// The recipe's own lines (sub false) or a referenced recipe's; lines are attributed to recipeId.
interface LineGroup {
  recipeId: string;
  name: string;
  sub: boolean;
  error?: string;
  lines: ReviewLine[];
}

type SectionState =
  | { status: 'loading' }
  | { status: 'error' }
  | { status: 'gone' }
  | { status: 'loaded'; groups: LineGroup[] };

interface ItemizeReviewProps {
  selections: ItemizeSelection[];
  onBack: () => void;
  // added: the number of lines sent.
  onDone: (result: ItemizeResult, added: number) => void;
}

export function formatMealDate(date: string): string {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
}

const toLines = (lines: string[], labels?: string[]): ReviewLine[] =>
  lines.map((text, i) => ({ text, ticked: true, label: labels?.[i]?.trim() ?? '' }));

// An emptied line counts as unticked.
const isSent = (l: ReviewLine) => l.ticked && l.text.trim() !== '';

export function ItemizeReview({ selections, onBack, onDone }: ItemizeReviewProps) {
  const isOnline = useOnlineStatus();
  const [states, setStates] = useState<Record<string, SectionState>>({});
  const [adding, setAdding] = useState(false);
  const [addError, setAddError] = useState(false);

  const load = useCallback((sel: ItemizeSelection) => {
    setStates(prev => ({ ...prev, [sel.key]: { status: 'loading' } }));
    getMealieIngredients(sel.recipeId)
      .then(({ lines, labels, subrecipes }) => {
        const groups: LineGroup[] = [
          { recipeId: sel.recipeId, name: sel.name, sub: false, lines: toLines(lines, labels) },
          ...(subrecipes ?? []).map(r => ({
            recipeId: r.id, name: r.name.trim() || 'Linked recipe', sub: true,
            ...(r.error ? { error: r.error } : {}),
            lines: r.error ? [] : toLines(r.lines, r.labels),
          })),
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

  const updateLine = (key: string, group: number, index: number, patch: Partial<ReviewLine>) => {
    setStates(prev => {
      const s = prev[key];
      if (s?.status !== 'loaded') return prev;
      const groups = s.groups.map((g, gi) => (gi !== group ? g : {
        ...g, lines: g.lines.map((l, i) => (i === index ? { ...l, ...patch } : l)),
      }));
      return { ...prev, [key]: { ...s, groups } };
    });
  };

  // Only sections that loaded contribute lines and meal lines.
  const loaded = selections.flatMap(sel => {
    const s = states[sel.key];
    return s?.status === 'loaded' ? [{ sel, groups: s.groups }] : [];
  });
  // Each line is attributed to the recipe it was reviewed under, edited or not.
  const items = loaded.flatMap(({ groups }) => groups.flatMap(g => g.lines.filter(isSent).map(l => ({
    name: l.text.trim(), recipe_id: g.recipeId, recipe_name: g.name,
    ...(l.label ? { category: l.label } : {}),
  }))));
  // One entry per meal line, though several of its recipes may be selected.
  const meals = loaded.flatMap(({ sel }) => (sel.meal ? [sel.meal] : []))
    .filter((m, i, all) => all.findIndex(o => o.date === m.date && o.line_index === m.line_index) === i);
  const count = items.length;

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
              <h3 className="text-sm font-semibold text-gray-800 dark:text-gray-200">
                {sel.name}
                {sel.meal && <span className="ml-2 font-normal text-gray-500 dark:text-gray-400">{formatMealDate(sel.meal.date)}</span>}
              </h3>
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
              {s.status === 'loaded' && s.groups.map((g, gi) => (
                <div key={gi} role={g.sub ? 'group' : undefined} aria-label={g.sub ? g.name : undefined}>
                  {g.sub && (
                    <h4 className="mt-3 text-xs font-semibold uppercase tracking-wide text-gray-500 dark:text-gray-400">{g.name}</h4>
                  )}
                  {g.error === 'failed' && (
                    <div className="flex items-center gap-2 py-1 text-sm text-red-600 dark:text-red-400">
                      <span className="flex-1">Couldn't load this recipe.</span>
                      <button onClick={() => load(sel)} className="text-blue-500 hover:text-blue-700 dark:text-blue-400">Retry</button>
                    </div>
                  )}
                  {g.error === 'not_found' && (
                    <p className="py-1 text-sm text-gray-500 dark:text-gray-400">No longer in Mealie</p>
                  )}
                  {g.error === 'too_deep' && (
                    <p className="py-1 text-sm text-gray-500 dark:text-gray-400">Nested too deeply to list</p>
                  )}
                  {g.lines.length > 0 && (
                    <ul className="mt-2 space-y-1">
                      {g.lines.map((line, i) => (
                        <li key={i} className="flex items-center gap-2">
                          <input
                            type="checkbox"
                            aria-label="Include"
                            checked={isSent(line)}
                            onChange={e => updateLine(sel.key, gi, i, { ticked: e.target.checked })}
                            className="w-4 h-4"
                          />
                          <input
                            type="text"
                            aria-label="Ingredient"
                            value={line.text}
                            onChange={e => updateLine(sel.key, gi, i, { text: e.target.value })}
                            className={`flex-1 min-w-0 px-2 py-1 text-sm rounded border border-transparent focus:border-gray-300 dark:focus:border-gray-600 bg-transparent text-gray-900 dark:text-gray-100 focus:outline-hidden ${isSent(line) ? '' : 'text-gray-400 dark:text-gray-500 line-through'}`}
                          />
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              ))}
            </section>
          );
        })}
      </div>
      <div className="px-4 py-3 border-t border-gray-200 dark:border-gray-700 space-y-2">
        {addError && (
          <p role="alert" className="text-sm text-red-600 dark:text-red-400">Couldn't add the items. Try again.</p>
        )}
        <button
          onClick={add}
          disabled={!isOnline || adding || count === 0}
          className="w-full py-2 text-sm font-medium text-white bg-blue-500 hover:bg-blue-600 disabled:bg-gray-300 dark:disabled:bg-gray-600 rounded-lg transition-colors"
        >
          Add {count} {count === 1 ? 'item' : 'items'}
        </button>
      </div>
    </div>
  );
}
