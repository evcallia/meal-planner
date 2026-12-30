import { useState, useEffect, useCallback, ReactNode } from 'react';
import { Settings } from '../hooks/useSettings';
import { featureEnabled } from '../utils/featureEnabled';
import { getCalendarCacheStatus, refreshCalendarCache, CalendarCacheStatus, getHiddenCalendarEvents, unhideCalendarEvent, HiddenCalendarEvent, sendTestPushNotification, getRecipeKeeperLists, getRecipeKeeperStatus, selectRecipeKeeperList, syncRecipeKeeperNow, setRecipeKeeperPaused, RecipeKeeperListOption, RecipeKeeperStatus } from '../api/client';
import { useOnlineStatus } from '../hooks/useOnlineStatus';
import { isPushSupported, getPushSubscription, enablePush, disablePush } from '../utils/push';
import { parseServerDate } from '../utils/recency';
import { PasswordSetter } from './PasswordSetter';
import {
  getLocalHiddenEvents,
  saveLocalHiddenEvent,
  saveLocalHiddenEvents,
  clearLocalHiddenEvents,
  deleteLocalHiddenEvent,
  queueChange,
  getPendingChanges,
  removePendingChange,
  getCalendarCacheTimestamp,
  getLocalGroceryItems,
  getLocalPantryItems,
  getLocalMealIdeas,
  getLocalGrocerySections,
  getLocalPantrySections,
  PendingChange,
  ChangeType,
  LocalGroceryItem,
  LocalPantryItem,
  LocalMealIdea,
  LocalGrocerySection,
  LocalPantrySection,
} from '../db';

interface SettingsModalProps {
  settings: Settings;
  onUpdate: (updates: Partial<Settings>) => void;
  onClose: () => void;
  isDark: boolean;
  onToggleDarkMode: () => void;
  accountName?: string;
  onLogout?: () => void;
  pendingCount?: number;
  onClearPendingChanges?: () => void;
  onFetchPendingChanges?: () => Promise<PendingChange[]>;
  onGetSyncErrors?: () => Map<number, string>;
  onSkipPendingChange?: (id: number) => Promise<void>;
  // Recipe Keeper connection (see hooks/useRecipeKeeperStatus). Omitted or
  // `enabled: false` (no server credentials configured) renders nothing —
  // there's nothing a household without the integration needs to see here.
  recipeKeeperStatus?: RecipeKeeperStatus | null;
  onRecipeKeeperStatusChange?: (status: RecipeKeeperStatus) => void;
  onRefreshRecipeKeeperStatus?: () => void;
  // Server is configured for photo import; gates the Import tab toggle and
  // its notification toggle.
  recipeImportAvailable?: boolean;
  // Server has Mealie configured; gates the Mealie recipes toggle and sync button.
  mealieAvailable?: boolean;
  onSyncMealie?: () => Promise<boolean>;
}

interface EnrichedPendingChange extends PendingChange {
  operation: string;
  detail: string;
  error?: string;
}

const typeLabels: Record<ChangeType, string> = {
  'notes': 'Update notes',
  'itemized': 'Toggle itemized',
  'pantry-add': 'Add to pantry',
  'pantry-update': 'Update pantry item',
  'pantry-delete': 'Delete from pantry',
  'pantry-replace': 'Replace pantry list',
  'pantry-create-section': 'Create pantry section',
  'pantry-delete-section': 'Delete pantry section',
  'pantry-reorder-sections': 'Reorder pantry sections',
  'pantry-reorder-items': 'Reorder pantry items',
  'pantry-rename-section': 'Rename pantry section',
  'meal-idea-add': 'Add meal idea',
  'meal-idea-update': 'Update meal idea',
  'meal-idea-delete': 'Delete meal idea',
  'calendar-hide': 'Hide calendar event',
  'calendar-unhide': 'Unhide calendar event',
  'grocery-replace': 'Replace grocery list',
  'grocery-create-section': 'Create grocery section',
  'grocery-check': 'Check grocery item',
  'grocery-add': 'Add to grocery list',
  'grocery-delete': 'Delete from grocery list',
  'grocery-edit': 'Edit grocery item',
  'grocery-itemize-attribution': 'Grocery recipe titles',
  'grocery-clear': 'Clear grocery items',
  'grocery-reorder-sections': 'Reorder grocery sections',
  'grocery-reorder-items': 'Reorder grocery items',
  'grocery-reorder-items-global': 'Reorder grocery items',
  'grocery-rename-section': 'Rename grocery section',
  'grocery-move-item': 'Move grocery item',
  'grocery-delete-section': 'Delete grocery section',
  'pantry-move-item': 'Move pantry item',
  'store-create': 'Create store',
  'store-rename': 'Rename store',
  'store-delete': 'Delete store',
  'store-reorder': 'Reorder stores',
  'item-default-delete': 'Delete item default',
  'item-default-put': 'Restore item default',
  'tracker-list-create': 'Create group',
  'tracker-list-update': 'Update group',
  'tracker-list-delete': 'Delete group',
  'tracker-list-restore': 'Restore group',
  'tracker-list-reorder': 'Reorder groups',
  'tracker-list-leave': 'Leave group',
  'tracker-list-rejoin': 'Rejoin group',
  'tracker-task-create': 'Add task',
  'tracker-task-update': 'Update task',
  'tracker-task-delete': 'Delete task',
  'tracker-task-reorder': 'Reorder tasks',
  'tracker-log-add': 'Mark task done',
  'tracker-log-delete': 'Remove completion',
  'tracker-skip': 'Skip task cycle',
  'packing-list-create': 'Create list',
  'packing-list-update': 'Update list',
  'packing-list-delete': 'Delete list',
  'packing-list-restore': 'Restore list',
  'packing-list-reorder': 'Reorder lists',
  'packing-list-leave': 'Leave list',
  'packing-list-rejoin': 'Rejoin list',
  'packing-check-all': 'Check/uncheck all items',
  'packing-section-create': 'Create list section',
  'packing-section-rename': 'Rename list section',
  'packing-section-delete': 'Delete list section',
  'packing-sections-reorder': 'Reorder list sections',
  'packing-items-reorder': 'Reorder list items',
  'packing-item-add': 'Add list item',
  'packing-item-edit': 'Edit list item',
  'packing-item-delete': 'Delete list item',
  'packing-item-move': 'Move list item',
  'packing-bag-create': 'Create tag',
  'packing-bag-rename': 'Rename tag',
  'packing-bag-delete': 'Delete tag',
  'packing-bags-reorder': 'Reorder tags',
};

