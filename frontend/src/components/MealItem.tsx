import { useState, useMemo, useRef, useCallback, useEffect, useLayoutEffect } from 'react';
import { createPortal } from 'react-dom';
import { autoLinkUrls } from '../utils/autolink';
import { lineRecipes, unlinkLine } from '../utils/mealieLink';
import { placeMenu } from '../utils/menuPosition';
import { decodeHtmlEntities } from '../utils/html';
import { sanitizeHtml } from '../utils/sanitize';

interface MealItemProps {
  html: string;
  itemized: boolean;
  onToggle: () => void;
  onTextClick: () => void;
  onDelete?: () => void;
  mealTargetDate?: string;
  showHeader: boolean;
  showItemizedColumn?: boolean;
  compact?: boolean;
  bgClass?: string;
  dragHandleMouseDown?: (e: React.MouseEvent) => void;
  // Mealie links by recipe id: Open in Mealie uses recipeUrls[id], else the link's own href.
  recipeUrls?: Record<string, string | undefined>;
  // Open in <appName> link per recipe id; absent ids get no link.
  appName?: string;
  appUrls?: Record<string, string | undefined>;
  onUnlinkRecipe?: (id: string) => void;
  // Recipes no longer in Mealie: shown as plain text, with only Unlink.
  missingRecipeIds?: string[];
  // False: recipe links show as plain text, with no recipe button.
  showRecipes?: boolean;
}

const SWIPE_THRESHOLD = 50;
// Menu size before it has been measured: its min width and one recipe.
const RECIPE_MENU_SIZE = { width: 200, height: 64 };
const SWIPE_MAX = 80;

const ID_CLASS = /(?:^|\s)mr-([A-Za-z0-9-]+)(?=\s|$)/;

// Swaps Mealie recipe anchors for spans so a tap edits and a long-press drags;
// hrefs are read here, after sanitizing, by recipe id.
function displayHtml(html: string): { html: string; hrefs: Map<string, string> } {
  const hrefs = new Map<string, string>();
  if (!html.includes('mealie-recipe')) return { html, hrefs };
  const tpl = document.createElement('template');
  tpl.innerHTML = html;
  tpl.content.querySelectorAll('a.mealie-recipe').forEach(a => {
    const id = a.className.match(ID_CLASS)?.[1];
    const href = a.getAttribute('href');
    if (id && href && !hrefs.has(id)) hrefs.set(id, href);
    const span = document.createElement('span');
    span.className = a.className;
    span.append(...Array.from(a.childNodes));
    a.replaceWith(span);
  });
  return { html: tpl.innerHTML, hrefs };
}