async function enrichPendingChanges(changes: PendingChange[]): Promise<EnrichedPendingChange[]> {
  // Build lookup maps for resolving IDs to names — each wrapped so one failure doesn't break all
  const safe = async <T,>(fn: () => Promise<T[]>): Promise<T[]> => {
    try { return await fn(); } catch { return []; }
  };
  const groceryItemMap = new Map((await safe<LocalGroceryItem>(getLocalGroceryItems)).map(i => [i.id, i.name]));
  const pantryItemMap = new Map((await safe<LocalPantryItem>(getLocalPantryItems)).map(i => [i.id, i.name]));
  const mealIdeaMap = new Map((await safe<LocalMealIdea>(getLocalMealIdeas)).map(i => [i.id, i.title]));
  const grocerySectionMap = new Map((await safe<LocalGrocerySection>(getLocalGrocerySections)).map(s => [s.id, s.name]));
  const pantrySectionMap = new Map((await safe<LocalPantrySection>(getLocalPantrySections)).map(s => [s.id, s.name]));

  return changes.map(change => {
    const payload = change.payload as Record<string, unknown>;
    const operation = typeLabels[change.type] || change.type;
    let detail = '';

    try { switch (change.type) {
      case 'notes':
        detail = change.date;
        break;
      case 'itemized':
        detail = `${change.date}, line ${(payload?.lineIndex as number) + 1}`;
        break;
      case 'pantry-add':
        detail = payload?.name as string || '';
        if (payload?.quantity) detail += ` (x${payload.quantity})`;
        break;
      case 'pantry-update': {
        const pName = pantryItemMap.get(payload?.id as string) || (payload?.name as string) || '';
        const fields: string[] = [];
        if (payload?.name) fields.push(`name: ${payload.name}`);
        if (payload?.quantity !== undefined) fields.push(`qty: ${payload.quantity}`);
        detail = pName + (fields.length ? ` — ${fields.join(', ')}` : '');
        break;
      }
      case 'pantry-delete':
        detail = pantryItemMap.get(payload?.id as string) || (payload?.id as string) || '';
        break;
      case 'pantry-replace': {
        const sections = payload?.sections as { name: string; items: unknown[] }[] | undefined;
        if (sections) {
          const itemCount = sections.reduce((sum, s) => sum + s.items.length, 0);
          detail = `${sections.length} section${sections.length === 1 ? '' : 's'}, ${itemCount} item${itemCount === 1 ? '' : 's'}`;
        }
        break;
      }
      case 'pantry-rename-section':
        detail = payload?.name as string || '';
        break;
      case 'pantry-reorder-sections':
        detail = `${((payload?.sectionIds as string[]) || []).length} sections`;
        break;
      case 'pantry-reorder-items': {
        const secName = pantrySectionMap.get(payload?.sectionId as string) || '';
        const count = ((payload?.itemIds as string[]) || []).length;
        detail = secName ? `${secName} (${count} items)` : `${count} items`;
        break;
      }
      case 'pantry-move-item':
        detail = pantryItemMap.get(payload?.id as string) || '';
        break;
      case 'meal-idea-add':
        detail = payload?.title as string || '';
        break;
      case 'meal-idea-update': {
        const ideaName = mealIdeaMap.get(payload?.id as string) || '';
        detail = payload?.title as string || ideaName;
        break;
      }
      case 'meal-idea-delete':
        detail = mealIdeaMap.get(payload?.id as string) || '';
        break;
      case 'calendar-hide':
        detail = payload?.title as string || '';
        break;
      case 'calendar-unhide':
        detail = payload?.hiddenId as string || '';
        break;
      case 'grocery-add':
        detail = payload?.name as string || '';
        if (payload?.quantity) detail += ` (${payload.quantity})`;
        break;
      case 'grocery-delete':
        detail = groceryItemMap.get(payload?.id as string) || (payload?.name as string) || '';
        break;
      case 'grocery-check': {
        const itemName = groceryItemMap.get(payload?.id as string) || '';
        const checked = payload?.checked ? 'check' : 'uncheck';
        detail = itemName ? `${checked} "${itemName}"` : checked;
        break;
      }
      case 'grocery-edit': {
        const gName = groceryItemMap.get(payload?.id as string) || '';
        const edits: string[] = [];
        if (payload?.name) edits.push(`name: ${payload.name}`);
        if (payload?.quantity !== undefined) edits.push(`qty: ${payload.quantity || 'none'}`);
        if (payload?.store_id !== undefined) edits.push('store changed');
        detail = gName + (edits.length ? ` — ${edits.join(', ')}` : '');
        break;
      }
      case 'grocery-itemize-attribution':
        detail = payload?.undone ? 'hide after undo' : 'show after redo';
        break;
      case 'grocery-replace': {
        const gSections = payload?.sections as { name: string; items: unknown[] }[] | undefined;
        if (gSections) {
          const gItemCount = gSections.reduce((sum, s) => sum + s.items.length, 0);
          detail = `${gSections.length} section${gSections.length === 1 ? '' : 's'}, ${gItemCount} item${gItemCount === 1 ? '' : 's'}`;
        }
        break;
      }
      case 'grocery-clear':
        detail = (payload?.mode as string) === 'checked' ? 'checked items' : 'all items';
        break;
      case 'grocery-rename-section':
        detail = payload?.name as string || '';
        break;
      case 'grocery-reorder-sections':
        detail = `${((payload?.sectionIds as string[]) || []).length} sections`;
        break;
      case 'grocery-reorder-items': {
        const gSecName = grocerySectionMap.get(payload?.sectionId as string) || '';
        const gCount = ((payload?.itemIds as string[]) || []).length;
        detail = gSecName ? `${gSecName} (${gCount} items)` : `${gCount} items`;
        break;
      }
      case 'grocery-reorder-items-global':
        detail = `${((payload?.itemIds as string[]) || []).length} items`;
        break;
      case 'grocery-move-item':
        detail = groceryItemMap.get(payload?.id as string) || '';
        break;
      case 'grocery-delete-section':
        detail = (payload?.name as string) || grocerySectionMap.get(payload?.sectionId as string) || '';
        break;
    }
    } catch { /* detail stays empty on error */ }

    return { ...change, operation, detail };
  });
}

// Collapsible settings group — the modal grew too long to scan as a flat
// list. Collapsed by default so the four group headers fit on one screen.
function SettingsSection({ title, children }: { title: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="border-b border-gray-200 dark:border-gray-700 last:border-b-0">
      <button
        type="button"
        data-testid="settings-section-toggle"
        aria-expanded={open}
        onClick={() => setOpen(v => !v)}
        className="w-full flex items-center justify-between py-3 text-left"
      >
        <span className="text-gray-900 dark:text-gray-100 font-semibold">{title}</span>
        <svg
          className={`w-4 h-4 text-gray-400 transition-transform ${open ? 'rotate-90' : ''}`}
          fill="none" stroke="currentColor" viewBox="0 0 24 24"
        >
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
        </svg>
      </button>
      {open && <div className="pb-4 space-y-4">{children}</div>}
    </div>
  );
}

interface NotifyToggleProps {
  label: string;
  description: string;
  checked: boolean;
  disabled?: boolean;
  onChange: () => void;
}

function NotifyToggle({ label, description, checked, disabled, onChange }: NotifyToggleProps) {
  return (
    <label className={`flex items-center justify-between gap-3 ${disabled ? 'opacity-50' : 'cursor-pointer'}`}>
      <div className="flex-1 min-w-0">
        <span className="text-gray-900 dark:text-gray-100 font-medium">{label}</span>
        <p className="text-sm text-gray-500 dark:text-gray-400">{description}</p>
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        disabled={disabled}
        onClick={onChange}
        className={`
          shrink-0 relative inline-flex h-6 w-11 items-center rounded-full transition-colors
          ${checked ? 'bg-blue-500' : 'bg-gray-300 dark:bg-gray-600'}
          ${disabled ? 'cursor-not-allowed' : ''}
        `}
      >
        <span
          className={`
            inline-block h-4 w-4 transform rounded-full bg-white transition-transform
            ${checked ? 'translate-x-6' : 'translate-x-1'}
          `}
        />
      </button>
    </label>
  );
}

function formatRelativeTime(dateString: string | null): string {
  if (!dateString) return 'Never';

  const date = new Date(dateString);
  const now = new Date();
  const diffMs = now.getTime() - date.getTime();
  const diffMins = Math.floor(diffMs / 60000);
  const diffHours = Math.floor(diffMins / 60);
  const diffDays = Math.floor(diffHours / 24);

  if (diffMins < 1) return 'Just now';
  if (diffMins < 60) return `${diffMins} minute${diffMins === 1 ? '' : 's'} ago`;
  if (diffHours < 24) return `${diffHours} hour${diffHours === 1 ? '' : 's'} ago`;
  return `${diffDays} day${diffDays === 1 ? '' : 's'} ago`;
}

// Recipe Keeper's own row wants finer precision than formatRelativeTime's
// one-minute floor: sync is now poll-driven as often as every minute while
// a client is connected (see docs/recipe-keeper-api.md), so "Last sync:
// Just now" stops being useful — it's true for the entire connected
// window. Seconds below a minute, then the same relative format everyone
// else uses. Uses parseServerDate (not `new Date()`) since last_sync comes
// straight from the API. formatRelativeTime's behavior is otherwise
// unchanged for its other caller (the calendar cache row).
function formatSyncAge(dateString: string | null): string {
  if (!dateString) return 'Never';
  const ms = Date.now() - parseServerDate(dateString);
  if (ms < 60_000) {
    const secs = Math.max(0, Math.floor(ms / 1000));
    return `${secs}s ago`;
  }
  return formatRelativeTime(dateString);
}

// "Sync now" kicks a drain the backend runs in the background (202) and
// then watches the status until it clears. A full drain measured ~14s
// live; SYNC_WAIT_MAX_MS is a ceiling on how long the button stays busy,
// not on the drain itself — the backend's own 5-minute timeout bounds
// that, and useRecipeKeeperStatus's 60s poll picks up anything slower.
const SYNC_POLL_MS = 1500;
const SYNC_WAIT_MAX_MS = 60_000;

// One read-only row plus a list picker and "Sync now" button — no
// credential fields, since those are env vars and a password box that can't
// write them would be a lie. Its own component so the list fetch only runs
// once the "Recipe Keeper" section is actually expanded (SettingsSection
// doesn't mount `children` until `open`).
// Optional app that opens Mealie recipes; fields save on blur, not per keystroke.
function RecipeAppSettings({ name, link, onUpdate }: {
  name: string;
  link: string;
  onUpdate: (updates: Partial<Settings>) => void;
}) {
  const [draftName, setDraftName] = useState(name);
  const [draftLink, setDraftLink] = useState(link);
  useEffect(() => setDraftName(name), [name]);
  useEffect(() => setDraftLink(link), [link]);
  const inputClass = 'w-full px-2 py-1 rounded-lg border border-gray-200 dark:border-gray-700 bg-white/70 dark:bg-gray-800/70 text-sm text-gray-900 dark:text-gray-100';
  return (
    <div className="space-y-2">
      <div>
        <span className="text-gray-900 dark:text-gray-100 font-medium">Recipe app</span>
        <p className="text-sm text-gray-500 dark:text-gray-400">
          Adds Open in your app next to Open in Mealie. Use {'{slug}'} or {'{url}'} (the Mealie recipe link) in the link.
        </p>
      </div>
      <input
        type="text"
        aria-label="Recipe app name"
        placeholder="App name, e.g. Meshi"
        value={draftName}
        onChange={e => setDraftName(e.target.value)}
        onBlur={() => { if (draftName.trim() !== name) onUpdate({ recipeAppName: draftName.trim() }); }}
        className={inputClass}
      />
      <input
        type="text"
        inputMode="url"
        autoCapitalize="off"
        autoCorrect="off"
        spellCheck={false}
        aria-label="Recipe app link"
        placeholder="meshi://recipe/{slug}"
        value={draftLink}
        onChange={e => setDraftLink(e.target.value)}
        onBlur={() => { if (draftLink.trim() !== link) onUpdate({ recipeAppLink: draftLink.trim() }); }}
        className={`${inputClass} font-mono`}
      />
    </div>
  );
}

function RecipeKeeperSettings({ status, onStatusChange, onRefresh }: {
  status: RecipeKeeperStatus;
  onStatusChange: (status: RecipeKeeperStatus) => void;
  // Called on a failed Sync now (e.g. a transient 502) so the displayed
  // status doesn't sit stale until the next 60s poll — the request itself
  // failed, but the backend's last_error/last_sync may have changed from a
  // concurrent background sync, and the user just asked to see current state.
  onRefresh?: () => void;
}) {
  const [lists, setLists] = useState<RecipeKeeperListOption[]>([]);
  const [listsLoading, setListsLoading] = useState(true);
  const [listsError, setListsError] = useState<string | null>(null);
  const [switching, setSwitching] = useState(false);
  const [syncing, setSyncing] = useState(false);
  // A list picked but awaiting the "this re-imports everything" confirmation
  // — only shown when changing AWAY from an already-selected list; the
  // first-ever pick needs no warning (nothing to reset yet).
  const [pendingListId, setPendingListId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [pausing, setPausing] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setListsLoading(true);
    getRecipeKeeperLists()
      .then(l => { if (!cancelled) setLists(l); })
      .catch(e => { if (!cancelled) setListsError(e instanceof Error ? e.message : 'Failed to load lists'); })
      .finally(() => { if (!cancelled) setListsLoading(false); });
    return () => { cancelled = true; };
  }, []);

  const applySelection = useCallback(async (listId: string) => {
    setPendingListId(null);
    setSwitching(true);
    setActionError(null);
    try {
      onStatusChange(await selectRecipeKeeperList(listId));
    } catch (e) {
      setActionError(e instanceof Error ? e.message : 'Failed to switch lists');
    } finally {
      setSwitching(false);
    }
  }, [onStatusChange]);

  const handlePick = useCallback((listId: string) => {
    if (!listId || listId === status.selected_list_id) return;
    if (status.selected_list_id) {
      // Changing an already-selected list re-imports from scratch server-side.
      setPendingListId(listId);
      return;
    }
    applySelection(listId);
  }, [status.selected_list_id, applySelection]);

  const handleTogglePause = useCallback(async () => {
    setPausing(true);
    setActionError(null);
    try {
      onStatusChange(await setRecipeKeeperPaused(!status.paused));
    } catch (e) {
      setActionError(e instanceof Error ? e.message : 'Failed to change pause state');
    } finally {
      setPausing(false);
    }
  }, [status.paused, onStatusChange]);

  const handleSyncNow = useCallback(async () => {
    setSyncing(true);
    setActionError(null);
    try {
      // The endpoint answers 202 as soon as the drain is kicked, not when
      // it finishes — a full drain runs well past fetchAPI's 5s abort — so
      // keep the button busy and watch the status until the drain clears,
      // then surface whatever it recorded.
      let next = await syncRecipeKeeperNow();
      onStatusChange(next);
      const deadline = Date.now() + SYNC_WAIT_MAX_MS;
      while (next.syncing && Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, SYNC_POLL_MS));
        next = await getRecipeKeeperStatus();
        onStatusChange(next);
      }
      if (next.last_error) setActionError(next.last_error);
    } catch (e) {
      setActionError(e instanceof Error ? e.message : 'Sync failed');
      onRefresh?.();
    } finally {
      setSyncing(false);
    }
  }, [onStatusChange, onRefresh]);

  return (
    <>
      <div>
        <NotifyToggle
          label="Pause sync"
          description={status.paused
            ? 'Sync is paused — nothing is being sent to or received from Recipe Keeper. Your grocery list still works normally.'
            : 'Stop syncing with Recipe Keeper in both directions, e.g. while troubleshooting.'}
          checked={status.paused}
          disabled={pausing}
          onChange={handleTogglePause}
        />
        {status.paused && (
          <p className="mt-1.5 text-xs font-medium text-amber-700 dark:text-amber-400">
            Sync is paused. Resume above to push and pull Recipe Keeper changes again.
          </p>
        )}
      </div>

      <div>
        <span className="text-gray-900 dark:text-gray-100 font-medium">Shopping list</span>
        <p className="text-sm text-gray-500 dark:text-gray-400 mb-1.5">
          Which Recipe Keeper list to mirror into your grocery list.
        </p>
        {listsLoading ? (
          <p className="text-sm text-gray-400 dark:text-gray-500">Loading lists…</p>
        ) : listsError ? (
          <p className="text-sm text-red-500 dark:text-red-400">{listsError}</p>
        ) : (
          <select
            aria-label="Recipe Keeper shopping list"
            value={status.selected_list_id || ''}
            onChange={e => handlePick(e.target.value)}
            disabled={switching}
            className="w-full text-sm px-2 py-1.5 border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100 disabled:opacity-50"
          >
            <option value="" disabled>Select a list…</option>
            {lists.map(l => <option key={l.id} value={l.id}>{l.name}</option>)}
          </select>
        )}
        {pendingListId && (
          <div className="mt-2 p-2.5 rounded-lg bg-amber-50 dark:bg-amber-900/20 text-xs text-amber-700 dark:text-amber-400 space-y-2">
            <p>
              Switching lists re-imports everything from scratch — existing recipe links
              reset, and the first sync afterward takes about 15 seconds.
            </p>
            <div className="flex items-center justify-end gap-3">
              <button onClick={() => setPendingListId(null)} className="text-gray-500 dark:text-gray-400">Cancel</button>
              <button onClick={() => applySelection(pendingListId)} className="font-medium text-amber-700 dark:text-amber-400">
                Switch anyway
              </button>
            </div>
          </div>
        )}
      </div>

      <div>
        <span className="text-gray-900 dark:text-gray-100 font-medium">Connection</span>
        <p className="text-sm text-gray-500 dark:text-gray-400">
          {status.auth_failed
            ? 'Sign-in failed — check the Recipe Keeper credentials.'
            : status.last_error
              ? `Last error: ${status.last_error}`
              : 'Connected'}
        </p>
        <p className="text-sm text-gray-500 dark:text-gray-400">
          Last sync: {formatSyncAge(status.last_sync)}
        </p>
      </div>

      {actionError && <p className="text-sm text-red-500 dark:text-red-400">{actionError}</p>}

      <button
        onClick={handleSyncNow}
        disabled={syncing || status.paused}
        title={status.paused ? 'Sync is paused' : undefined}
        className="flex items-center gap-1.5 px-3 py-1.5 text-sm font-medium text-blue-600 dark:text-blue-400 bg-blue-50 dark:bg-blue-900/30 rounded-lg hover:bg-blue-100 dark:hover:bg-blue-900/50 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
      >
        {status.paused ? 'Paused' : syncing ? 'Syncing…' : 'Sync now'}
      </button>
    </>
  );
}