export function MealItem({
  html,
  itemized,
  onToggle,
  onTextClick,
  onDelete,
  mealTargetDate,
  showHeader,
  showItemizedColumn = true,
  compact = false,
  bgClass = 'bg-transparent',
  dragHandleMouseDown,
  recipeUrls,
  appName,
  appUrls,
  onUnlinkRecipe,
  missingRecipeIds,
  showRecipes = true,
}: MealItemProps) {
  const decodedHtml = decodeHtmlEntities(html);
  const lineLinks = useMemo(() => lineRecipes(html), [html]);
  const recipes = showRecipes ? lineLinks : [];
  const missingKey = recipes.filter(r => missingRecipeIds?.includes(r.id)).map(r => r.id).join(' ');
  const plainKey = showRecipes ? missingKey : lineLinks.map(r => r.id).join(' ');
  const { html: linkedHtml, hrefs } = useMemo(() => {
    const plain = plainKey ? plainKey.split(' ') : [];
    const shown = plain.reduce((h, id) => unlinkLine(h, id), decodedHtml);
    return displayHtml(sanitizeHtml(autoLinkUrls(shown)));
  }, [decodedHtml, plainKey]);
  const entries = recipes.map(r => {
    const missing = missingKey.split(' ').includes(r.id);
    return {
      ...r,
      missing,
      href: missing ? null : recipeUrls?.[r.id] || hrefs.get(r.id) || null,
      appHref: missing || !appName ? null : appUrls?.[r.id] || null,
    };
  });
  const hasRecipe = entries.length > 0;
  const allMissing = hasRecipe && entries.every(e => e.missing);
  const textRef = useRef<HTMLSpanElement>(null);
  const recipeMenuRef = useRef<HTMLDivElement>(null);
  const recipeButtonRef = useRef<HTMLButtonElement>(null);
  const [recipeMenu, setRecipeMenu] = useState<{ anchor: { left: number; right: number; top: number; bottom: number } } | null>(null);
  const [recipeMenuSize, setRecipeMenuSize] = useState(RECIPE_MENU_SIZE);

  const openRecipeMenu = (e: React.MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    const { left, right, top, bottom } = e.currentTarget.getBoundingClientRect();
    setRecipeMenu(m => (m ? null : { anchor: { left, right, top, bottom } }));
  };

  const chipClass = 'px-3 py-1.5 rounded-full text-sm font-medium [-webkit-touch-callout:none] bg-gray-100 text-gray-800 hover:bg-gray-200 dark:bg-gray-700 dark:text-gray-100 dark:hover:bg-gray-600';

  // One recipe: its name, then its actions as one row of buttons.
  const recipeMenuGroup = (e: typeof entries[number]) => (
    <div key={e.id} role="group" aria-label={e.name} className="px-3 py-2 border-t first:border-t-0 border-gray-200 dark:border-gray-700">
      <p className="text-xs font-semibold text-gray-500 dark:text-gray-400 truncate">{e.name}</p>
      <div className="mt-1.5 flex items-center gap-1.5">
        {e.missing && <span className="text-xs text-gray-400 dark:text-gray-500">Not in Mealie</span>}
        {e.href && (
          <a
            role="menuitem"
            href={e.href}
            target="_blank"
            rel="noopener"
            aria-label={`Open ${e.name} in Mealie`}
            onClick={() => setRecipeMenu(null)}
            className={chipClass}
          >
            Mealie
          </a>
        )}
        {e.appHref && (
          // No target: a new tab for an app scheme is left blank in a standalone PWA.
          <a
            role="menuitem"
            href={e.appHref}
            aria-label={`Open ${e.name} in ${appName}`}
            onClick={() => setRecipeMenu(null)}
            className={chipClass}
          >
            {appName}
          </a>
        )}
        {onUnlinkRecipe && (
          <button
            type="button"
            role="menuitem"
            aria-label={`Unlink ${e.name}`}
            title="Unlink"
            onClick={() => { setRecipeMenu(null); onUnlinkRecipe(e.id); }}
            className="ml-auto p-1.5 rounded-full text-gray-400 hover:text-gray-600 hover:bg-gray-100 dark:text-gray-500 dark:hover:text-gray-300 dark:hover:bg-gray-700"
          >
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13.19 8.688a4.5 4.5 0 0 1 1.242 7.244l-4.5 4.5a4.5 4.5 0 0 1-6.364-6.364l1.757-1.757m13.35-.622 1.757-1.757a4.5 4.5 0 0 0-6.364-6.364l-4.5 4.5a4.5 4.5 0 0 0 1.242 7.244M3 3l18 18" />
            </svg>
          </button>
        )}
      </div>
    </div>
  );

  // Re-places the menu with its real size once it has rendered.
  useLayoutEffect(() => {
    const el = recipeMenuRef.current;
    if (!recipeMenu || !el || !el.offsetWidth) return;
    setRecipeMenuSize(prev => (prev.width === el.offsetWidth && prev.height === el.offsetHeight
      ? prev : { width: el.offsetWidth, height: el.offsetHeight }));
  }, [recipeMenu]);
  const recipeMenuSpot = recipeMenu
    ? placeMenu(recipeMenu.anchor, recipeMenuSize, {
      width: window.visualViewport?.width ?? window.innerWidth,
      height: window.visualViewport?.height ?? window.innerHeight,
    })
    : null;

  useEffect(() => {
    if (!recipeMenu) return;
    const close = (e: Event) => {
      const target = e.target as Node;
      // The indicator's own click toggles the menu; closing here too would reopen it.
      if (recipeButtonRef.current?.contains(target)) return;
      if (!recipeMenuRef.current?.contains(target)) setRecipeMenu(null);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setRecipeMenu(null); };
    // Scrolling, resizing or rotating moves the anchor out from under the menu.
    const dismiss = () => setRecipeMenu(null);
    window.addEventListener('pointerdown', close, true);
    window.addEventListener('keydown', onKey);
    window.addEventListener('scroll', dismiss, true);
    window.addEventListener('resize', dismiss);
    window.addEventListener('orientationchange', dismiss);
    return () => {
      window.removeEventListener('pointerdown', close, true);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('scroll', dismiss, true);
      window.removeEventListener('resize', dismiss);
      window.removeEventListener('orientationchange', dismiss);
    };
  }, [recipeMenu]);
  const dragRef = useRef<HTMLDivElement>(null);
  const touchStartRef = useRef<{ x: number; y: number; timeout: ReturnType<typeof setTimeout> | null }>({
    x: 0,
    y: 0,
    timeout: null,
  });
  const swipeModeRef = useRef(false);
  const [swipeOffset, setSwipeOffset] = useState(0);
  const [isSwipeRevealed, setIsSwipeRevealed] = useState(false);

  // Touch-based swipe-to-delete support for mobile
  const handleTouchStart = useCallback(
    (e: React.TouchEvent<HTMLDivElement>) => {
      const touch = e.touches[0];
      touchStartRef.current.x = touch.clientX;
      touchStartRef.current.y = touch.clientY;
      swipeModeRef.current = false;

      // If already revealed, close it on any new touch (unless it's on the delete button)
      if (isSwipeRevealed) {
        const target = e.target as HTMLElement;
        if (!target.closest('[data-delete-action]')) {
          setIsSwipeRevealed(false);
          setSwipeOffset(0);
        }
        return;
      }
    },
    [isSwipeRevealed]
  );

  const handleTouchMove = useCallback((e: React.TouchEvent<HTMLDivElement>) => {
    if (isSwipeRevealed) return;

    const touch = e.touches[0];
    const dx = touch.clientX - touchStartRef.current.x;
    const dy = Math.abs(touch.clientY - touchStartRef.current.y);
    const absDx = Math.abs(dx);

    // Cancel long-press drag if moved
    if (absDx > 10 || dy > 10) {
      if (touchStartRef.current.timeout) {
        clearTimeout(touchStartRef.current.timeout);
        touchStartRef.current.timeout = null;
      }
    }

    // Enter swipe mode if horizontal left movement dominates
    if (!swipeModeRef.current && absDx > 15 && dx < 0 && absDx > dy * 1.5 && onDelete) {
      swipeModeRef.current = true;
    }

    if (swipeModeRef.current) {
      e.preventDefault();
      const offset = Math.min(Math.max(-dx, 0), SWIPE_MAX);
      setSwipeOffset(offset);
    }
  }, [isSwipeRevealed, onDelete]);

  const handleTouchEnd = useCallback(() => {
    if (touchStartRef.current.timeout) {
      clearTimeout(touchStartRef.current.timeout);
      touchStartRef.current.timeout = null;
    }

    if (swipeModeRef.current) {
      if (swipeOffset >= SWIPE_THRESHOLD) {
        setSwipeOffset(SWIPE_MAX);
        setIsSwipeRevealed(true);
      } else {
        setSwipeOffset(0);
      }
      swipeModeRef.current = false;
    }
  }, [swipeOffset]);

  const handleTouchCancel = useCallback(() => {
    if (touchStartRef.current.timeout) {
      clearTimeout(touchStartRef.current.timeout);
      touchStartRef.current.timeout = null;
    }
    swipeModeRef.current = false;
    setSwipeOffset(isSwipeRevealed ? SWIPE_MAX : 0);
  }, [isSwipeRevealed]);

  const handleSwipeDelete = useCallback(() => {
    setSwipeOffset(0);
    setIsSwipeRevealed(false);
    onDelete?.();
  }, [onDelete]);

  return (
    <div className={`relative overflow-hidden ${bgClass}`}>
      {/* Delete action backdrop (mobile swipe) */}
      {onDelete && swipeOffset > 0 && (
        <div className="absolute inset-y-0 right-0 flex items-center" style={{ width: SWIPE_MAX }}>
          <button
            type="button"
            data-delete-action
            onClick={handleSwipeDelete}
            className="w-full h-full bg-red-500 text-white font-medium text-sm flex items-center justify-center"
          >
            Delete
          </button>
        </div>
      )}
      <div
        ref={dragRef}
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd}
        onTouchCancel={handleTouchCancel}
        className={`group flex items-start ${compact ? 'py-0.5' : 'py-1.5'} ${showItemizedColumn ? 'gap-3' : ''} ${bgClass}`}
        style={{
          transform: swipeOffset > 0 ? `translateX(-${swipeOffset}px)` : undefined,
          transition: swipeModeRef.current ? undefined : 'transform 200ms ease-out',
        }}
      >
        {showItemizedColumn && (
          <div className="shrink-0 flex flex-col items-center w-12">
            {showHeader && (
              <span className="text-[10px] text-gray-400 dark:text-gray-500 uppercase tracking-wide mb-1">
                Itemized
              </span>
            )}
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onToggle();
              }}
              className={`
                w-5 h-5 rounded border-2 flex items-center justify-center
                transition-colors duration-150 ${!showHeader ? 'mt-0.5' : ''}
                ${itemized
                  ? 'bg-green-500 border-green-500 dark:bg-green-600 dark:border-green-600'
                  : 'border-gray-300 hover:border-gray-400 dark:border-gray-600 dark:hover:border-gray-500'
                }
              `}
            >
              {itemized && (
                <svg className="w-3 h-3 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={3} d="M5 13l4 4L19 7" />
                </svg>
              )}
            </button>
          </div>
        )}
        {/* Before the text: the hover-only delete button on the right would otherwise shift it. */}
        {hasRecipe && (
          <button
            type="button"
            ref={recipeButtonRef}
            aria-label={entries.length > 1 ? 'Recipe links' : allMissing ? 'Recipe not in Mealie' : 'Recipe link'}
            aria-haspopup="menu"
            aria-expanded={recipeMenu !== null}
            onClick={openRecipeMenu}
            className={`shrink-0 ${showItemizedColumn ? "" : "mr-1.5"} ${allMissing ? 'opacity-40' : ''} text-gray-400 hover:text-gray-600 dark:text-gray-500 dark:hover:text-gray-300 ${compact ? '' : 'mt-0.5'} ${showHeader && showItemizedColumn ? 'mt-4' : ''}`}
          >
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 6.253v13m0-13C10.832 5.477 9.246 5 7.5 5S4.168 5.477 3 6.253v13C4.168 18.477 5.754 18 7.5 18s3.332.477 4.5 1.253m0-13C13.168 5.477 14.754 5 16.5 5c1.747 0 3.332.477 4.5 1.253v13C19.832 18.477 18.247 18 16.5 18c-1.746 0-3.332.477-4.5 1.253" />
            </svg>
          </button>
        )}
        <span
          ref={textRef}
          onClick={(e) => {
            // Auto-linked URLs navigate; everything else, recipe name included, edits.
            if (!(e.target as HTMLElement).closest('a[href]')) {
              onTextClick();
            }
          }}
          data-meal-target={mealTargetDate}
          className={`text-gray-800 dark:text-gray-200 leading-snug cursor-text flex-1 min-w-0 wrap-break-word overflow-wrap-anywhere ${showHeader && showItemizedColumn ? 'mt-4' : ''} [&_a]:text-blue-600 dark:[&_a]:text-blue-400 [&_a]:underline [&_a]:break-all [&_.mealie-recipe]:text-blue-600 dark:[&_.mealie-recipe]:text-blue-400 [&_p]:m-0`}
          dangerouslySetInnerHTML={{ __html: linkedHtml }}
        />
        {recipeMenu && createPortal(
          <div
            ref={recipeMenuRef}
            role="menu"
            style={{ position: 'fixed', top: recipeMenuSpot?.top, left: recipeMenuSpot?.left }}
            className="z-60 glass-menu rounded-md min-w-[200px] max-w-[min(18rem,calc(100vw-16px))] text-sm shadow-lg"
            // Portal events still bubble through the React tree to the swipe/drag handlers.
            onClick={e => e.stopPropagation()}
            onTouchStart={e => e.stopPropagation()}
            onMouseDown={e => e.stopPropagation()}
          >
            {entries.map(recipeMenuGroup)}
          </div>,
          document.body
        )}
        {/* Drag handle indicator */}
        <div
          onMouseDown={dragHandleMouseDown}
          className={`shrink-0 flex items-center opacity-30 hover:opacity-60 transition-opacity ml-1 cursor-grab active:cursor-grabbing ${showHeader && showItemizedColumn ? 'mt-4' : ''}`}
        >
          <svg className="w-4 h-4 text-gray-400" fill="currentColor" viewBox="0 0 20 20">
            <path d="M7 2a2 2 0 1 0 0 4 2 2 0 0 0 0-4zM7 8a2 2 0 1 0 0 4 2 2 0 0 0 0-4zM7 14a2 2 0 1 0 0 4 2 2 0 0 0 0-4zM13 2a2 2 0 1 0 0 4 2 2 0 0 0 0-4zM13 8a2 2 0 1 0 0 4 2 2 0 0 0 0-4zM13 14a2 2 0 1 0 0 4 2 2 0 0 0 0-4z" />
          </svg>
        </div>
        {/* Desktop delete button - only visible on hover-capable devices */}
        {onDelete && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onDelete();
            }}
            className={`hover-delete-btn shrink-0 items-center ml-1 text-red-400 hover:text-red-600 dark:text-red-500 dark:hover:text-red-400 ${showHeader && showItemizedColumn ? 'mt-4' : ''}`}
            aria-label="Delete meal"
          >
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        )}
      </div>
    </div>
  );
}