export function SettingsModal({ settings, onUpdate, onClose, isDark, onToggleDarkMode, accountName, onLogout, pendingCount, onClearPendingChanges, onFetchPendingChanges, onGetSyncErrors, onSkipPendingChange, recipeKeeperStatus, onRecipeKeeperStatusChange, onRefreshRecipeKeeperStatus, recipeImportAvailable = false, mealieAvailable = false, onSyncMealie }: SettingsModalProps) {
  const [cacheStatus, setCacheStatus] = useState<CalendarCacheStatus | null>(null);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [refreshMessage, setRefreshMessage] = useState<string | null>(null);
  const [hiddenEvents, setHiddenEvents] = useState<HiddenCalendarEvent[]>([]);
  const [hiddenLoading, setHiddenLoading] = useState(false);
  const [hiddenError, setHiddenError] = useState<string | null>(null);
  const [pendingChanges, setPendingChanges] = useState<EnrichedPendingChange[]>([]);
  const [showPendingList, setShowPendingList] = useState(false);
  const isOnline = useOnlineStatus();
  const pushSupported = isPushSupported();
  const [pushEnabled, setPushEnabled] = useState(false);
  const [pushBusy, setPushBusy] = useState(false);
  const [pushError, setPushError] = useState<string | null>(null);
  const [syncingMealie, setSyncingMealie] = useState(false);
  const [mealieSyncError, setMealieSyncError] = useState(false);
  // Turning the setting off (here or from another device) drops a stale sync error.
  useEffect(() => {
    if (settings.mealieRecipes !== true) setMealieSyncError(false);
  }, [settings.mealieRecipes]);

  // The master notifications state is this device's push subscription
  useEffect(() => {
    if (!pushSupported) return;
    let cancelled = false;
    getPushSubscription().then(sub => {
      if (!cancelled) setPushEnabled(!!sub);
    });
    return () => { cancelled = true; };
  }, [pushSupported]);

  const [pushTestMessage, setPushTestMessage] = useState<string | null>(null);

  const handleTestPush = async () => {
    setPushTestMessage(null);
    try {
      const { sent, results } = await sendTestPushNotification();
      if (sent === 0) {
        setPushTestMessage('No registered devices for your account — toggle notifications off and on again.');
        return;
      }
      const failures = results.filter(r => r.error || (r.status ?? 0) >= 400);
      if (failures.length === 0) {
        setPushTestMessage(`Sent to ${sent} device${sent === 1 ? '' : 's'} — check your notifications.`);
      } else {
        setPushTestMessage(
          `Sent ${sent - failures.length}/${sent}. Failed: ` +
          failures.map(f => `${f.endpoint} (${f.error || `HTTP ${f.status}`})`).join(', ')
        );
      }
    } catch {
      setPushTestMessage('Test request failed — are you online?');
    }
  };

  const handleTogglePush = async () => {
    if (pushBusy) return;
    setPushBusy(true);
    setPushError(null);
    try {
      if (pushEnabled) {
        await disablePush();
        setPushEnabled(false);
      } else {
        const result = await enablePush();
        if (result === 'enabled') {
          setPushEnabled(true);
        } else if (result === 'denied') {
          setPushError('Notifications are blocked for this app. Allow them in your browser or system settings, then try again.');
        } else {
          setPushError('Could not enable notifications on this device.');
        }
      }
    } finally {
      setPushBusy(false);
    }
  };

  // Load cache status on mount
  useEffect(() => {
    const loadCacheStatus = async () => {
      if (isOnline) {
        try {
          const status = await getCalendarCacheStatus();
          setCacheStatus(status);
        } catch (error) {
          console.error('Failed to load cache status:', error);
        }
      } else {
        // When offline, get the timestamp from local IndexedDB cache
        try {
          const timestamp = await getCalendarCacheTimestamp();
          if (timestamp) {
            setCacheStatus({
              last_refresh: new Date(timestamp).toISOString(),
              cache_start: null,
              cache_end: null,
              is_refreshing: false,
            });
          }
        } catch (error) {
          console.error('Failed to load local cache timestamp:', error);
        }
      }
    };
    loadCacheStatus();
  }, [isOnline]);

  const loadHiddenEvents = useCallback(async () => {
    setHiddenLoading(true);
    setHiddenError(null);

    // 1. Load from cache immediately
    try {
      const localHidden = await getLocalHiddenEvents();
      if (localHidden.length > 0) {
        setHiddenEvents(localHidden);
        setHiddenLoading(false);
      }
    } catch { /* cache failed — continue to API */ }

    // 2. If online, fetch from API in background
    if (isOnline) {
      try {
        const remoteHidden = await getHiddenCalendarEvents();
        setHiddenEvents(remoteHidden);
        await clearLocalHiddenEvents();
        await saveLocalHiddenEvents(remoteHidden);
      } catch { /* API failed — keep cached data */ }
    }

    setHiddenLoading(false);
  }, [isOnline]);

  useEffect(() => {
    loadHiddenEvents();
  }, [loadHiddenEvents]);

  useEffect(() => {
    const handleRealtime = (event: Event) => {
      const detail = (event as CustomEvent).detail as { type?: string; payload?: any } | undefined;
      if (!detail?.type) return;
      if (detail.type === 'calendar.hidden') {
        const payload = detail.payload as {
          hidden_id?: string;
          event_uid?: string;
          calendar_name?: string;
          title?: string;
          start_time?: string;
          end_time?: string | null;
          all_day?: boolean;
        };
        const hiddenId = payload?.hidden_id;
        const title = payload?.title;
        const startTime = payload?.start_time;
        if (!hiddenId || !startTime || !title) return;
        setHiddenEvents(prev => {
          if (prev.some(event => event.id === hiddenId)) return prev;
          return [
            {
              id: hiddenId,
              event_uid: payload.event_uid || '',
              event_date: startTime.split('T')[0],
              calendar_name: payload.calendar_name || '',
              title,
              start_time: startTime,
              end_time: payload.end_time ?? null,
              all_day: Boolean(payload.all_day),
            },
            ...prev,
          ];
        });
        saveLocalHiddenEvent({
          id: hiddenId,
          event_uid: payload.event_uid || '',
          event_date: startTime.split('T')[0],
          calendar_name: payload.calendar_name || '',
          title,
          start_time: startTime,
          end_time: payload.end_time ?? null,
          all_day: Boolean(payload.all_day),
        });
      }
      if (detail.type === 'calendar.unhidden') {
        const payload = detail.payload as { hidden_id?: string };
        if (!payload?.hidden_id) return;
        setHiddenEvents(prev => prev.filter(event => event.id !== payload.hidden_id));
        deleteLocalHiddenEvent(payload.hidden_id);
      }
    };

    window.addEventListener('meal-planner-realtime', handleRealtime as EventListener);
    return () => {
      window.removeEventListener('meal-planner-realtime', handleRealtime as EventListener);
    };
  }, []);

  useEffect(() => {
    const handleHiddenUpdated = () => {
      loadHiddenEvents();
    };
    window.addEventListener('meal-planner-hidden-updated', handleHiddenUpdated as EventListener);
    return () => {
      window.removeEventListener('meal-planner-hidden-updated', handleHiddenUpdated as EventListener);
    };
  }, [loadHiddenEvents]);

  // Poll for status while refreshing
  useEffect(() => {
    if (!isRefreshing) return;

    const interval = setInterval(async () => {
      try {
        const status = await getCalendarCacheStatus();
        setCacheStatus(status);
        if (!status.is_refreshing) {
          setIsRefreshing(false);
          setRefreshMessage('Calendar refreshed!');
          setTimeout(() => setRefreshMessage(null), 3000);
        }
      } catch (e) {
        console.error('Failed to poll cache status:', e);
      }
    }, 2000);

    return () => clearInterval(interval);
  }, [isRefreshing]);

  const handleRefresh = async () => {
    setIsRefreshing(true);
    setRefreshMessage(null);
    try {
      await refreshCalendarCache();
    } catch (e) {
      console.error('Failed to trigger refresh:', e);
      setIsRefreshing(false);
      setRefreshMessage('Failed to refresh');
    }
  };

  const handleUnhide = async (hiddenId: string) => {
    try {
      if (!isOnline) {
        const hiddenEvent = hiddenEvents.find(event => event.id === hiddenId);
        const eventDate = hiddenEvent?.event_date || new Date().toISOString().split('T')[0];
        setHiddenEvents(prev => prev.filter(event => event.id !== hiddenId));
        await deleteLocalHiddenEvent(hiddenId);
        const pending = await getPendingChanges();
        const pendingHide = pending.find(change =>
          change.type === 'calendar-hide'
          && (change.payload as { tempId?: string }).tempId === hiddenId
        );
        if (pendingHide?.id) {
          await removePendingChange(pendingHide.id);
        } else {
          await queueChange('calendar-unhide', eventDate, { hiddenId });
        }
        window.dispatchEvent(new CustomEvent('meal-planner-hidden-updated', {
          detail: {
            date: eventDate,
            end_time: hiddenEvent?.end_time,
            all_day: hiddenEvent?.all_day,
          },
        }));
        return;
      }
      const hiddenEvent = hiddenEvents.find(event => event.id === hiddenId);
      await unhideCalendarEvent(hiddenId);
      setHiddenEvents(prev => prev.filter(event => event.id !== hiddenId));
      await deleteLocalHiddenEvent(hiddenId);
      window.dispatchEvent(new CustomEvent('meal-planner-hidden-updated', {
        detail: {
          date: hiddenEvent?.event_date,
          end_time: hiddenEvent?.end_time,
          all_day: hiddenEvent?.all_day,
        },
      }));
    } catch (error) {
      console.error('Failed to unhide event:', error);
      setHiddenError('Failed to unhide event');
    }
  };

  const clampScale = (value: number) => Math.min(1.5, Math.max(0.75, value));

  return (
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4" onClick={onClose}>
      <div
        className="glass rounded-lg max-w-sm w-full max-h-[90vh] overflow-y-auto"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between px-4 py-3 border-b border-gray-200 dark:border-gray-700">
          <h2 className="text-lg font-semibold text-gray-900 dark:text-gray-100">Settings</h2>
          <button
            onClick={onClose}
            className="p-1 text-gray-400 hover:text-gray-600 dark:hover:text-gray-200"
          >
            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>

        {/* Content */}
        <div className="p-4">
          <SettingsSection title="Features">
{/* Feature toggles */}
          <div className="space-y-3">
            <p className="text-sm text-gray-500 dark:text-gray-400">
              Choose which tabs appear in the app. At least one always stays
              on; with a single tab enabled the bottom bar is hidden. Data for
              hidden tabs keeps syncing in the background.
            </p>
            {(() => {
              type FeatureKey = 'featureMeals' | 'featurePantry' | 'featureGrocery' | 'featureTravel' | 'featureLists' | 'featureImport';
              const features: { key: FeatureKey; label: string; description: string }[] = [
                { key: 'featureMeals', label: 'Meals', description: 'Weekly meal planning calendar' },
                { key: 'featurePantry', label: 'Pantry', description: 'Pantry inventory' },
                { key: 'featureGrocery', label: 'Grocery', description: 'Shared grocery list' },
                { key: 'featureTravel', label: 'Lists', description: 'Shareable checklists with tags' },
                { key: 'featureLists', label: 'Tasks', description: 'Recency-tracked task groups' },
                ...(recipeImportAvailable ? [{ key: 'featureImport' as const, label: 'Import', description: 'Import recipes from photos into Mealie' }] : []),
              ];
              return features.map(({ key, label, description }) => {
                const enabledCount = features.filter(f => featureEnabled(settings, f.key)).length;
                const isOn = featureEnabled(settings, key);
                const isLastOn = isOn && enabledCount <= 1;
                return (
                  <NotifyToggle
                    key={key}
                    label={label}
                    description={isLastOn ? 'At least one tab must stay enabled' : description}
                    checked={isOn}
                    disabled={isLastOn}
                    onChange={() => onUpdate({ [key]: !isOn })}
                  />
                );
              });
            })()}
            {mealieAvailable && (
              <>
                <NotifyToggle
                  label="Mealie recipes"
                  description="Link meals to Mealie recipes and add their ingredients to the grocery list"
                  checked={settings.mealieRecipes === true}
                  onChange={() => onUpdate({ mealieRecipes: settings.mealieRecipes !== true })}
                />
                {settings.mealieRecipes === true && onSyncMealie && (
                  <button
                    type="button"
                    disabled={syncingMealie}
                    onClick={async () => {
                      setSyncingMealie(true);
                      setMealieSyncError(false);
                      try { setMealieSyncError(!(await onSyncMealie())); } finally { setSyncingMealie(false); }
                    }}
                    className="text-sm text-blue-600 dark:text-blue-400 disabled:opacity-50"
                  >
                    {syncingMealie ? 'Syncing...' : 'Sync recipes now'}
                  </button>
                )}
                {settings.mealieRecipes === true && mealieSyncError && (
                  <p role="alert" className="text-sm text-red-600 dark:text-red-400">Could not sync recipes</p>
                )}
                {settings.mealieRecipes === true && (
                  <RecipeAppSettings name={settings.recipeAppName} link={settings.recipeAppLink} onUpdate={onUpdate} />
                )}
              </>
            )}
          </div>
          </SettingsSection>
          <SettingsSection title="Appearance">
{/* Dark Mode Toggle */}
          <label className="flex items-center justify-between gap-3 cursor-pointer">
            <div className="flex-1 min-w-0">
              <span className="text-gray-900 dark:text-gray-100 font-medium">Dark Mode</span>
              <p className="text-sm text-gray-500 dark:text-gray-400">
                Use dark theme for the interface
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={isDark}
              onClick={onToggleDarkMode}
              className={`
                shrink-0 relative inline-flex h-6 w-11 items-center rounded-full transition-colors
                ${isDark ? 'bg-blue-500' : 'bg-gray-300 dark:bg-gray-600'}
              `}
            >
              <span
                className={`
                  inline-block h-4 w-4 transform rounded-full bg-white transition-transform
                  ${isDark ? 'translate-x-6' : 'translate-x-1'}
                `}
              />
            </button>
          </label>

{/* Compact View Toggle */}
          <label className="flex items-center justify-between gap-3 cursor-pointer">
            <div className="flex-1 min-w-0">
              <span className="text-gray-900 dark:text-gray-100 font-medium">Compact View</span>
              <p className="text-sm text-gray-500 dark:text-gray-400">
                Fit a full week on screen with condensed cards
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={settings.compactView}
              onClick={() => onUpdate({ compactView: !settings.compactView })}
              className={`
                shrink-0 relative inline-flex h-6 w-11 items-center rounded-full transition-colors
                ${settings.compactView ? 'bg-blue-500' : 'bg-gray-300 dark:bg-gray-600'}
              `}
            >
              <span
                className={`
                  inline-block h-4 w-4 transform rounded-full bg-white transition-transform
                  ${settings.compactView ? 'translate-x-6' : 'translate-x-1'}
                `}
              />
            </button>
          </label>

{/* Text Scaling */}
          <div className="space-y-3">
            <div>
              <div className="flex items-center justify-between">
                <span className="text-gray-900 dark:text-gray-100 font-medium">Text size (standard view)</span>
                <span className="text-sm text-gray-500 dark:text-gray-400">{Math.round(settings.textScaleStandard * 100)}%</span>
              </div>
              <input
                type="range"
                min="0.85"
                max="1.3"
                step="0.05"
                value={settings.textScaleStandard}
                onChange={(e) => onUpdate({ textScaleStandard: clampScale(Number(e.target.value)) })}
                className="mt-2 w-full"
              />
            </div>
            <div>
              <div className="flex items-center justify-between">
                <span className="text-gray-900 dark:text-gray-100 font-medium">Text size (compact view)</span>
                <span className="text-sm text-gray-500 dark:text-gray-400">{Math.round(settings.textScaleCompact * 100)}%</span>
              </div>
              <input
                type="range"
                min="0.85"
                max="1.3"
                step="0.05"
                value={settings.textScaleCompact}
                onChange={(e) => onUpdate({ textScaleCompact: clampScale(Number(e.target.value)) })}
                className="mt-2 w-full"
              />
            </div>
          </div>

{/* Edit Highlight Color */}
          <div>
            <span className="text-gray-900 dark:text-gray-100 font-medium">Edit highlight</span>
            <p className="text-sm text-gray-500 dark:text-gray-400">Color marking the item or day being edited</p>
            <div className="flex gap-2 mt-1.5">
              {[
                { value: 'emerald', bg: 'bg-emerald-500' },
                { value: 'amber', bg: 'bg-amber-500' },
                { value: 'purple', bg: 'bg-purple-500' },
                { value: 'pink', bg: 'bg-pink-500' },
                { value: 'red', bg: 'bg-red-500' },
                { value: 'blue', bg: 'bg-blue-500' },
              ].map(({ value, bg }) => (
                <button
                  key={value}
                  type="button"
                  aria-label={`${value} edit highlight color`}
                  onClick={() => onUpdate({ editHighlightColor: value })}
                  className={`w-7 h-7 rounded-full ${bg} transition-all ${
                    settings.editHighlightColor === value
                      ? 'ring-2 ring-offset-2 ring-gray-900 dark:ring-white dark:ring-offset-gray-800 scale-110'
                      : 'opacity-60 hover:opacity-100'
                  }`}
                />
              ))}
            </div>
          </div>
          </SettingsSection>
          <SettingsSection title="Meals">
{/* Meal Ideas Toggle */}
          <label className="flex items-center justify-between gap-3 cursor-pointer">
            <div className="flex-1 min-w-0">
              <span className="text-gray-900 dark:text-gray-100 font-medium">Show Future Meals</span>
              <p className="text-sm text-gray-500 dark:text-gray-400">
                Keep a list of meals to schedule later
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={settings.showMealIdeas}
              onClick={() => onUpdate({ showMealIdeas: !settings.showMealIdeas })}
              className={`
                shrink-0 relative inline-flex h-6 w-11 items-center rounded-full transition-colors
                ${settings.showMealIdeas ? 'bg-blue-500' : 'bg-gray-300 dark:bg-gray-600'}
              `}
            >
              <span
                className={`
                  inline-block h-4 w-4 transform rounded-full bg-white transition-transform
                  ${settings.showMealIdeas ? 'translate-x-6' : 'translate-x-1'}
                `}
              />
            </button>
          </label>

{/* Itemized Column Toggle */}
          <label className="flex items-center justify-between gap-3 cursor-pointer">
            <div className="flex-1 min-w-0">
              <span className="text-gray-900 dark:text-gray-100 font-medium">Show Itemized Column</span>
              <p className="text-sm text-gray-500 dark:text-gray-400">
                Show checkboxes to mark meals as added to shopping list
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={settings.showItemizedColumn}
              onClick={() => onUpdate({ showItemizedColumn: !settings.showItemizedColumn })}
              className={`
                shrink-0 relative inline-flex h-6 w-11 items-center rounded-full transition-colors
                ${settings.showItemizedColumn ? 'bg-blue-500' : 'bg-gray-300 dark:bg-gray-600'}
              `}
            >
              <span
                className={`
                  inline-block h-4 w-4 transform rounded-full bg-white transition-transform
                  ${settings.showItemizedColumn ? 'translate-x-6' : 'translate-x-1'}
                `}
              />
            </button>
          </label>
          </SettingsSection>
          <SettingsSection title="Calendar">
{/* Calendar Sync Section */}
          <div>
            <div className="flex items-center justify-between mb-2">
              <span className="text-gray-900 dark:text-gray-100 font-medium">Calendar Sync</span>
              <button
                onClick={handleRefresh}
                disabled={isRefreshing || cacheStatus?.is_refreshing}
                className="flex items-center gap-1.5 px-3 py-1.5 text-sm font-medium text-blue-600 dark:text-blue-400 bg-blue-50 dark:bg-blue-900/30 rounded-lg hover:bg-blue-100 dark:hover:bg-blue-900/50 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
              >
                {isRefreshing || cacheStatus?.is_refreshing ? (
                  <>
                    <svg className="w-4 h-4 animate-spin" fill="none" viewBox="0 0 24 24">
                      <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                      <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
                    </svg>
                    Refreshing...
                  </>
                ) : (
                  <>
                    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
                    </svg>
                    Refresh Now
                  </>
                )}
              </button>
            </div>
            <p className="text-sm text-gray-500 dark:text-gray-400">
              Last updated: {formatRelativeTime(cacheStatus?.last_refresh ?? null)}
            </p>
            {refreshMessage && (
              <p className="text-sm text-green-600 dark:text-green-400 mt-1">
                {refreshMessage}
              </p>
            )}
          </div>

{/* Calendar Event Color */}
          <div>
            <span className="text-gray-900 dark:text-gray-100 font-medium">Event color</span>
            <p className="text-sm text-gray-500 dark:text-gray-400">Color for calendar events</p>
            <div className="flex gap-2 mt-1.5">
              {[
                { value: 'amber', bg: 'bg-amber-500' },
                { value: 'blue', bg: 'bg-blue-500' },
                { value: 'green', bg: 'bg-green-500' },
                { value: 'purple', bg: 'bg-purple-500' },
                { value: 'red', bg: 'bg-red-500' },
                { value: 'pink', bg: 'bg-pink-500' },
              ].map(({ value, bg }) => (
                <button
                  key={value}
                  type="button"
                  aria-label={`${value} event color`}
                  onClick={() => onUpdate({ calendarColor: value })}
                  className={`w-7 h-7 rounded-full ${bg} transition-all ${
                    settings.calendarColor === value
                      ? 'ring-2 ring-offset-2 ring-gray-900 dark:ring-white dark:ring-offset-gray-800 scale-110'
                      : 'opacity-60 hover:opacity-100'
                  }`}
                />
              ))}
            </div>
          </div>

{/* US Holidays */}
          <div>
            <label className="flex items-center justify-between gap-3 cursor-pointer">
              <div className="flex-1 min-w-0">
                <span className="text-gray-900 dark:text-gray-100 font-medium">US Holidays</span>
                <p className="text-sm text-gray-500 dark:text-gray-400">
                  Show US holidays on the calendar
                </p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={settings.showHolidays}
                onClick={() => onUpdate({ showHolidays: !settings.showHolidays })}
                className={`
                  shrink-0 relative inline-flex h-6 w-11 items-center rounded-full transition-colors
                  ${settings.showHolidays ? 'bg-blue-500' : 'bg-gray-300 dark:bg-gray-600'}
                `}
              >
                <span
                  className={`
                    inline-block h-4 w-4 transform rounded-full bg-white transition-transform
                    ${settings.showHolidays ? 'translate-x-6' : 'translate-x-1'}
                  `}
                />
              </button>
            </label>

            {/* Holiday Color Picker */}
            {settings.showHolidays && (
              <div className="mt-3">
                <span className="text-sm text-gray-700 dark:text-gray-300">Holiday color</span>
                <div className="flex gap-2 mt-1.5">
                  {[
                    { value: 'red', bg: 'bg-red-500' },
                    { value: 'blue', bg: 'bg-blue-500' },
                    { value: 'green', bg: 'bg-green-500' },
                    { value: 'purple', bg: 'bg-purple-500' },
                    { value: 'pink', bg: 'bg-pink-500' },
                    { value: 'amber', bg: 'bg-amber-500' },
                  ].map(({ value, bg }) => (
                    <button
                      key={value}
                      type="button"
                      aria-label={`${value} holiday color`}
                      onClick={() => onUpdate({ holidayColor: value })}
                      className={`w-7 h-7 rounded-full ${bg} transition-all ${
                        settings.holidayColor === value
                          ? 'ring-2 ring-offset-2 ring-gray-900 dark:ring-white dark:ring-offset-gray-800 scale-110'
                          : 'opacity-60 hover:opacity-100'
                      }`}
                    />
                  ))}
                </div>
              </div>
            )}
          </div>

{/* Hidden Events */}
          <div className="space-y-3">
            {/* Show All Events Toggle */}
            <label className="flex items-center justify-between gap-3 cursor-pointer">
              <div className="flex-1 min-w-0">
                <span className="text-gray-900 dark:text-gray-100 font-medium">Show All Events</span>
                <p className="text-sm text-gray-500 dark:text-gray-400">
                  Show hidden events on the calendar
                </p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={settings.showAllEvents}
                onClick={() => onUpdate({ showAllEvents: !settings.showAllEvents })}
                className={`
                  shrink-0 relative inline-flex h-6 w-11 items-center rounded-full transition-colors
                  ${settings.showAllEvents ? 'bg-blue-500' : 'bg-gray-300 dark:bg-gray-600'}
                `}
              >
                <span
                  className={`
                    inline-block h-4 w-4 transform rounded-full bg-white transition-transform
                    ${settings.showAllEvents ? 'translate-x-6' : 'translate-x-1'}
                  `}
                />
              </button>
            </label>

            <div className="flex items-center justify-between">
              <span className="text-gray-900 dark:text-gray-100 font-medium">Hidden events</span>
              <span className="text-sm text-gray-500 dark:text-gray-400">{hiddenEvents.length}</span>
            </div>
            {hiddenLoading ? (
              <p className="text-sm text-gray-500 dark:text-gray-400">Loading hidden events…</p>
            ) : hiddenEvents.length === 0 ? (
              <p className="text-sm text-gray-500 dark:text-gray-400">No hidden events.</p>
            ) : (
              <div className="space-y-2">
                {hiddenEvents.map(event => (
                  <div key={event.id} className="flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-sm text-gray-900 dark:text-gray-100 truncate">{event.title}</p>
                      <p className="text-xs text-gray-500 dark:text-gray-400">
                        {new Date(event.start_time).toLocaleString()}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleUnhide(event.id)}
                      className="text-sm text-blue-600 dark:text-blue-400 hover:text-blue-700"
                    >
                      Unhide
                    </button>
                  </div>
                ))}
              </div>
            )}
            {hiddenError && (
              <p className="text-sm text-red-500">{hiddenError}</p>
            )}
          </div>
          </SettingsSection>
          <SettingsSection title="Notifications">
{/* Notifications */}
          <div className="space-y-3">
            <p className="text-sm text-gray-500 dark:text-gray-400">
              Notifications are off until you turn them on. First enable them on
              this device, then pick what to hear about below — those choices
              also control what appears under the bell icon, and they follow
              your account to every device. Individual Lists can be muted from
              the list's own menu.
            </p>
            <NotifyToggle
              label="Enable on this device"
              description={pushSupported
                ? 'Push notifications on this device'
                : 'Not supported in this browser (on iOS, add the app to your Home Screen)'}
              checked={pushEnabled}
              disabled={!pushSupported || pushBusy}
              onChange={handleTogglePush}
            />
            {pushError && (
              <p className="text-sm text-red-500">{pushError}</p>
            )}
            {pushSupported && pushEnabled && (
              <div className="pl-3 border-l-2 border-gray-200 dark:border-gray-700 space-y-3">
                <NotifyToggle
                  label="Meal edits"
                  description="When someone else updates the meal plan"
                  checked={settings.notifyMealEdits}
                  onChange={() => onUpdate({ notifyMealEdits: !settings.notifyMealEdits })}
                />
                <NotifyToggle
                  label="Pantry edits"
                  description="When someone else updates the pantry"
                  checked={settings.notifyPantryEdits}
                  onChange={() => onUpdate({ notifyPantryEdits: !settings.notifyPantryEdits })}
                />
                <NotifyToggle
                  label="Grocery list edits"
                  description="When someone else updates the grocery list"
                  checked={settings.notifyGroceryEdits}
                  onChange={() => onUpdate({ notifyGroceryEdits: !settings.notifyGroceryEdits })}
                />
                {/* notifyTravelEdits backs the Lists tab; notifyListEdits /
                    notifyListsDue back the Tasks tab (keys kept for compat). */}
                <NotifyToggle
                  label="List edits"
                  description="When someone updates a list shared with you (mute individual lists from their menus)"
                  checked={settings.notifyTravelEdits}
                  onChange={() => onUpdate({ notifyTravelEdits: !settings.notifyTravelEdits })}
                />
                {recipeImportAvailable && (
                  <NotifyToggle
                    label="Recipe imports"
                    description="When a recipe import finishes or fails"
                    checked={settings.notifyRecipeImport !== false}
                    onChange={() => onUpdate({ notifyRecipeImport: settings.notifyRecipeImport === false })}
                  />
                )}
                <NotifyToggle
                  label="Task edits"
                  description="When someone updates a task group shared with you (mute individual groups from their menus)"
                  checked={settings.notifyListEdits}
                  onChange={() => onUpdate({ notifyListEdits: !settings.notifyListEdits })}
                />
                <NotifyToggle
                  label="Task reminders"
                  description="When a tracked task is due (mute individual groups or tasks from their menus)"
                  checked={settings.notifyListsDue}
                  onChange={() => onUpdate({ notifyListsDue: !settings.notifyListsDue })}
                />
                <div className="pl-3 border-l-2 border-gray-200 dark:border-gray-700 space-y-3">
                  <NotifyToggle
                    label="Daily summary"
                    description={!settings.notifyListsDue
                      ? 'Requires Task reminders'
                      : 'One notification with everything due, instead of alerts through the day'}
                    checked={settings.notifyListsDue && settings.notifyListsDueDigest}
                    disabled={!settings.notifyListsDue}
                    onChange={() => onUpdate({
                      notifyListsDueDigest: !settings.notifyListsDueDigest,
                      // Record the device timezone so the server can honor local time
                      notifyTimeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || '',
                    })}
                  />
                  {settings.notifyListsDue && settings.notifyListsDueDigest && (
                    <label className="flex items-center justify-between gap-3">
                      <div className="flex-1 min-w-0">
                        <span className="text-sm font-medium text-gray-900 dark:text-gray-100">Summary time</span>
                        <p className="text-xs text-gray-500 dark:text-gray-400">Local time for the daily notification</p>
                      </div>
                      <input
                        type="time"
                        value={settings.notifyListsDueDigestTime}
                        onChange={(e) => onUpdate({
                          notifyListsDueDigestTime: e.target.value || '08:00',
                          notifyTimeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || '',
                        })}
                        className="px-2 py-1 rounded-lg border border-gray-200 dark:border-gray-700 bg-white/70 dark:bg-gray-800/70 text-sm text-gray-900 dark:text-gray-100"
                      />
                    </label>
                  )}
                  <NotifyToggle
                    label="Repeat daily"
                    description={!settings.notifyListsDue
                      ? 'Requires Task reminders'
                      : settings.notifyListsDueDigest
                        ? 'Included in the daily summary'
                        : 'Remind again each day (max once per 24h) while a task stays due'}
                    checked={settings.notifyListsDue && !settings.notifyListsDueDigest && settings.notifyListsDueRepeat}
                    disabled={!settings.notifyListsDue || settings.notifyListsDueDigest}
                    onChange={() => onUpdate({ notifyListsDueRepeat: !settings.notifyListsDueRepeat })}
                  />
                </div>
                <div>
                  <button
                    type="button"
                    onClick={handleTestPush}
                    className="px-3 py-1.5 text-sm font-medium text-blue-600 dark:text-blue-400 bg-blue-50 dark:bg-blue-900/30 rounded-lg hover:bg-blue-100 dark:hover:bg-blue-900/50 transition-colors"
                  >
                    Send test notification
                  </button>
                  {pushTestMessage && (
                    <p className="text-sm text-gray-500 dark:text-gray-400 mt-1.5">{pushTestMessage}</p>
                  )}
                </div>
              </div>
            )}
          </div>
          </SettingsSection>
{/* Recipe Keeper — omitted entirely when the backend has no credentials
    configured (a household without the integration has nothing to see
    here); recipeKeeperStatus is null until the first poll lands too. */}
          {recipeKeeperStatus?.enabled && onRecipeKeeperStatusChange && (
            <SettingsSection title={recipeKeeperStatus.paused ? 'Recipe Keeper — Paused' : 'Recipe Keeper'}>
              <RecipeKeeperSettings status={recipeKeeperStatus} onStatusChange={onRecipeKeeperStatusChange} onRefresh={onRefreshRecipeKeeperStatus} />
            </SettingsSection>
          )}
{/* Pending Changes */}
          {pendingCount != null && pendingCount > 0 && onClearPendingChanges && (
            <div className="pt-2">
              <div className="flex items-center justify-between">
                <div>
                  <span className="text-gray-900 dark:text-gray-100 font-medium">Pending Changes</span>
                  <p className="text-sm text-gray-500 dark:text-gray-400">
                    {pendingCount} change{pendingCount === 1 ? '' : 's'} waiting to sync
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  {onFetchPendingChanges && (
                    <button
                      type="button"
                      onClick={async () => {
                        if (showPendingList) {
                          setShowPendingList(false);
                        } else {
                          const changes = await onFetchPendingChanges();
                          const errors = onGetSyncErrors ? onGetSyncErrors() : new Map<number, string>();
                          let enriched: EnrichedPendingChange[];
                          try {
                            enriched = await enrichPendingChanges(changes);
                          } catch {
                            enriched = changes.map(c => ({
                              ...c,
                              operation: typeLabels[c.type] || c.type,
                              detail: '',
                            }));
                          }
                          enriched = enriched.map(c => ({
                            ...c,
                            error: c.id != null ? errors.get(c.id) : undefined,
                          }));
                          setPendingChanges(enriched);
                          setShowPendingList(true);
                        }
                      }}
                      className="px-3 py-1.5 text-sm font-medium text-blue-600 dark:text-blue-400 bg-blue-50 dark:bg-blue-900/30 rounded-lg hover:bg-blue-100 dark:hover:bg-blue-900/50 transition-colors"
                    >
                      {showPendingList ? 'Hide' : 'View'}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      onClearPendingChanges();
                      setShowPendingList(false);
                      setPendingChanges([]);
                    }}
                    className="px-3 py-1.5 text-sm font-medium text-red-600 dark:text-red-400 bg-red-50 dark:bg-red-900/30 rounded-lg hover:bg-red-100 dark:hover:bg-red-900/50 transition-colors"
                  >
                    Clear All
                  </button>
                </div>
              </div>
              {showPendingList && pendingChanges.length > 0 && onSkipPendingChange && (
                <div className="mt-3 space-y-2">
                  {pendingChanges.map(change => (
                      <div key={change.id} className={`flex items-center justify-between gap-2 py-1.5 px-2 rounded-lg ${change.error ? 'bg-red-50 dark:bg-red-900/20' : 'bg-gray-50 dark:bg-gray-700/50'}`}>
                        <div className="min-w-0">
                          <p className="text-sm text-gray-900 dark:text-gray-100">{change.operation}</p>
                          {change.detail && (
                            <p className="text-xs text-gray-500 dark:text-gray-400 truncate">{change.detail}</p>
                          )}
                          {change.error && (
                            <p className="text-xs text-red-600 dark:text-red-400 mt-0.5">{change.error}</p>
                          )}
                        </div>
                        <button
                          type="button"
                          onClick={async () => {
                            if (change.id != null) {
                              await onSkipPendingChange(change.id);
                              setPendingChanges(prev => prev.filter(c => c.id !== change.id));
                            }
                          }}
                          className="shrink-0 px-2 py-1 text-xs font-medium text-orange-600 dark:text-orange-400 bg-orange-50 dark:bg-orange-900/30 rounded-sm hover:bg-orange-100 dark:hover:bg-orange-900/50 transition-colors"
                        >
                          Skip
                        </button>
                      </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Account */}
        {onLogout && <PasswordSetter />}
        {onLogout && (
          <div className="px-4 py-3 border-t border-gray-200 dark:border-gray-700 flex items-center justify-between gap-3">
            <span className="text-sm text-gray-500 dark:text-gray-400 truncate">
              Signed in{accountName ? ` as ${accountName}` : ''}
            </span>
            <button
              onClick={onLogout}
              className="text-sm font-medium text-red-600 dark:text-red-400 hover:text-red-700 shrink-0"
            >
              Log out
            </button>
          </div>
        )}

        {/* Footer */}
        <div className="px-4 py-3 border-t border-gray-200 dark:border-gray-700">
          <button
            onClick={onClose}
            className="w-full py-2 bg-blue-500 text-white font-medium rounded-lg hover:bg-blue-600 transition-colors"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
}
