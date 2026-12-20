import { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { GrocerySection, GroceryItem, ItemDefaultEntry } from '../types';
import {
  getGroceryList,
  replaceGroceryList as replaceGroceryListAPI,
  toggleGroceryItem as toggleGroceryItemAPI,
  addGroceryItem as addGroceryItemAPI,
  deleteGroceryItem as deleteGroceryItemAPI,
  editGroceryItem as editGroceryItemAPI,
  clearGroceryItems as clearGroceryItemsAPI,
  reorderGrocerySections as reorderGrocerySectionsAPI,
  reorderGroceryItems as reorderGroceryItemsAPI,
  reorderGroceryItemsGlobal as reorderGroceryItemsGlobalAPI,
  renameGrocerySection as renameGrocerySectionAPI,
  moveGroceryItem as moveGroceryItemAPI,
  deleteGrocerySection as deleteGrocerySectionAPI,
  createGrocerySection as createGrocerySectionAPI,
  deleteItemDefault as deleteItemDefaultAPI,
  putItemDefault as putItemDefaultAPI,
  toggleItemized as toggleItemizedAPI,
  setItemizeAttribution as setItemizeAttributionAPI,
  type ItemizeResult,
} from '../api/client';
import {
  saveLocalGrocerySections,
  saveLocalGroceryItems,
  getLocalGrocerySections,
  getLocalGroceryItems,
  saveLocalGroceryItem,
  deleteLocalGroceryItem,
  queueChange,
  generateTempId,
  saveTempIdMapping,
  putLocalItemDefault,
  deleteLocalItemDefault,
  getLocalItemDefaults,
  renameLocalItemDefaultSection,
} from '../db';
import { useOnlineStatus } from './useOnlineStatus';
import { useUndo } from '../contexts/UndoContext';
import { ParsedGrocerySection } from '../utils/groceryParser';
import { toTitleCase } from '../utils/titleCase';
import { useIdRemap } from './useIdRemap';

interface GrocerySSEPayload {
  action: string;
  sectionId?: string;
  item?: GroceryItem;
  itemId?: string;
  fromSectionId?: string;
  toSectionId?: string;
  section?: GrocerySection;
  sections?: GrocerySection[] | { id: string; position: number }[];
  items?: { id: string; position?: number; global_position?: number }[];
  name?: string;
}

const GROCERY_STORAGE_KEY = 'meal-planner-grocery';

// Remembered defaults for an item name (lowercase) — used to auto-populate
// the store and quick-add section for previously-used items. Defined in
// types.ts (the Lists tab uses the same shape for tags); re-exported here for
// existing importers.
export type { ItemDefaultEntry };

function saveGroceryToLocalStorage(sections: GrocerySection[]) {
  try {
    localStorage.setItem(GROCERY_STORAGE_KEY, JSON.stringify(sections));
  } catch { /* storage full — best effort */ }
}

function loadGroceryFromLocalStorage(): GrocerySection[] {
  try {
    const raw = localStorage.getItem(GROCERY_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed;
  } catch {
    return [];
  }
}

// Track whether the initial API fetch has happened this session.
// Survives component remounts (tab switches) — subsequent mounts
// just load from the local cache that SSE keeps warm.
// Set true after first API fetch or by App.tsx fetchAllData.
// When true, hook mounts skip API and load from cache only.
let grocerySessionLoaded = false;
export function resetGrocerySessionLoaded() { grocerySessionLoaded = false; }
export function markGrocerySessionLoaded() { grocerySessionLoaded = true; }

// Module-level setter refs — survive across unmount/remount so undo closures
// from a previous mount can update the current mount's state
let _liveSectionsDispatch: React.Dispatch<React.SetStateAction<GrocerySection[]>> | null = null;
let _liveIdbDefaultsDispatch: React.Dispatch<React.SetStateAction<Map<string, ItemDefaultEntry>>> | null = null;

export function useGroceryList() {
  const [sections, _setSections] = useState<GrocerySection[]>([]);
  _liveSectionsDispatch = _setSections;
  const setSections = useCallback<typeof _setSections>(
    (action) => _liveSectionsDispatch?.(action), []
  );
  const [loading, setLoading] = useState(true);
  const isOnline = useOnlineStatus();
  const { pushAction } = useUndo();

  // Item defaults cache for offline store/section auto-populate
  const [idbDefaults, _setIdbDefaults] = useState<Map<string, ItemDefaultEntry>>(new Map());
  _liveIdbDefaultsDispatch = _setIdbDefaults;
  const setIdbDefaults = useCallback<typeof _setIdbDefaults>(
    (action) => _liveIdbDefaultsDispatch?.(action), []
  );
  useEffect(() => {
    const load = () => {
      getLocalItemDefaults().then(defaults => {
        const map = new Map<string, ItemDefaultEntry>();
        for (const d of defaults) map.set(d.item_name, { storeId: d.store_id, sectionName: d.section_name ?? null });
        setIdbDefaults(map);
      }).catch(() => {});
    };
    load();
    window.addEventListener('pending-changes-synced', load);
    return () => window.removeEventListener('pending-changes-synced', load);
  }, []);

  // Merged map: IDB defaults + current list items. List items take priority
  // per-field: their section name always wins; their store wins when set,
  // otherwise the IDB store is retained.
  const itemDefaultsMap = useMemo(() => {
    const map = new Map<string, ItemDefaultEntry>();
    for (const [name, entry] of idbDefaults) map.set(name, { ...entry });
    for (const section of sections) {
      for (const item of section.items) {
        const key = item.name.toLowerCase();
        const existing = map.get(key);
        map.set(key, {
          storeId: item.store_id ?? existing?.storeId ?? null,
          sectionName: section.name,
        });
      }
    }
    return map;
  }, [idbDefaults, sections]);

  // Broadcast unchecked item count for the bottom nav badge
  // and keep localStorage and IndexedDB in sync for reliable offline access
  useEffect(() => {
    const count = sections.reduce((sum, s) => sum + s.items.filter(i => !i.checked).length, 0);
    window.dispatchEvent(new CustomEvent('grocery-count-changed', { detail: count }));
    if (sections.length > 0) {
      saveGroceryToLocalStorage(sections);
      void Promise.resolve(saveLocalGrocerySections(sections.map(s => ({ id: s.id, name: s.name, position: s.position })))).catch(() => {});
      void Promise.resolve(saveLocalGroceryItems(sections.flatMap(s => s.items.map(i => ({
        id: i.id, section_id: i.section_id, name: i.name,
        quantity: i.quantity, checked: i.checked, position: i.position, global_position: i.global_position, store_id: i.store_id, updated_at: i.updated_at,
        recipes: i.recipes ?? [],
      }))))).catch(() => {});
    }
  }, [sections]);

  // When delete+undo re-creates an item, it gets a new server ID.
  // resolveId follows the remap chain; remapId flattens all intermediate IDs.
  const { resolveId, resolveIdAsync, remapId } = useIdRemap();

  // Version counter: incremented on every optimistic update.
  // loadGroceryList checks this before applying fetched data to avoid
  // overwriting newer optimistic state with a stale server response.
  const optimisticVersionRef = useRef(0);
  // Tracks in-flight mutation API calls. While > 0, realtime-triggered
  // refetches are deferred to prevent stale server data from overwriting
  // optimistic state.
  const pendingMutationsRef = useRef(0);
  const deferredLoadRef = useRef(false);

  // Assemble GrocerySection[] from separate IndexedDB tables, falling back to localStorage
  const loadFromLocal = async (): Promise<GrocerySection[]> => {
    try {
      const localSections = await getLocalGrocerySections();
      const localItems = await getLocalGroceryItems();
      if (localSections.length > 0) {
        return localSections.map(s => ({
          ...s,
          items: localItems
            .filter(i => i.section_id === s.id)
            .sort((a, b) => (a.checked === b.checked ? a.position - b.position : a.checked ? 1 : -1))
            .map(i => ({ ...i, global_position: i.global_position ?? 0 })),
        }));
      }
    } catch { /* IndexedDB failed */ }
    return loadGroceryFromLocalStorage();
  };

  // Use a ref so loadGroceryList doesn't depend on isOnline directly.
  // This prevents the load function from being recreated (and re-triggered)
  // when going online→offline, which would overwrite in-memory optimistic state.
  const isOnlineRef = useRef(isOnline);
  isOnlineRef.current = isOnline;

  // Latest sections — lets callbacks read fresh state when callers chain
  // mutations across awaits (e.g. createSection then moveItem) where the
  // closed-over `sections` would be stale.
  //
  // IMPORTANT: the render-time assignment below is NOT synchronously visible
  // between two awaits in the same async function. Any mutation that calls
  // setSections and needs that new state visible to code later in the same
  // async chain MUST also assign sectionsRef.current immediately after
  // setSections (createSection, moveItem and editItem do this).
  const sectionsRef = useRef(sections);
  sectionsRef.current = sections;

  // Load grocery list (cache-first: show cached data immediately, fetch API only if cache empty)
  // skipApi: true to force cache-only (used by deferred load, pending-changes-synced calls it without skipApi to get fresh data)
  const loadGroceryList = useCallback(async (skipApi = false) => {
    const fetchVersion = optimisticVersionRef.current;

    // 1. Load from cache immediately
    try {
      const localData = await loadFromLocal();
      if (optimisticVersionRef.current !== fetchVersion) return;
      if (localData.length > 0) {
        setSections(localData);
        setLoading(false);
      }
    } catch { /* cache failed — continue to API */ }

    // 2. If online, fetch from API
    // skipApi=true on mount when sessionLoaded (SSE keeps cache warm, no refetch on tab switch)
    if (!skipApi && isOnlineRef.current) {
      try {
        const data = await getGroceryList();
        if (optimisticVersionRef.current !== fetchVersion) return;
        setSections(data);
        saveGroceryToLocalStorage(data);
        await saveLocalGrocerySections(data.map(s => ({ id: s.id, name: s.name, position: s.position })));
        const allItems = data.flatMap(s => s.items);
        await saveLocalGroceryItems(allItems.map(i => ({
          id: i.id,
          section_id: i.section_id,
          name: i.name,
          quantity: i.quantity,
          checked: i.checked,
          position: i.position,
          global_position: i.global_position,
          store_id: i.store_id,
          updated_at: i.updated_at,
          recipes: i.recipes ?? [],
        })));
        grocerySessionLoaded = true;
      } catch { /* API failed — keep cached data */ }
    }

    setLoading(false);
  }, []);

  // Keep a stable ref to loadGroceryList for use in mutation settle callbacks
  const loadGroceryListRef = useRef(loadGroceryList);
  loadGroceryListRef.current = loadGroceryList;

  const settleMutation = useCallback(() => {
    pendingMutationsRef.current--;
    if (pendingMutationsRef.current === 0 && deferredLoadRef.current) {
      deferredLoadRef.current = false;
      loadGroceryListRef.current();
    }
  }, []);

  const applyRealtimeEvent = useCallback((payload: GrocerySSEPayload) => {
    if (!payload?.action) {
      loadGroceryListRef.current();
      return;
    }
    const { action } = payload;
    switch (action) {
      case 'item-added':
        if (payload.sectionId && payload.item) {
          setSections(prev => prev.map(s => {
            if (s.id !== payload.sectionId) return s;
            if (s.items.some(i => i.id === payload.item!.id)) return s;
            return { ...s, items: [...s.items, payload.item!] };
          }));
        }
        break;
      case 'item-updated':
        if (payload.sectionId && payload.item) {
          setSections(prev => prev.map(s => {
            if (s.id !== payload.sectionId) return s;
            return { ...s, items: s.items.map(i => i.id === payload.item!.id ? payload.item! : i) };
          }));
        }
        break;
      case 'item-deleted':
        if (payload.sectionId && payload.itemId) {
          setSections(prev => prev.map(s => {
            if (s.id !== payload.sectionId) return s;
            return { ...s, items: s.items.filter(i => i.id !== payload.itemId) };
          }));
        }
        break;
      case 'item-moved':
        if (payload.fromSectionId && payload.toSectionId && payload.item) {
          setSections(prev => prev.map(s => {
            if (s.id === payload.fromSectionId) {
              return { ...s, items: s.items.filter(i => i.id !== payload.item!.id) };
            }
            if (s.id === payload.toSectionId) {
              if (s.items.some(i => i.id === payload.item!.id)) return s;
              const items = [...s.items, payload.item!].sort((a, b) => a.position - b.position);
              return { ...s, items };
            }
            return s;
          }));
        }
        break;
      case 'section-added':
        if (payload.section) {
          setSections(prev => {
            if (prev.some(s => s.id === payload.section!.id)) return prev;
            return [...prev, payload.section!].sort((a, b) => a.position - b.position);
          });
        }
        break;
      case 'section-renamed':
        if (payload.sectionId && payload.name) {
          setSections(prev => prev.map(s =>
            s.id === payload.sectionId ? { ...s, name: payload.name! } : s
          ));
        }
        break;
      case 'section-deleted':
        if (payload.sectionId) {
          setSections(prev => prev.filter(s => s.id !== payload.sectionId));
        }
        break;
      case 'section-reordered':
        if (payload.sections) {
          const posMap = new Map((payload.sections as { id: string; position: number }[]).map(s => [s.id, s.position]));
          setSections(prev => prev.map(s => {
            const pos = posMap.get(s.id);
            return pos !== undefined ? { ...s, position: pos } : s;
          }).sort((a, b) => a.position - b.position));
        }
        break;
      case 'items-reordered':
        if (payload.sectionId && payload.items) {
          const posMap = new Map(payload.items.map(i => [i.id, i.position]));
          setSections(prev => prev.map(s => {
            if (s.id !== payload.sectionId) return s;
            return { ...s, items: s.items.map(i => {
              const pos = posMap.get(i.id);
              return pos !== undefined ? { ...i, position: pos } : i;
            }).sort((a, b) => a.position - b.position) };
          }));
        }
        break;
      case 'items-reordered-global':
        if (payload.items) {
          const gposMap = new Map(payload.items.map(i => [i.id, i.global_position]));
          setSections(prev => prev.map(s => ({
            ...s,
            items: s.items.map(i => {
              const gpos = gposMap.get(i.id);
              return gpos !== undefined ? { ...i, global_position: gpos } : i;
            }),
          })));
        }
        break;
      case 'cleared-checked':
        setSections(prev => {
          const updated = prev.map(s => ({ ...s, items: s.items.filter(i => !i.checked) }));
          return updated.filter(s => s.items.length > 0);
        });
        break;
      case 'cleared-all':
        setSections([]);
        break;
      case 'replaced':
        if (payload.sections) {
          setSections(payload.sections as GrocerySection[]);
        }
        break;
    }
  }, []);

  // Helper: replace list on server and apply the response (which has new server IDs)
  const replaceAndApply = async (payload: { name: string; items: { name: string; quantity: string | null; checked: boolean; store_id: string | null }[] }[]) => {
    const result = await replaceGroceryListAPI(payload);
    optimisticVersionRef.current++;
    setSections(result);
    await saveLocalGrocerySections(result.map(s => ({ id: s.id, name: s.name, position: s.position })));
    await saveLocalGroceryItems(result.flatMap(s => s.items.map(i => ({
      id: i.id, section_id: i.section_id, name: i.name,
      quantity: i.quantity, checked: i.checked, position: i.position, global_position: i.global_position, store_id: i.store_id, updated_at: i.updated_at,
    }))));
  };

  useEffect(() => {
    loadGroceryList(grocerySessionLoaded);
  }, [loadGroceryList]);

  // Listen for realtime updates
  useEffect(() => {
    const handler = (e: Event) => {
      const { detail } = e as CustomEvent;
      if (detail?.type === 'grocery.updated') {
        if (pendingMutationsRef.current > 0) {
          deferredLoadRef.current = true;
          return;
        }
        applyRealtimeEvent(detail.payload as GrocerySSEPayload);
      }
    };
    window.addEventListener('meal-planner-realtime', handler);
    return () => window.removeEventListener('meal-planner-realtime', handler);
  }, [applyRealtimeEvent]);

  // Refetch after offline sync completes to pick up other devices' changes
  useEffect(() => {
    const handler = () => loadGroceryList();
    window.addEventListener('pending-changes-synced', handler);
    return () => window.removeEventListener('pending-changes-synced', handler);
  }, [loadGroceryList]);


  // Merge parsed grocery items into existing list
  const mergeList = useCallback(async (parsed: ParsedGrocerySection[]) => {
    const prevSections = sections;

    // Build merged sections: match by name (case-insensitive), append new items
    const mergedSections: GrocerySection[] = [...sections.map(s => ({
      ...s,
      items: [...s.items],
    }))];

    // Optimistic global (cross-section) order for new items — appended after
    // existing ones. The replace API reassigns these server-side on sync.
    let nextGlobal = mergedSections.flatMap(s => s.items).reduce(
      (m, i) => Math.max(m, i.global_position ?? 0), -1) + 1;

    for (const parsedSection of parsed) {
      const existingIndex = mergedSections.findIndex(
        s => s.name.toLowerCase() === parsedSection.name.toLowerCase()
      );

      // Helper: find store_id from any existing item with matching name
      const lookupStoreId = (name: string): string | null => {
        const match = mergedSections.flatMap(s => s.items).find(
          i => i.name.toLowerCase() === name.toLowerCase() && i.store_id
        );
        return match?.store_id ?? null;
      };

      if (existingIndex >= 0) {
        // Merge items into existing section — dedup by name
        const existing = mergedSections[existingIndex];
        let maxPos = existing.items.length > 0
          ? Math.max(...existing.items.map(i => i.position)) + 1
          : 0;
        const updatedItems = [...existing.items];

        for (const item of parsedSection.items) {
          const trimmedName = toTitleCase(item.name);
          const existingItem = updatedItems.find(
            i => !i.checked && i.name.toLowerCase() === trimmedName.toLowerCase()
          );
          if (existingItem) {
            // Dedup: merge quantities
            const existingQty = parseInt(existingItem.quantity || '1') || 1;
            const addingQty = parseInt(item.quantity || '1') || 1;
            existingItem.quantity = String(existingQty + addingQty);
          } else {
            updatedItems.push({
              id: generateTempId(),
              section_id: existing.id,
              name: trimmedName,
              quantity: item.quantity,
              checked: false,
              position: maxPos++,
              global_position: nextGlobal++,
              store_id: lookupStoreId(trimmedName),
              updated_at: new Date().toISOString(),
            });
          }
        }
        mergedSections[existingIndex] = { ...existing, items: updatedItems };
      } else {
        // Create new section — still dedup within the parsed items and look up stores
        const sectionId = generateTempId();
        const dedupedItems: GroceryItem[] = [];
        let pos = 0;
        for (const item of parsedSection.items) {
          const trimmedName = toTitleCase(item.name);
          const existingItem = dedupedItems.find(
            i => i.name.toLowerCase() === trimmedName.toLowerCase()
          );
          if (existingItem) {
            const existingQty = parseInt(existingItem.quantity || '1') || 1;
            const addingQty = parseInt(item.quantity || '1') || 1;
            existingItem.quantity = String(existingQty + addingQty);
          } else {
            dedupedItems.push({
              id: generateTempId(),
              section_id: sectionId,
              name: trimmedName,
              quantity: item.quantity,
              checked: false,
              position: pos++,
              global_position: nextGlobal++,
              store_id: lookupStoreId(trimmedName),
              updated_at: new Date().toISOString(),
            });
          }
        }
        mergedSections.push({
          id: sectionId,
          name: toTitleCase(parsedSection.name),
          position: mergedSections.length,
          items: dedupedItems,
        });
      }
    }

    optimisticVersionRef.current++;
    setSections(mergedSections);

    // Save locally
    await saveLocalGrocerySections(mergedSections.map(s => ({ id: s.id, name: s.name, position: s.position })));
    await saveLocalGroceryItems(mergedSections.flatMap(s => s.items.map(i => ({
      id: i.id, section_id: i.section_id, name: i.name,
      quantity: i.quantity, checked: i.checked, position: i.position, global_position: i.global_position, store_id: i.store_id, updated_at: i.updated_at,
    }))));

    // Sync — replace the full list on the server with the merged result
    const mergedPayload = mergedSections.map(s => ({
      name: s.name,
      items: s.items.map(i => ({ name: i.name, quantity: i.quantity, checked: i.checked, store_id: i.store_id })),
    }));

    if (isOnline) {
      pendingMutationsRef.current++;
      try {
        const result = await replaceGroceryListAPI(mergedPayload);
        optimisticVersionRef.current++;
        setSections(result);
        await saveLocalGrocerySections(result.map(s => ({ id: s.id, name: s.name, position: s.position })));
        await saveLocalGroceryItems(result.flatMap(s => s.items.map(i => ({
          id: i.id, section_id: i.section_id, name: i.name,
          quantity: i.quantity, checked: i.checked, position: i.position, global_position: i.global_position, store_id: i.store_id, updated_at: i.updated_at,
        }))));
      } catch {
        await queueChange('grocery-replace', '', { sections: mergedPayload });
      } finally { settleMutation(); }
    } else {
      await queueChange('grocery-replace', '', { sections: mergedPayload });
    }

    pushAction({
      type: 'merge-grocery-list',
      undo: async () => {
        optimisticVersionRef.current++;
        pendingMutationsRef.current++;
        setSections(prevSections);
        await saveLocalGrocerySections(prevSections.map(s => ({ id: s.id, name: s.name, position: s.position })));
        await saveLocalGroceryItems(prevSections.flatMap(s => s.items.map(i => ({
          id: i.id, section_id: i.section_id, name: i.name,
          quantity: i.quantity, checked: i.checked, position: i.position, global_position: i.global_position, store_id: i.store_id, updated_at: i.updated_at,
        }))));
        if (isOnlineRef.current) {
          try {
            const payload = prevSections.map(s => ({
              name: s.name,
              items: s.items.map(i => ({ name: i.name, quantity: i.quantity, checked: i.checked, store_id: i.store_id })),
            }));
            await replaceGroceryListAPI(payload);
          } catch {
            const payload = prevSections.map(s => ({
              name: s.name,
              items: s.items.map(i => ({ name: i.name, quantity: i.quantity, checked: i.checked, store_id: i.store_id })),
            }));
            await queueChange('grocery-replace', '', { sections: payload });
          }
        } else {
          const payload = prevSections.map(s => ({
            name: s.name,
            items: s.items.map(i => ({ name: i.name, quantity: i.quantity, checked: i.checked, store_id: i.store_id })),
          }));
          await queueChange('grocery-replace', '', { sections: payload });
        }
        settleMutation();
      },
      redo: async () => {
        optimisticVersionRef.current++;
        pendingMutationsRef.current++;
        setSections(mergedSections);
        await saveLocalGrocerySections(mergedSections.map(s => ({ id: s.id, name: s.name, position: s.position })));
        await saveLocalGroceryItems(mergedSections.flatMap(s => s.items.map(i => ({
          id: i.id, section_id: i.section_id, name: i.name, quantity: i.quantity, checked: i.checked, position: i.position, global_position: i.global_position, store_id: i.store_id, updated_at: i.updated_at,
        }))));
        if (isOnlineRef.current) {
          try { await replaceGroceryListAPI(mergedPayload); } catch {
            await queueChange('grocery-replace', '', { sections: mergedPayload });
          }
        } else {
          await queueChange('grocery-replace', '', { sections: mergedPayload });
        }
        settleMutation();
      },
    });
  }, [sections, isOnline, pushAction]);

  // Toggle item checked
  const toggleItem = useCallback(async (itemId: string, checked: boolean) => {
    const checkedAt = new Date().toISOString();

    optimisticVersionRef.current++;
    setSections(prev => prev.map(s => ({
      ...s,
      items: s.items.map(i => i.id === itemId ? { ...i, checked, updated_at: checkedAt } : i)
        .sort((a, b) => (a.checked === b.checked ? a.position - b.position : a.checked ? 1 : -1)),
    })));

    // Update local
    const allItems = sections.flatMap(s => s.items);
    const item = allItems.find(i => i.id === itemId);
    if (item) {
      await saveLocalGroceryItem({
        id: item.id, section_id: item.section_id, name: item.name,
        quantity: item.quantity, checked, position: item.position, store_id: item.store_id, updated_at: checkedAt,
      });
    }

    if (isOnline) {
      pendingMutationsRef.current++;
      try {
        const realId = await resolveIdAsync(itemId);
        await toggleGroceryItemAPI(realId, checked);
      } catch {
        await queueChange('grocery-check', '', { id: itemId, checked });
      } finally { settleMutation(); }
    } else {
      await queueChange('grocery-check', '', { id: itemId, checked });
    }

    pushAction({
      type: 'check-grocery-item',
      highlight: () => [resolveId(itemId)],
      undo: async () => {
        optimisticVersionRef.current++;
        pendingMutationsRef.current++;
        // Toggle back the specific item (not full snapshot restore — avoids multi-user conflicts)
        setSections(prev => prev.map(s => ({
          ...s,
          items: s.items.map(i => i.id === itemId ? { ...i, checked: !checked, updated_at: item?.updated_at ?? checkedAt } : i)
            .sort((a, b) => (a.checked === b.checked ? a.position - b.position : a.checked ? 1 : -1)),
        })));
        if (item) {
          await saveLocalGroceryItem({
            id: item.id, section_id: item.section_id, name: item.name,
            quantity: item.quantity, checked: !checked, position: item.position, store_id: item.store_id, updated_at: item.updated_at,
          });
        }
        if (isOnlineRef.current) {
          try { await toggleGroceryItemAPI(itemId, !checked); } catch {
            await queueChange('grocery-check', '', { id: itemId, checked: !checked });
          }
        } else {
          await queueChange('grocery-check', '', { id: itemId, checked: !checked });
        }
        settleMutation();
      },
      redo: async () => {
        optimisticVersionRef.current++;
        pendingMutationsRef.current++;
        setSections(prev => prev.map(s => ({
          ...s,
          items: s.items.map(i => i.id === itemId ? { ...i, checked, updated_at: checkedAt } : i)
            .sort((a, b) => (a.checked === b.checked ? a.position - b.position : a.checked ? 1 : -1)),
        })));
        if (item) {
          await saveLocalGroceryItem({
            id: item.id, section_id: item.section_id, name: item.name,
            quantity: item.quantity, checked, position: item.position, store_id: item.store_id, updated_at: checkedAt,
          });
        }
        if (isOnlineRef.current) {
          try { await toggleGroceryItemAPI(itemId, checked); } catch {
            await queueChange('grocery-check', '', { id: itemId, checked });
          }
        } else {
          await queueChange('grocery-check', '', { id: itemId, checked });
        }
        settleMutation();
      },
    });
  }, [sections, isOnline, pushAction]);

  // Add item to a section (merges with existing duplicate if found)
  const addItem = useCallback(async (sectionId: string, name: string, quantity: string | null = null, storeId?: string | null): Promise<string | null> => {
    const section = sections.find(s => s.id === sectionId);
    if (!section) return null;

    const trimmedName = toTitleCase(name.trim());

    // Check for existing unchecked item with same name (case-insensitive)
    const existingItem = section.items.find(
      i => !i.checked && i.name.toLowerCase() === trimmedName.toLowerCase()
    );

    if (existingItem) {
      // Merge: add quantities together
      const existingQty = parseInt(existingItem.quantity || '1') || 1;
      const addingQty = parseInt(quantity || '1') || 1;
      const mergedQty = String(existingQty + addingQty);

      // Delegate to editItem logic inline
      const prevQuantity = existingItem.quantity;
      optimisticVersionRef.current++;
      setSections(prev => prev.map(s => ({
        ...s,
        items: s.items.map(i => i.id === existingItem.id ? { ...i, quantity: mergedQty } : i),
      })));

      await saveLocalGroceryItem({
        id: existingItem.id, section_id: existingItem.section_id, name: existingItem.name,
        quantity: mergedQty, checked: existingItem.checked, position: existingItem.position,
        store_id: existingItem.store_id, updated_at: new Date().toISOString(),
      });

      if (isOnline) {
        pendingMutationsRef.current++;
        try { await editGroceryItemAPI(existingItem.id, { quantity: mergedQty }); } catch {
          await queueChange('grocery-edit', '', { id: existingItem.id, quantity: mergedQty });
        } finally { settleMutation(); }
      } else {
        await queueChange('grocery-edit', '', { id: existingItem.id, quantity: mergedQty });
      }

      pushAction({
        type: 'merge-grocery-item',
        highlight: () => [resolveId(existingItem.id)],
        undo: async () => {
          optimisticVersionRef.current++;
          pendingMutationsRef.current++;
          setSections(prev => prev.map(s => ({
            ...s,
            items: s.items.map(i => i.id === existingItem.id ? { ...i, quantity: prevQuantity } : i),
          })));
          await saveLocalGroceryItem({
            id: existingItem.id, section_id: existingItem.section_id, name: existingItem.name,
            quantity: prevQuantity, checked: existingItem.checked, position: existingItem.position,
            store_id: existingItem.store_id, updated_at: new Date().toISOString(),
          });
          if (isOnlineRef.current) {
            try { await editGroceryItemAPI(existingItem.id, { quantity: prevQuantity }); } catch {
              await queueChange('grocery-edit', '', { id: existingItem.id, quantity: prevQuantity });
            }
          } else {
            await queueChange('grocery-edit', '', { id: existingItem.id, quantity: prevQuantity });
          }
          settleMutation();
        },
        redo: async () => {
          optimisticVersionRef.current++;
          pendingMutationsRef.current++;
          setSections(prev => prev.map(s => ({
            ...s,
            items: s.items.map(i => i.id === existingItem.id ? { ...i, quantity: mergedQty } : i),
          })));
          if (isOnlineRef.current) {
            try { await editGroceryItemAPI(existingItem.id, { quantity: mergedQty }); } catch {
              await queueChange('grocery-edit', '', { id: existingItem.id, quantity: mergedQty });
            }
          } else {
            await queueChange('grocery-edit', '', { id: existingItem.id, quantity: mergedQty });
          }
          settleMutation();
        },
      });
      return existingItem.id;
    }

    const tempId = generateTempId();
    const maxPos = section.items.length > 0 ? Math.max(...section.items.map(i => i.position)) + 1 : 0;
    // Append to the end of the cross-section flat order too.
    const allItems = sections.flatMap(s => s.items);
    const maxGlobal = allItems.length > 0 ? Math.max(...allItems.map(i => i.global_position ?? 0)) + 1 : 0;
    // Use explicit storeId if provided, otherwise look up from existing items with same name
    const resolvedStoreId = storeId !== undefined ? storeId : (
      allItems.find(
        i => i.name.toLowerCase() === trimmedName.toLowerCase() && i.store_id
      )?.store_id ?? null
    );
    const newItem: GroceryItem = {
      id: tempId,
      section_id: sectionId,
      name: trimmedName,
      quantity,
      checked: false,
      position: maxPos,
      global_position: maxGlobal,
      store_id: resolvedStoreId,
      updated_at: new Date().toISOString(),
    };

    optimisticVersionRef.current++;
    setSections(prev => prev.map(s => s.id === sectionId
      ? { ...s, items: [...s.items.filter(i => !i.checked), newItem, ...s.items.filter(i => i.checked)] }
      : s
    ));

    await saveLocalGroceryItem({
      id: newItem.id, section_id: newItem.section_id, name: newItem.name,
      quantity: newItem.quantity, checked: false, position: newItem.position, store_id: newItem.store_id, updated_at: newItem.updated_at,
    });

    if (isOnline) {
      pendingMutationsRef.current++;
      try {
        const realSectionId = await resolveIdAsync(sectionId);
        const created = await addGroceryItemAPI(realSectionId, trimmedName, quantity, resolvedStoreId);
        // Update temp item with server response (real ID, auto-populated store_id)
        if (created.store_id || created.id !== tempId) {
          optimisticVersionRef.current++;
          setSections(prev => prev.map(s => s.id === sectionId
            ? { ...s, items: s.items.map(i => i.id === tempId ? { ...i, id: created.id, store_id: created.store_id, global_position: created.global_position } : i) }
            : s
          ));
          await saveTempIdMapping(tempId, created.id);
          newItem.id = created.id;
          newItem.store_id = created.store_id;
          newItem.global_position = created.global_position;
          await saveLocalGroceryItem({
            id: created.id, section_id: sectionId, name: trimmedName,
            quantity, checked: false, position: newItem.position, global_position: created.global_position, store_id: created.store_id, updated_at: created.updated_at,
          });
          await deleteLocalGroceryItem(tempId);
        }
        // Update local item default cache with server's auto-populated store
        // and the target section (server writes the section default itself)
        putLocalItemDefault(trimmedName.toLowerCase(), {
          ...(created.store_id ? { storeId: created.store_id } : {}),
          sectionName: section.name,
        }).catch(() => {});
      } catch {
        await queueChange('grocery-add', '', { id: tempId, sectionId, name: trimmedName, quantity, store_id: resolvedStoreId });
        putLocalItemDefault(trimmedName.toLowerCase(), {
          ...(resolvedStoreId ? { storeId: resolvedStoreId } : {}),
          sectionName: section.name,
        }).catch(() => {});
      } finally { settleMutation(); }
    } else {
      await queueChange('grocery-add', '', { id: tempId, sectionId, name: trimmedName, quantity, store_id: resolvedStoreId });
      // Warm the local default cache so autofill works offline immediately.
      // The server-side row is written by the queued grocery-add on sync.
      putLocalItemDefault(trimmedName.toLowerCase(), {
        ...(resolvedStoreId ? { storeId: resolvedStoreId } : {}),
        sectionName: section.name,
      }).catch(() => {});
    }

    pushAction({
      type: 'add-grocery-item',
      highlight: () => [resolveId(newItem.id)],
      undo: async () => {
        // Resolve through ID remap chain — the item may have been recreated
        // with a new server ID (e.g., add → delete → undo delete → undo add)
        const currentId = resolveId(newItem.id);
        optimisticVersionRef.current++;
        pendingMutationsRef.current++;
        setSections(prev => prev.map(s => s.id === sectionId
          ? { ...s, items: s.items.filter(i => i.id !== currentId) }
          : s
        ));
        await deleteLocalGroceryItem(currentId);
        if (isOnlineRef.current) {
          try { await deleteGroceryItemAPI(currentId); } catch {
            await queueChange('grocery-delete', '', { id: currentId });
          }
        } else {
          await queueChange('grocery-delete', '', { id: currentId });
        }
        settleMutation();
      },
      redo: async () => {
        optimisticVersionRef.current++;
        pendingMutationsRef.current++;
        setSections(prev => prev.map(s => s.id === sectionId
          ? { ...s, items: [...s.items.filter(i => !i.checked), newItem, ...s.items.filter(i => i.checked)] }
          : s
        ));
        await saveLocalGroceryItem({
          id: newItem.id, section_id: newItem.section_id, name: newItem.name,
          quantity: newItem.quantity, checked: false, position: newItem.position, store_id: newItem.store_id, updated_at: newItem.updated_at,
        });
        if (isOnlineRef.current) {
          try {
            const created = await addGroceryItemAPI(sectionId, trimmedName, quantity, resolvedStoreId);
            if (created.id !== newItem.id) {
              optimisticVersionRef.current++;
              setSections(prev => prev.map(s => s.id === sectionId
                ? { ...s, items: s.items.map(i => i.id === newItem.id ? { ...i, id: created.id, store_id: created.store_id } : i) }
                : s
              ));
              const oldId = newItem.id;
              remapId(oldId, created.id);
              await saveTempIdMapping(oldId, created.id);
              newItem.id = created.id;
              newItem.store_id = created.store_id;
              await deleteLocalGroceryItem(oldId);
              await saveLocalGroceryItem({
                id: created.id, section_id: sectionId, name: trimmedName,
                quantity, checked: false, position: newItem.position, store_id: created.store_id, updated_at: created.updated_at,
              });
            }
          } catch {
            await queueChange('grocery-add', '', { id: newItem.id, sectionId, name: trimmedName, quantity, store_id: resolvedStoreId });
          }
        } else {
          await queueChange('grocery-add', '', { id: newItem.id, sectionId, name: trimmedName, quantity, store_id: resolvedStoreId });
        }
        settleMutation();
      },
    });
    // The real id once the server has answered; the temp one offline.
    return newItem.id;
  }, [sections, isOnline, pushAction]);

  // Delete an item — uses targeted POST/DELETE for undo/redo (not PUT)
  // to avoid multi-user conflicts where PUT would overwrite other users' changes.
  const deleteItem = useCallback(async (itemId: string) => {
    const item = sections.flatMap(s => s.items).find(i => i.id === itemId);
    if (!item) return;

    // Capture the deleted item's details and position for undo re-creation
    const deletedItem = { ...item };
    const deletedItemRef = { id: item.id };
    const section = sections.find(s => s.id === item.section_id);
    const originalIndex = section ? section.items.findIndex(i => i.id === itemId) : -1;

    // Push undo action BEFORE API call so undo is available immediately
    pushAction({
      type: 'delete-grocery-item',
      highlight: () => [resolveId(deletedItemRef.id)],
      undo: async () => {
        // Re-add the specific item via POST (not PUT) — doesn't affect other users' items
        const prevId = deletedItemRef.id;
        optimisticVersionRef.current++;
        pendingMutationsRef.current++;
        const tempId = generateTempId();
        const restoredItem: GroceryItem = { ...deletedItem, id: tempId };
        setSections(prev => prev.map(s => {
          if (s.id !== deletedItem.section_id) return s;
          const items = [...s.items];
          const insertAt = Math.min(originalIndex, items.length);
          items.splice(insertAt, 0, restoredItem);
          return { ...s, items };
        }));
        await saveLocalGroceryItem({
          id: tempId, section_id: deletedItem.section_id, name: deletedItem.name,
          quantity: deletedItem.quantity, checked: deletedItem.checked, position: deletedItem.position,
          store_id: deletedItem.store_id, updated_at: new Date().toISOString(),
        });
        if (isOnlineRef.current) {
          try {
            const created = await addGroceryItemAPI(deletedItem.section_id, deletedItem.name, deletedItem.quantity, deletedItem.store_id);
            // Apply real ID and capture item order for server reorder
            optimisticVersionRef.current++;
            let sectionItemIds: string[] = [];
            setSections(prev => prev.map(s => {
              if (s.id !== deletedItem.section_id) return s;
              const updated = { ...s, items: s.items.map(i => i.id === tempId ? { ...i, id: created.id } : i) };
              sectionItemIds = updated.items.map(i => i.id);
              return updated;
            }));
            deletedItemRef.id = created.id;
            // Record old→new so older undo entries can find the item
            remapId(prevId, created.id);
            await saveLocalGroceryItem({
              id: created.id, section_id: deletedItem.section_id, name: deletedItem.name,
              quantity: deletedItem.quantity, checked: deletedItem.checked, position: deletedItem.position,
              store_id: created.store_id, updated_at: created.updated_at,
            });
            await deleteLocalGroceryItem(tempId);
            // If it was checked, toggle it
            if (deletedItem.checked) {
              await toggleGroceryItemAPI(created.id, true);
            }
            // Reorder on server to preserve original position (server adds at end)
            if (sectionItemIds.length > 1) {
              try { await reorderGroceryItemsAPI(deletedItem.section_id, sectionItemIds); } catch { /* best effort */ }
            }
          } catch {
            await queueChange('grocery-add', '', { id: tempId, sectionId: deletedItem.section_id, name: deletedItem.name, quantity: deletedItem.quantity, store_id: deletedItem.store_id });
          }
        } else {
          await queueChange('grocery-add', '', { id: tempId, sectionId: deletedItem.section_id, name: deletedItem.name, quantity: deletedItem.quantity, store_id: deletedItem.store_id });
        }
        settleMutation();
      },
      redo: async () => {
        // Delete the specific item via DELETE (not PUT)
        // Resolve through ID remap chain — the item may have been recreated with a new ID
        const currentId = resolveId(deletedItemRef.id);
        optimisticVersionRef.current++;
        pendingMutationsRef.current++;
        setSections(prev => prev.map(s => ({
          ...s,
          items: s.items.filter(i => i.id !== currentId),
        })));
        await deleteLocalGroceryItem(currentId);
        if (isOnlineRef.current) {
          try { await deleteGroceryItemAPI(currentId); } catch {
            await queueChange('grocery-delete', '', { id: currentId });
          }
        } else {
          await queueChange('grocery-delete', '', { id: currentId });
        }
        settleMutation();
      },
    });

    // Optimistic update
    optimisticVersionRef.current++;
    setSections(prev => prev.map(s => ({
      ...s,
      items: s.items.filter(i => i.id !== itemId),
    })));

    await deleteLocalGroceryItem(itemId);

    if (isOnline) {
      pendingMutationsRef.current++;
      try {
        const realId = await resolveIdAsync(itemId);
        await deleteGroceryItemAPI(realId);
      } catch {
        await queueChange('grocery-delete', '', { id: itemId, name: deletedItem.name });
      } finally { settleMutation(); }
    } else {
      await queueChange('grocery-delete', '', { id: itemId, name: deletedItem.name });
    }
  }, [sections, isOnline, pushAction]);

  // Edit an item's name or quantity
  const editItem = useCallback(async (itemId: string, updates: { name?: string; quantity?: string | null; store_id?: string | null }) => {
    const allItems = sections.flatMap(s => s.items);
    const item = allItems.find(i => i.id === itemId);
    if (!item) return;

    // Apply title case to name edits
    if (updates.name !== undefined) {
      updates = { ...updates, name: toTitleCase(updates.name) };
    }

    // If name changed and item has no store, look up store from existing items with the new name
    if (updates.name !== undefined && updates.store_id === undefined && !item.store_id) {
      const match = sections.flatMap(s => s.items).find(
        i => i.name.toLowerCase() === updates.name!.toLowerCase() && i.store_id
      );
      if (match) {
        updates = { ...updates, store_id: match.store_id };
      }
    }

    // Check for duplicate: if name is changing to match another unchecked item in the same section, merge
    const finalName = updates.name ?? item.name;
    const section = sections.find(s => s.id === item.section_id);
    if (section) {
      const duplicate = section.items.find(
        i => i.id !== itemId && !i.checked && i.name.toLowerCase() === finalName.toLowerCase()
      );
      if (duplicate) {
        // Merge: combine quantities into the duplicate, delete the edited item
        const editedQty = parseInt((updates.quantity !== undefined ? updates.quantity : item.quantity) || '1') || 1;
        const dupQty = parseInt(duplicate.quantity || '1') || 1;
        const mergedQty = String(editedQty + dupQty);

        // Capture state for targeted undo (not PUT-based)
        const deletedItem = { ...item };
        const deletedItemRef = { id: item.id };
        const dupOriginalQty = duplicate.quantity;
        const dupId = duplicate.id;

        optimisticVersionRef.current++;
        setSections(prev => prev.map(s => ({
          ...s,
          items: s.items
            .filter(i => i.id !== itemId)
            .map(i => i.id === dupId ? { ...i, quantity: mergedQty } : i),
        })));

        if (isOnline) {
          pendingMutationsRef.current++;
          try {
            // Targeted: update duplicate's qty + delete the edited item
            await editGroceryItemAPI(dupId, { quantity: mergedQty });
            await deleteGroceryItemAPI(itemId);
          } catch {
            await queueChange('grocery-edit', '', { id: dupId, quantity: mergedQty });
            await queueChange('grocery-delete', '', { id: itemId, name: deletedItem.name });
          } finally { settleMutation(); }
        } else {
          await queueChange('grocery-edit', '', { id: dupId, quantity: mergedQty });
          await queueChange('grocery-delete', '', { id: itemId, name: deletedItem.name });
        }

        pushAction({
          type: 'edit-merge-grocery-item',
          highlight: () => [resolveId(dupId), resolveId(deletedItemRef.id)],
          undo: async () => {
            // Targeted undo: restore duplicate's qty + re-add the deleted item
            const currentDupId = resolveId(dupId);
            optimisticVersionRef.current++;
            pendingMutationsRef.current++;
            // Restore duplicate quantity
            setSections(prev => prev.map(s => ({
              ...s,
              items: s.items.map(i => i.id === currentDupId ? { ...i, quantity: dupOriginalQty } : i),
            })));
            // Re-add deleted item
            const tempId = generateTempId();
            const restoredItem: GroceryItem = { ...deletedItem, id: tempId };
            setSections(prev => prev.map(s => s.id === deletedItem.section_id
              ? { ...s, items: [...s.items.filter(i => !i.checked), restoredItem, ...s.items.filter(i => i.checked)] }
              : s
            ));
            await saveLocalGroceryItem({
              id: tempId, section_id: deletedItem.section_id, name: deletedItem.name,
              quantity: deletedItem.quantity, checked: deletedItem.checked, position: deletedItem.position,
              store_id: deletedItem.store_id, updated_at: new Date().toISOString(),
            });
            if (isOnlineRef.current) {
              try {
                await editGroceryItemAPI(currentDupId, { quantity: dupOriginalQty });
                const created = await addGroceryItemAPI(deletedItem.section_id, deletedItem.name, deletedItem.quantity, deletedItem.store_id);
                optimisticVersionRef.current++;
                setSections(prev => prev.map(s => s.id === deletedItem.section_id
                  ? { ...s, items: s.items.map(i => i.id === tempId ? { ...i, id: created.id } : i) }
                  : s
                ));
                deletedItemRef.id = created.id;
                await deleteLocalGroceryItem(tempId);
              } catch {
                await queueChange('grocery-edit', '', { id: currentDupId, quantity: dupOriginalQty });
                await queueChange('grocery-add', '', { id: tempId, sectionId: deletedItem.section_id, name: deletedItem.name, quantity: deletedItem.quantity, store_id: deletedItem.store_id });
              }
            } else {
              await queueChange('grocery-edit', '', { id: currentDupId, quantity: dupOriginalQty });
              await queueChange('grocery-add', '', { id: tempId, sectionId: deletedItem.section_id, name: deletedItem.name, quantity: deletedItem.quantity, store_id: deletedItem.store_id });
            }
            settleMutation();
          },
          redo: async () => {
            // Targeted redo: merge again — resolve through ID remap chain
            const currentId = resolveId(deletedItemRef.id);
            const currentDupId = resolveId(dupId);
            optimisticVersionRef.current++;
            pendingMutationsRef.current++;
            setSections(prev => prev.map(s => ({
              ...s,
              items: s.items
                .filter(i => i.id !== currentId)
                .map(i => i.id === currentDupId ? { ...i, quantity: mergedQty } : i),
            })));
            if (isOnlineRef.current) {
              try {
                await editGroceryItemAPI(currentDupId, { quantity: mergedQty });
                await deleteGroceryItemAPI(currentId);
              } catch {
                await queueChange('grocery-edit', '', { id: currentDupId, quantity: mergedQty });
                await queueChange('grocery-delete', '', { id: currentId });
              }
            } else {
              await queueChange('grocery-edit', '', { id: currentDupId, quantity: mergedQty });
              await queueChange('grocery-delete', '', { id: currentId });
            }
            settleMutation();
          },
        });
        return;
      }
    }

    const prevName = item.name;
    const prevQuantity = item.quantity;
    const prevStoreId = item.store_id;

    optimisticVersionRef.current++;
    // Assigning sectionsRef here is the rule documented where it's declared,
    // not belt-and-braces: the edit row commits a rename and a category
    // change back-to-back, and moveItem builds its whole next state from
    // sectionsRef.current and sets it absolutely. Without this the move read
    // the pre-rename list and wrote the OLD name back — the edit looked lost,
    // while undo (restoring the pre-move state, which also carried the old
    // name) looked like a no-op and redo appeared to "fix" it.
    const edited = (prev: GrocerySection[]) => prev.map(s => ({
      ...s,
      items: s.items.map(i => i.id === itemId ? {
        ...i,
        ...(updates.name !== undefined ? { name: updates.name } : {}),
        ...(updates.quantity !== undefined ? { quantity: updates.quantity } : {}),
        ...(updates.store_id !== undefined ? { store_id: updates.store_id } : {}),
      } : i),
    }));
    sectionsRef.current = edited(sectionsRef.current);
    setSections(edited);

    // Update local
    await saveLocalGroceryItem({
      id: item.id, section_id: item.section_id,
      name: updates.name ?? item.name,
      quantity: updates.quantity !== undefined ? updates.quantity : item.quantity,
      checked: item.checked, position: item.position,
      store_id: updates.store_id !== undefined ? updates.store_id : item.store_id,
      updated_at: new Date().toISOString(),
    });

    if (isOnline) {
      pendingMutationsRef.current++;
      try {
        const realItemId = await resolveIdAsync(itemId);
        const serverItem = await editGroceryItemAPI(realItemId, updates);
        // serverItem is undefined when the server treated this PATCH as
        // already-applied (the row is gone server-side, e.g. deleted by
        // Recipe Keeper) — nothing to reconcile against, and our optimistic
        // local state already reflects the edit.
        if (serverItem) {
          // The server response is authoritative for more than store_id: a
          // quantity decrease with Recipe Keeper enabled routes through
          // ConsumeUnits, which can rewrite the row's own quantity AND its
          // linked recipes (fewer units left means fewer/lighter links) —
          // apply whatever it returns rather than trusting our optimistic
          // guess, which only reflects the plain PATCH we sent.
          const optimisticStoreId = updates.store_id !== undefined ? updates.store_id : item.store_id;
          const optimisticQuantity = updates.quantity !== undefined ? updates.quantity : item.quantity;
          const recipesChanged = JSON.stringify(serverItem.recipes ?? []) !== JSON.stringify(item.recipes ?? []);
          if (serverItem.store_id !== optimisticStoreId || serverItem.quantity !== optimisticQuantity || recipesChanged) {
            optimisticVersionRef.current++;
            setSections(prev => prev.map(s => ({
              ...s,
              items: s.items.map(i => i.id === itemId ? {
                ...i,
                store_id: serverItem.store_id,
                quantity: serverItem.quantity,
                recipes: serverItem.recipes,
              } : i),
            })));
            await saveLocalGroceryItem({
              id: item.id, section_id: item.section_id,
              name: serverItem.name, quantity: serverItem.quantity,
              checked: serverItem.checked, position: item.position,
              store_id: serverItem.store_id, updated_at: serverItem.updated_at,
              recipes: serverItem.recipes ?? [],
            });
          }
          // ConsumeUnits may have moved links onto a checked sibling row
          // this response says nothing about (creating it, even) — that
          // row now exists server-side but no client has been told about
          // it. Every OTHER client learns this from the actionless
          // grocery.updated broadcast's documented full-refetch fallback,
          // but the acting client's own SSE event is self-filtered by
          // source_id (see useRealtime.ts) and never reaches that handler.
          // Refetch directly instead of waiting for a manual refresh.
          if (serverItem.second_row_changed) {
            loadGroceryListRef.current();
          }
        }
        // Update local item default when store changes
        if (updates.store_id !== undefined) {
          const itemName = (updates.name ?? item.name).trim().toLowerCase();
          putLocalItemDefault(itemName, { storeId: updates.store_id }).catch(() => {});
        }
      } catch {
        await queueChange('grocery-edit', '', { id: itemId, ...updates });
      } finally { settleMutation(); }
    } else {
      // Offline: still update local item default for offline auto-populate
      if (updates.store_id !== undefined) {
        const itemName = (updates.name ?? item.name).trim().toLowerCase();
        putLocalItemDefault(itemName, { storeId: updates.store_id }).catch(() => {});
      }
      await queueChange('grocery-edit', '', { id: itemId, ...updates });
    }

    pushAction({
      type: 'edit-grocery-item',
      highlight: () => [resolveId(itemId)],
      undo: async () => {
        const currentId = resolveId(itemId);
        const undoUpdates: { name?: string; quantity?: string | null; store_id?: string | null } = {};
        if (updates.name !== undefined) undoUpdates.name = prevName;
        if (updates.quantity !== undefined) undoUpdates.quantity = prevQuantity;
        if (updates.store_id !== undefined) undoUpdates.store_id = prevStoreId;

        optimisticVersionRef.current++;
        pendingMutationsRef.current++;
        setSections(prev => prev.map(s => ({
          ...s,
          items: s.items.map(i => i.id === currentId ? { ...i, ...undoUpdates } : i),
        })));
        await saveLocalGroceryItem({
          id: currentId, section_id: item.section_id,
          name: undoUpdates.name ?? item.name,
          quantity: undoUpdates.quantity !== undefined ? undoUpdates.quantity : item.quantity,
          checked: item.checked, position: item.position,
          store_id: undoUpdates.store_id !== undefined ? undoUpdates.store_id : item.store_id,
          updated_at: new Date().toISOString(),
        });
        if (isOnlineRef.current) {
          try { await editGroceryItemAPI(currentId, undoUpdates); } catch {
            await queueChange('grocery-edit', '', { id: currentId, ...undoUpdates });
          }
        } else {
          await queueChange('grocery-edit', '', { id: currentId, ...undoUpdates });
        }
        settleMutation();
      },
      redo: async () => {
        const currentId = resolveId(itemId);
        optimisticVersionRef.current++;
        pendingMutationsRef.current++;
        setSections(prev => prev.map(s => ({
          ...s,
          items: s.items.map(i => i.id === currentId ? {
            ...i,
            ...(updates.name !== undefined ? { name: updates.name } : {}),
            ...(updates.quantity !== undefined ? { quantity: updates.quantity } : {}),
            ...(updates.store_id !== undefined ? { store_id: updates.store_id } : {}),
          } : i),
        })));
        await saveLocalGroceryItem({
          id: currentId, section_id: item.section_id,
          name: updates.name ?? item.name,
          quantity: updates.quantity !== undefined ? updates.quantity : item.quantity,
          checked: item.checked, position: item.position,
          store_id: updates.store_id !== undefined ? updates.store_id : item.store_id,
          updated_at: new Date().toISOString(),
        });
        if (isOnlineRef.current) {
          try { await editGroceryItemAPI(currentId, updates); } catch {
            await queueChange('grocery-edit', '', { id: currentId, ...updates });
          }
        } else {
          await queueChange('grocery-edit', '', { id: currentId, ...updates });
        }
        settleMutation();
      },
    });
  }, [sections, isOnline, pushAction]);

  // Clear checked items
  const clearChecked = useCallback(async () => {
    const prevSections = sections;
    const checkedItems = sections.flatMap(s => s.items.filter(i => i.checked));
    if (checkedItems.length === 0) return;

    // Remove checked items, remove empty sections
    const newSections = sections
      .map(s => ({ ...s, items: s.items.filter(i => !i.checked) }))
      .filter(s => s.items.length > 0);

    optimisticVersionRef.current++;
    setSections(newSections);

    // Update local storage
    await saveLocalGrocerySections(newSections.map(s => ({ id: s.id, name: s.name, position: s.position })));
    await saveLocalGroceryItems(newSections.flatMap(s => s.items.map(i => ({
      id: i.id, section_id: i.section_id, name: i.name,
      quantity: i.quantity, checked: i.checked, position: i.position, global_position: i.global_position, store_id: i.store_id, updated_at: i.updated_at,
    }))));

    if (isOnline) {
      pendingMutationsRef.current++;
      try { await clearGroceryItemsAPI('checked'); } catch {
        await queueChange('grocery-clear', '', { mode: 'checked' });
      } finally { settleMutation(); }
    } else {
      await queueChange('grocery-clear', '', { mode: 'checked' });
    }

    const clearCheckedPayload = prevSections.map(s => ({
      name: s.name, items: s.items.map(i => ({ name: i.name, quantity: i.quantity, checked: i.checked, store_id: i.store_id })),
    }));
    pushAction({
      type: 'clear-checked-grocery',
      undo: async () => {
        optimisticVersionRef.current++;
        pendingMutationsRef.current++;
        setSections(prevSections);
        await saveLocalGrocerySections(prevSections.map(s => ({ id: s.id, name: s.name, position: s.position })));
        await saveLocalGroceryItems(prevSections.flatMap(s => s.items.map(i => ({
          id: i.id, section_id: i.section_id, name: i.name, quantity: i.quantity, checked: i.checked, position: i.position, global_position: i.global_position, store_id: i.store_id, updated_at: i.updated_at,
        }))));
        if (isOnlineRef.current) {
          try { await replaceAndApply(clearCheckedPayload); } catch {
            await queueChange('grocery-replace', '', { sections: clearCheckedPayload });
          }
        } else {
          await queueChange('grocery-replace', '', { sections: clearCheckedPayload });
        }
        settleMutation();
      },
      redo: async () => {
        optimisticVersionRef.current++;
        pendingMutationsRef.current++;
        setSections(newSections);
        if (isOnlineRef.current) {
          try { await clearGroceryItemsAPI('checked'); } catch {
            await queueChange('grocery-clear', '', { mode: 'checked' });
          }
        } else {
          await queueChange('grocery-clear', '', { mode: 'checked' });
        }
        settleMutation();
      },
    });
  }, [sections, isOnline, pushAction]);

  // Clear all items
  const clearAll = useCallback(async () => {
    const prevSections = sections;
    if (sections.length === 0) return;

    optimisticVersionRef.current++;
    setSections([]);

    // Clear local storage
    await saveLocalGrocerySections([]);
    await saveLocalGroceryItems([]);

    if (isOnline) {
      pendingMutationsRef.current++;
      try { await clearGroceryItemsAPI('all'); } catch {
        await queueChange('grocery-clear', '', { mode: 'all' });
      } finally { settleMutation(); }
    } else {
      await queueChange('grocery-clear', '', { mode: 'all' });
    }

    const clearAllPayload = prevSections.map(s => ({
      name: s.name, items: s.items.map(i => ({ name: i.name, quantity: i.quantity, checked: i.checked, store_id: i.store_id })),
    }));
    pushAction({
      type: 'clear-all-grocery',
      undo: async () => {
        optimisticVersionRef.current++;
        pendingMutationsRef.current++;
        setSections(prevSections);
        await saveLocalGrocerySections(prevSections.map(s => ({ id: s.id, name: s.name, position: s.position })));
        await saveLocalGroceryItems(prevSections.flatMap(s => s.items.map(i => ({
          id: i.id, section_id: i.section_id, name: i.name, quantity: i.quantity, checked: i.checked, position: i.position, global_position: i.global_position, store_id: i.store_id, updated_at: i.updated_at,
        }))));
        if (isOnlineRef.current) {
          try { await replaceAndApply(clearAllPayload); } catch {
            await queueChange('grocery-replace', '', { sections: clearAllPayload });
          }
        } else {
          await queueChange('grocery-replace', '', { sections: clearAllPayload });
        }
        settleMutation();
      },
      redo: async () => {
        optimisticVersionRef.current++;
        pendingMutationsRef.current++;
        setSections([]);
        if (isOnlineRef.current) {
          try { await clearGroceryItemsAPI('all'); } catch {
            await queueChange('grocery-clear', '', { mode: 'all' });
          }
        } else {
          await queueChange('grocery-clear', '', { mode: 'all' });
        }
        settleMutation();
      },
    });
  }, [sections, isOnline, pushAction]);

  // Reorder sections
  const reorderSections = useCallback(async (fromIndex: number, toIndex: number) => {
    if (fromIndex === toIndex) return;
    const prevSections = sections;

    const reordered = [...sections];
    const [moved] = reordered.splice(fromIndex, 1);
    reordered.splice(toIndex, 0, moved);
    const updated = reordered.map((s, i) => ({ ...s, position: i }));

    optimisticVersionRef.current++;
    setSections(updated);

    await saveLocalGrocerySections(updated.map(s => ({ id: s.id, name: s.name, position: s.position })));

    const sectionIds = updated.map(s => s.id);
    if (isOnline) {
      pendingMutationsRef.current++;
      try {
        const realIds = await Promise.all(sectionIds.map(id => resolveIdAsync(id)));
        await reorderGrocerySectionsAPI(realIds);
      } catch {
        await queueChange('grocery-reorder-sections', '', { sectionIds });
      } finally { settleMutation(); }
    } else {
      await queueChange('grocery-reorder-sections', '', { sectionIds });
    }

    const prevOrder = prevSections.map(s => s.id);
    pushAction({
      type: 'reorder-grocery-sections',
      undo: async () => {
        optimisticVersionRef.current++;
        pendingMutationsRef.current++;
        // Reorder current sections to match previous order (without restoring snapshot)
        setSections(prev => {
          const byId = new Map(prev.map(s => [s.id, s]));
          const reordered = prevOrder.filter(id => byId.has(id)).map((id, i) => ({ ...byId.get(id)!, position: i }));
          // Append any sections not in prevOrder (added by another user)
          const prevSet = new Set(prevOrder);
          const extra = prev.filter(s => !prevSet.has(s.id)).map((s, i) => ({ ...s, position: reordered.length + i }));
          return [...reordered, ...extra];
        });
        if (isOnlineRef.current) {
          try { await reorderGrocerySectionsAPI(prevOrder); } catch {
            await queueChange('grocery-reorder-sections', '', { sectionIds: prevOrder });
          }
        } else {
          await queueChange('grocery-reorder-sections', '', { sectionIds: prevOrder });
        }
        settleMutation();
      },
      redo: async () => {
        optimisticVersionRef.current++;
        pendingMutationsRef.current++;
        setSections(prev => {
          const byId = new Map(prev.map(s => [s.id, s]));
          const reordered = sectionIds.filter(id => byId.has(id)).map((id, i) => ({ ...byId.get(id)!, position: i }));
          const newSet = new Set(sectionIds);
          const extra = prev.filter(s => !newSet.has(s.id)).map((s, i) => ({ ...s, position: reordered.length + i }));
          return [...reordered, ...extra];
        });
        if (isOnlineRef.current) {
          try { await reorderGrocerySectionsAPI(sectionIds); } catch {
            await queueChange('grocery-reorder-sections', '', { sectionIds });
          }
        } else {
          await queueChange('grocery-reorder-sections', '', { sectionIds });
        }
        settleMutation();
      },
    });
  }, [sections, isOnline, pushAction]);

  // Reorder items within a section
  // When orderedIds is provided (e.g., during sort-by-store), use that order instead of from/to indices
  const reorderItems = useCallback(async (sectionId: string, fromIndex: number, toIndex: number, orderedIds?: string[]) => {
    if (fromIndex === toIndex && !orderedIds) return;
    const section = sections.find(s => s.id === sectionId);
    if (!section) return;

    const unchecked = section.items.filter(i => !i.checked);
    const checked = section.items.filter(i => i.checked);

    let updatedItems;
    if (orderedIds) {
      // Use the provided order — items not in orderedIds keep their relative position after
      const idOrder = new Map(orderedIds.map((id, i) => [id, i]));
      const inOrder = orderedIds.map(id => unchecked.find(i => i.id === id)!).filter(Boolean);
      const notInOrder = unchecked.filter(i => !idOrder.has(i.id));
      updatedItems = [...inOrder, ...notInOrder].map((item, i) => ({ ...item, position: i }));
    } else {
      const reordered = [...unchecked];
      const [moved] = reordered.splice(fromIndex, 1);
      reordered.splice(toIndex, 0, moved);
      updatedItems = reordered.map((item, i) => ({ ...item, position: i }));
    }
    const allItems = [...updatedItems, ...checked.map((item, i) => ({ ...item, position: updatedItems.length + i }))];

    const updatedSections = sections.map(s => s.id === sectionId ? { ...s, items: allItems } : s);
    optimisticVersionRef.current++;
    setSections(updatedSections);

    await saveLocalGroceryItems(updatedSections.flatMap(s => s.items.map(i => ({
      id: i.id, section_id: i.section_id, name: i.name,
      quantity: i.quantity, checked: i.checked, position: i.position, global_position: i.global_position, store_id: i.store_id, updated_at: i.updated_at,
    }))));

    const itemIds = updatedItems.map(i => i.id);
    if (isOnline) {
      pendingMutationsRef.current++;
      try {
        const realSectionId = await resolveIdAsync(sectionId);
        const realItemIds = await Promise.all(itemIds.map(id => resolveIdAsync(id)));
        await reorderGroceryItemsAPI(realSectionId, realItemIds);
      } catch {
        await queueChange('grocery-reorder-items', '', { sectionId, itemIds });
      } finally { settleMutation(); }
    } else {
      await queueChange('grocery-reorder-items', '', { sectionId, itemIds });
    }

    const prevItemOrder = unchecked.map(i => i.id);
    pushAction({
      type: 'reorder-grocery-items',
      undo: async () => {
        optimisticVersionRef.current++;
        pendingMutationsRef.current++;
        // Reorder items in this section to previous order (without restoring full snapshot)
        setSections(prev => prev.map(s => {
          if (s.id !== sectionId) return s;
          const currentUnchecked = s.items.filter(i => !i.checked);
          const currentChecked = s.items.filter(i => i.checked);
          const byId = new Map(currentUnchecked.map(i => [i.id, i]));
          const reordered = prevItemOrder.filter(id => byId.has(id)).map((id, i) => ({ ...byId.get(id)!, position: i }));
          const prevSet = new Set(prevItemOrder);
          const extra = currentUnchecked.filter(i => !prevSet.has(i.id)).map((i, idx) => ({ ...i, position: reordered.length + idx }));
          return { ...s, items: [...reordered, ...extra, ...currentChecked.map((i, idx) => ({ ...i, position: reordered.length + extra.length + idx }))] };
        }));
        if (isOnlineRef.current) {
          try { await reorderGroceryItemsAPI(sectionId, prevItemOrder); } catch {
            await queueChange('grocery-reorder-items', '', { sectionId, itemIds: prevItemOrder });
          }
        } else {
          await queueChange('grocery-reorder-items', '', { sectionId, itemIds: prevItemOrder });
        }
        settleMutation();
      },
      redo: async () => {
        optimisticVersionRef.current++;
        pendingMutationsRef.current++;
        setSections(prev => prev.map(s => {
          if (s.id !== sectionId) return s;
          const currentUnchecked = s.items.filter(i => !i.checked);
          const currentChecked = s.items.filter(i => i.checked);
          const byId = new Map(currentUnchecked.map(i => [i.id, i]));
          const reordered = itemIds.filter(id => byId.has(id)).map((id, i) => ({ ...byId.get(id)!, position: i }));
          const newSet = new Set(itemIds);
          const extra = currentUnchecked.filter(i => !newSet.has(i.id)).map((i, idx) => ({ ...i, position: reordered.length + idx }));
          return { ...s, items: [...reordered, ...extra, ...currentChecked.map((i, idx) => ({ ...i, position: reordered.length + extra.length + idx }))] };
        }));
        if (isOnlineRef.current) {
          try { await reorderGroceryItemsAPI(sectionId, itemIds); } catch {
            await queueChange('grocery-reorder-items', '', { sectionId, itemIds });
          }
        } else {
          await queueChange('grocery-reorder-items', '', { sectionId, itemIds });
        }
        settleMutation();
      },
    });
  }, [sections, isOnline, pushAction]);

  // Reorder the cross-section flat list ("group by: none"). orderedVisibleIds is
  // the reordered VISIBLE subset (a store filter may hide items); the hidden
  // items stay anchored in place while the visible slots take the new order.
  const reorderItemsGlobal = useCallback(async (orderedVisibleIds: string[]) => {
    const allUnchecked = sections.flatMap(s => s.items.filter(i => !i.checked))
      .sort((a, b) => (a.global_position ?? 0) - (b.global_position ?? 0));
    const prevOrder = allUnchecked.map(i => i.id);
    const visibleSet = new Set(orderedVisibleIds);
    let vi = 0;
    const newOrder = allUnchecked.map(i => (visibleSet.has(i.id) ? orderedVisibleIds[vi++] : i.id));
    if (newOrder.length === prevOrder.length && newOrder.every((id, idx) => id === prevOrder[idx])) return;

    const applyOrderState = (order: string[]) => {
      const rank = new Map(order.map((id, i) => [id, i]));
      const updated = sectionsRef.current.map(s => ({
        ...s,
        items: s.items.map(i => {
          const r = rank.get(i.id);
          return r !== undefined ? { ...i, global_position: r } : i;
        }),
      }));
      setSections(updated);
      return updated;
    };
    const persist = async (updated: GrocerySection[]) => {
      await saveLocalGroceryItems(updated.flatMap(s => s.items.map(i => ({
        id: i.id, section_id: i.section_id, name: i.name, quantity: i.quantity,
        checked: i.checked, position: i.position, global_position: i.global_position,
        store_id: i.store_id, updated_at: i.updated_at,
      }))));
    };
    const sync = async (order: string[]) => {
      if (isOnlineRef.current) {
        try {
          const realIds = await Promise.all(order.map(id => resolveIdAsync(id)));
          await reorderGroceryItemsGlobalAPI(realIds);
        } catch {
          await queueChange('grocery-reorder-items-global', '', { itemIds: order });
        }
      } else {
        await queueChange('grocery-reorder-items-global', '', { itemIds: order });
      }
    };

    optimisticVersionRef.current++;
    pendingMutationsRef.current++;
    const updated = applyOrderState(newOrder);
    await persist(updated);
    try { await sync(newOrder); } finally { settleMutation(); }

    pushAction({
      type: 'reorder-grocery-items-global',
      undo: async () => {
        optimisticVersionRef.current++;
        pendingMutationsRef.current++;
        await persist(applyOrderState(prevOrder));
        try { await sync(prevOrder); } finally { settleMutation(); }
      },
      redo: async () => {
        optimisticVersionRef.current++;
        pendingMutationsRef.current++;
        await persist(applyOrderState(newOrder));
        try { await sync(newOrder); } finally { settleMutation(); }
      },
    });
  }, [sections, pushAction]);

  // Rename a section
  const renameSection = useCallback(async (sectionId: string, newName: string) => {
    const trimmed = toTitleCase(newName.trim());
    if (!trimmed) return;
    const section = sections.find(s => s.id === sectionId);
    if (!section || section.name === trimmed) return;

    const updatedSections = sections.map(s => s.id === sectionId ? { ...s, name: trimmed } : s);
    optimisticVersionRef.current++;
    setSections(updatedSections);

    await saveLocalGrocerySections(updatedSections.map(s => ({ id: s.id, name: s.name, position: s.position })));

    if (isOnline) {
      pendingMutationsRef.current++;
      try {
        const realSectionId = await resolveIdAsync(sectionId);
        await renameGrocerySectionAPI(realSectionId, trimmed);
      } catch {
        await queueChange('grocery-rename-section', '', { sectionId, name: trimmed });
      } finally { settleMutation(); }
    } else {
      await queueChange('grocery-rename-section', '', { sectionId, name: trimmed });
    }

    const prevName = section.name;
    // Mirrors the server: defaults follow the rename unless another section keeps the old name.
    const moveDefaults = (from: string, to: string) => {
      const key = from.trim().toLowerCase();
      if (key === to.toLowerCase()) return;
      if (sectionsRef.current.some(s => s.id !== sectionId && s.name.trim().toLowerCase() === key)) return;
      setIdbDefaults(prev => {
        const next = new Map(prev);
        for (const [name, d] of prev) {
          if ((d.sectionName ?? '').trim().toLowerCase() === key) next.set(name, { ...d, sectionName: to });
        }
        return next;
      });
      void Promise.resolve().then(() => renameLocalItemDefaultSection(from, to)).catch(() => {});
    };
    moveDefaults(prevName, trimmed);
    pushAction({
      type: 'rename-grocery-section',
      undo: async () => {
        optimisticVersionRef.current++;
        pendingMutationsRef.current++;
        setSections(prev => prev.map(s => s.id === sectionId ? { ...s, name: prevName } : s));
        moveDefaults(trimmed, prevName);
        if (isOnlineRef.current) {
          try { await renameGrocerySectionAPI(sectionId, prevName); } catch {
            await queueChange('grocery-rename-section', '', { sectionId, name: prevName });
          }
        } else {
          await queueChange('grocery-rename-section', '', { sectionId, name: prevName });
        }
        settleMutation();
      },
      redo: async () => {
        optimisticVersionRef.current++;
        pendingMutationsRef.current++;
        setSections(prev => prev.map(s => s.id === sectionId ? { ...s, name: trimmed } : s));
        moveDefaults(prevName, trimmed);
        if (isOnlineRef.current) {
          try { await renameGrocerySectionAPI(sectionId, trimmed); } catch {
            await queueChange('grocery-rename-section', '', { sectionId, name: trimmed });
          }
        } else {
          await queueChange('grocery-rename-section', '', { sectionId, name: trimmed });
        }
        settleMutation();
      },
    });
  }, [sections, isOnline, pushAction]);

  // Delete an empty section
  const deleteSection = useCallback(async (sectionId: string) => {
    const section = sections.find(s => s.id === sectionId);
    if (!section || section.items.length > 0) return;

    const originalIndex = sections.indexOf(section);
    const sectionRef = { id: sectionId };

    // Push undo BEFORE delete so it's available immediately
    pushAction({
      type: 'delete-grocery-section',
      undo: async () => {
        const prevId = sectionRef.id;
        optimisticVersionRef.current++;
        pendingMutationsRef.current++;
        // Restore section at original position with a temp ID
        const tempId = generateTempId();
        const restoredSection: GrocerySection = { id: tempId, name: section.name, position: originalIndex, items: [] };
        let expectedSections: GrocerySection[] = [];
        setSections(prev => {
          const next = [...prev];
          next.splice(Math.min(originalIndex, next.length), 0, restoredSection);
          expectedSections = next.map((s, i) => ({ ...s, position: i }));
          return expectedSections;
        });
        await saveLocalGrocerySections(expectedSections.map(s => ({ id: s.id, name: s.name, position: s.position })));
        if (isOnlineRef.current) {
          try {
            const created = await createGrocerySectionAPI(section.name, originalIndex);
            sectionRef.id = created.id;
            remapId(prevId, created.id);
            await saveTempIdMapping(tempId, created.id);
            optimisticVersionRef.current++;
            setSections(prev => prev.map(s => s.id === tempId ? { ...s, id: created.id } : s));
          } catch {
            sectionRef.id = tempId;
            await queueChange('grocery-create-section', '', { tempId, name: section.name, position: originalIndex });
          }
        } else {
          sectionRef.id = tempId;
          await queueChange('grocery-create-section', '', { tempId, name: section.name, position: originalIndex });
        }
        settleMutation();
      },
      redo: async () => {
        const currentId = resolveId(sectionRef.id);
        optimisticVersionRef.current++;
        pendingMutationsRef.current++;
        setSections(prev => prev.filter(s => s.id !== currentId));
        if (isOnlineRef.current) {
          try { await deleteGrocerySectionAPI(currentId); } catch {
            await queueChange('grocery-delete-section', '', { sectionId: currentId });
          }
        } else {
          await queueChange('grocery-delete-section', '', { sectionId: currentId });
        }
        settleMutation();
      },
    });

    optimisticVersionRef.current++;
    setSections(sections.filter(s => s.id !== sectionId));

    await saveLocalGrocerySections(sections.filter(s => s.id !== sectionId).map(s => ({ id: s.id, name: s.name, position: s.position })));

    if (isOnline) {
      pendingMutationsRef.current++;
      try {
        const realSectionId = await resolveIdAsync(sectionId);
        await deleteGrocerySectionAPI(realSectionId);
      } catch {
        await queueChange('grocery-delete-section', '', { sectionId, name: section.name });
      } finally { settleMutation(); }
    } else {
      await queueChange('grocery-delete-section', '', { sectionId, name: section.name });
    }
  }, [sections, isOnline, pushAction]);

  // Create a new empty section (no undo push — used by edit-form section moves,
  // where the subsequent moveItem carries its own undo)
  const createSection = useCallback(async (name: string): Promise<GrocerySection> => {
    const position = sectionsRef.current.length;
    const tempId = generateTempId();
    const newSection: GrocerySection = { id: tempId, name, position, items: [] };

    optimisticVersionRef.current++;
    pendingMutationsRef.current++;
    const nextSections = [...sectionsRef.current, newSection];
    setSections(nextSections);
    sectionsRef.current = nextSections;
    await saveLocalGrocerySections(nextSections.map(s => ({ id: s.id, name: s.name, position: s.position })));

    let resultSection = newSection;
    if (isOnlineRef.current) {
      try {
        const created = await createGrocerySectionAPI(name, position);
        remapId(tempId, created.id);
        await saveTempIdMapping(tempId, created.id);
        optimisticVersionRef.current++;
        setSections(prev => prev.map(s => (s.id === tempId ? { ...s, id: created.id } : s)));
        sectionsRef.current = sectionsRef.current.map(s => (s.id === tempId ? { ...s, id: created.id } : s));
        resultSection = { ...newSection, id: created.id };
      } catch {
        await queueChange('grocery-create-section', '', { tempId, name, position });
      }
    } else {
      await queueChange('grocery-create-section', '', { tempId, name, position });
    }
    settleMutation();
    return resultSection;
  }, [settleMutation, remapId]);

  // Move item between sections
  const moveItem = useCallback(async (fromSectionId: string, fromIndex: number, toSectionId: string, toIndex: number) => {
    if (fromSectionId === toSectionId) return;

    // Read from the ref — callers may have just awaited createSection, whose
    // new section isn't in this closure's `sections` yet
    const currentSections = sectionsRef.current;
    const fromSection = currentSections.find(s => s.id === fromSectionId);
    const toSection = currentSections.find(s => s.id === toSectionId);
    if (!fromSection || !toSection) return;

    const unchecked = fromSection.items.filter(i => !i.checked);
    const item = unchecked[fromIndex];
    if (!item) return;

    // Optimistic local update
    const newSections = currentSections.map(s => {
      if (s.id === fromSectionId) {
        const items = s.items.filter(i => i.id !== item.id).map((i, idx) => ({ ...i, position: idx }));
        return { ...s, items };
      }
      if (s.id === toSectionId) {
        const targetUnchecked = s.items.filter(i => !i.checked);
        const targetChecked = s.items.filter(i => i.checked);
        const movedItem = { ...item, section_id: toSectionId };
        targetUnchecked.splice(toIndex, 0, movedItem);
        const allItems = [...targetUnchecked, ...targetChecked].map((i, idx) => ({ ...i, position: idx }));
        return { ...s, items: allItems };
      }
      return s;
    });

    pushAction({
      type: 'move-grocery-item',
      highlight: () => [resolveId(item.id)],
      undo: async () => {
        const currentItemId = resolveId(item.id);
        optimisticVersionRef.current++;
        pendingMutationsRef.current++;
        // Move back: reverse the operation locally
        setSections(prev => {
          const currentToSection = prev.find(s => s.id === toSectionId);
          const movedItem = currentToSection?.items.find(i => i.id === currentItemId);
          if (!movedItem) return prev;
          return prev.map(s => {
            if (s.id === toSectionId) {
              return { ...s, items: s.items.filter(i => i.id !== currentItemId).map((i, idx) => ({ ...i, position: idx })) };
            }
            if (s.id === fromSectionId) {
              const unc = s.items.filter(i => !i.checked);
              const chk = s.items.filter(i => i.checked);
              unc.splice(fromIndex, 0, { ...movedItem, section_id: fromSectionId });
              return { ...s, items: [...unc, ...chk].map((i, idx) => ({ ...i, position: idx })) };
            }
            return s;
          });
        });
        putLocalItemDefault(item.name.trim().toLowerCase(), { sectionName: fromSection.name }).catch(() => {});
        if (isOnlineRef.current) {
          try { await moveGroceryItemAPI(currentItemId, fromSectionId, fromIndex); } catch {
            await queueChange('grocery-move-item', '', { id: currentItemId, toSectionId: fromSectionId, toPosition: fromIndex });
          }
        } else {
          await queueChange('grocery-move-item', '', { id: currentItemId, toSectionId: fromSectionId, toPosition: fromIndex });
        }
        settleMutation();
      },
      redo: async () => {
        const currentItemId = resolveId(item.id);
        optimisticVersionRef.current++;
        pendingMutationsRef.current++;
        setSections(prev => {
          const currentFromSection = prev.find(s => s.id === fromSectionId);
          const movedItem = currentFromSection?.items.find(i => i.id === currentItemId);
          if (!movedItem) return prev;
          return prev.map(s => {
            if (s.id === fromSectionId) {
              return { ...s, items: s.items.filter(i => i.id !== currentItemId).map((i, idx) => ({ ...i, position: idx })) };
            }
            if (s.id === toSectionId) {
              const unc = s.items.filter(i => !i.checked);
              const chk = s.items.filter(i => i.checked);
              unc.splice(toIndex, 0, { ...movedItem, section_id: toSectionId });
              return { ...s, items: [...unc, ...chk].map((i, idx) => ({ ...i, position: idx })) };
            }
            return s;
          });
        });
        putLocalItemDefault(item.name.trim().toLowerCase(), { sectionName: toSection.name }).catch(() => {});
        if (isOnlineRef.current) {
          try { await moveGroceryItemAPI(currentItemId, toSectionId, toIndex); } catch {
            await queueChange('grocery-move-item', '', { id: currentItemId, toSectionId, toPosition: toIndex });
          }
        } else {
          await queueChange('grocery-move-item', '', { id: currentItemId, toSectionId, toPosition: toIndex });
        }
        settleMutation();
      },
    });

    optimisticVersionRef.current++;
    setSections(newSections);
    sectionsRef.current = newSections;

    // Warm the local section default — the server writes its own row on move
    putLocalItemDefault(item.name.trim().toLowerCase(), { sectionName: toSection.name }).catch(() => {});

    await saveLocalGrocerySections(newSections.map(s => ({ id: s.id, name: s.name, position: s.position })));
    await saveLocalGroceryItems(newSections.flatMap(s => s.items.map(i => ({
      id: i.id, section_id: i.section_id, name: i.name,
      quantity: i.quantity, checked: i.checked, position: i.position, global_position: i.global_position, store_id: i.store_id, updated_at: i.updated_at,
    }))));

    if (isOnline) {
      pendingMutationsRef.current++;
      try {
        const realItemId = await resolveIdAsync(item.id);
        const realSectionId = await resolveIdAsync(toSectionId);
        await moveGroceryItemAPI(realItemId, realSectionId, toIndex);
      } catch {
        await queueChange('grocery-move-item', '', { id: item.id, toSectionId, toPosition: toIndex });
      } finally { settleMutation(); }
    } else {
      await queueChange('grocery-move-item', '', { id: item.id, toSectionId, toPosition: toIndex });
    }
  }, [sections, isOnline, pushAction, settleMutation]);

  // Batch update store_id on multiple items (no undo push — used by store delete/undo)
  const batchUpdateStoreId = useCallback(async (itemIds: string[], storeId: string | null) => {
    if (itemIds.length === 0) return;
    optimisticVersionRef.current++;
    const idSet = new Set(itemIds);
    setSections(prev => prev.map(s => ({
      ...s,
      items: s.items.map(i => idSet.has(i.id) ? { ...i, store_id: storeId } : i),
    })));
  }, []);

  // Delete an item default from cache (with undo/redo + offline queue)
  const removeItemDefault = useCallback(async (itemName: string) => {
    const prevDefault = idbDefaults.get(itemName);
    const prevStoreId = prevDefault?.storeId ?? null;
    const prevSectionName = prevDefault?.sectionName ?? null;

    pushAction({
      type: 'delete-item-default',
      undo: async () => {
        // Restore to local state + IDB
        setIdbDefaults(prev => {
          const next = new Map(prev);
          next.set(itemName, { storeId: prevStoreId, sectionName: prevSectionName });
          return next;
        });
        await putLocalItemDefault(itemName, { storeId: prevStoreId, sectionName: prevSectionName });
        if (isOnlineRef.current) {
          try { await putItemDefaultAPI(itemName, { store_id: prevStoreId, section_name: prevSectionName }); } catch {
            await queueChange('item-default-put', '', { itemName, storeId: prevStoreId, sectionName: prevSectionName });
          }
        } else {
          await queueChange('item-default-put', '', { itemName, storeId: prevStoreId, sectionName: prevSectionName });
        }
      },
      redo: async () => {
        // Delete again
        setIdbDefaults(prev => {
          const next = new Map(prev);
          next.delete(itemName);
          return next;
        });
        await deleteLocalItemDefault(itemName);
        if (isOnlineRef.current) {
          try { await deleteItemDefaultAPI(itemName); } catch {
            await queueChange('item-default-delete', '', { itemName });
          }
        } else {
          await queueChange('item-default-delete', '', { itemName });
        }
      },
    });

    // Optimistic delete
    setIdbDefaults(prev => {
      const next = new Map(prev);
      next.delete(itemName);
      return next;
    });
    await deleteLocalItemDefault(itemName);

    if (isOnline) {
      try { await deleteItemDefaultAPI(itemName); } catch {
        await queueChange('item-default-delete', '', { itemName });
      }
    } else {
      await queueChange('item-default-delete', '', { itemName });
    }
  }, [idbDefaults, isOnline, pushAction]);

  // Applies an itemize response and records it as one undo entry. Undo and
  // redo go through the per-item endpoints, so they queue offline like any edit.
  // Cache writes are best effort: a failed one must not strand the steps after it.
  const applyItemize = useCallback(async (result: ItemizeResult) => {
    const all = result.sections.flatMap(s => s.items);
    const created = (result.created ?? []).flatMap(id => {
      const item = all.find(i => i.id === id);
      return item ? [{ item: { ...item }, ref: { id } }] : [];
    });
    const bumped = (result.bumped ?? []).flatMap(b => {
      const item = all.find(i => i.id === b.id);
      return item ? [{ id: b.id, prev: b.previous_quantity, next: item.quantity }] : [];
    });
    const sectionsMade = (result.created_sections ?? []).flatMap(id => {
      const s = result.sections.find(x => x.id === id);
      return s ? [{ ref: { id }, name: s.name, position: s.position }] : [];
    });
    const marked = result.marked ?? [];
    const flagged = marked.filter(m => !m.was_itemized);

    // Keeps sectionsRef in step so later reads between awaits see this change.
    const update = (f: (prev: GrocerySection[]) => GrocerySection[]) => {
      sectionsRef.current = f(sectionsRef.current);
      setSections(f);
    };
    const cache = async (write: () => Promise<unknown>) => {
      try { await write(); } catch { /* local cache only */ }
    };
    const toLocal = (i: GroceryItem) => ({
      id: i.id, section_id: i.section_id, name: i.name, quantity: i.quantity, checked: i.checked,
      position: i.position, global_position: i.global_position, store_id: i.store_id, updated_at: i.updated_at,
      recipes: i.recipes ?? [],
    });
    const cacheAll = () => cache(async () => {
      const list = sectionsRef.current;
      await saveLocalGrocerySections(list.map(s => ({ id: s.id, name: s.name, position: s.position })));
      await saveLocalGroceryItems(list.flatMap(s => s.items.map(toLocal)));
    });

    const send = async (call: () => Promise<unknown>, queue: () => Promise<unknown>) => {
      if (isOnlineRef.current) {
        try { await call(); return; } catch { /* queued below */ }
      }
      await queue();
    };

    const setQuantities = async (which: 'prev' | 'next') => {
      for (const b of bumped) {
        const id = resolveId(b.id);
        const quantity = b[which];
        const updatedAt = new Date().toISOString();
        update(prev => prev.map(s => ({
          ...s,
          items: s.items.map(i => i.id === id ? { ...i, quantity, updated_at: updatedAt } : i),
        })));
        const fresh = sectionsRef.current.flatMap(s => s.items).find(i => i.id === id);
        if (fresh) await cache(() => saveLocalGroceryItem(toLocal(fresh)));
        await send(
          async () => editGroceryItemAPI(await resolveIdAsync(id), { quantity }),
          () => queueChange('grocery-edit', '', { id, quantity }),
        );
      }
    };

    const setFlags = async (itemized: boolean) => {
      for (const m of flagged) {
        window.dispatchEvent(new CustomEvent('meal-planner-realtime', {
          detail: { type: 'item.updated', payload: { date: m.date, line_index: m.line_index, itemized } },
        }));
        await send(
          () => toggleItemizedAPI(m.date, m.line_index, itemized),
          () => queueChange('itemized', m.date, { lineIndex: m.line_index, itemized }),
        );
      }
    };

    // Takes only `recipes` from the server's list: rows a queued step has yet
    // to reach would otherwise come back or vanish locally.
    const setAttribution = async (undone: boolean) => {
      if (!result.batch) return;
      const batch = result.batch;
      let fresh: GrocerySection[] | null = null;
      await send(
        async () => { fresh = (await setItemizeAttributionAPI(batch, undone)).sections; },
        () => queueChange('grocery-itemize-attribution', '', { batch, undone }),
      );
      if (!fresh) return;
      const key = (i: GroceryItem) => `${i.name.trim().toLowerCase()}\u0000${i.checked}`;
      const refs = new Map((fresh as GrocerySection[]).flatMap(s => s.items).map(i => [key(i), i.recipes ?? []]));
      optimisticVersionRef.current++;
      update(prev => prev.map(s => ({
        ...s,
        items: s.items.map(i => refs.has(key(i)) ? { ...i, recipes: refs.get(key(i)) } : i),
      })));
      await cacheAll();
    };

    optimisticVersionRef.current++;
    update(() => result.sections);

    pushAction({
      type: 'itemize-groceries',
      highlight: () => [...created.map(c => resolveId(c.ref.id)), ...bumped.map(b => resolveId(b.id))],
      undo: async () => {
        optimisticVersionRef.current++;
        pendingMutationsRef.current++;
        try {
          for (const c of created) {
            const id = resolveId(c.ref.id);
            update(prev => prev.map(s => ({ ...s, items: s.items.filter(i => i.id !== id) })));
            await cache(() => deleteLocalGroceryItem(id));
            await send(
              async () => deleteGroceryItemAPI(await resolveIdAsync(id)),
              () => queueChange('grocery-delete', '', { id }),
            );
          }
          // A section made for these rows goes too, unless something else is in it now.
          for (const made of [...sectionsMade].reverse()) {
            const sectionId = resolveId(made.ref.id);
            const index = sectionsRef.current.findIndex(s => s.id === sectionId);
            const section = sectionsRef.current[index];
            if (!section || section.items.length > 0) continue;
            update(prev => prev.filter(s => s.id !== sectionId));
            const saveSections = () => cache(() => saveLocalGrocerySections(sectionsRef.current.map(s => ({ id: s.id, name: s.name, position: s.position }))));
            await saveSections();
            let refused = false;
            await send(
              async () => {
                try { await deleteGrocerySectionAPI(await resolveIdAsync(sectionId)); } catch (e) {
                  // A 4xx (rows reached it from elsewhere) is final; 408 and 429 are transient.
                  const status = (e as { status?: unknown })?.status;
                  if (typeof status === 'number' && status >= 400 && status < 500 && status !== 408 && status !== 429) {
                    refused = true;
                    return;
                  }
                  throw e;
                }
              },
              () => queueChange('grocery-delete-section', '', { sectionId }),
            );
            if (refused) {
              update(prev => [...prev.slice(0, index), section, ...prev.slice(index)]);
              await saveSections();
              deferredLoadRef.current = true;
            }
          }
          await setQuantities('prev');
          await setFlags(false);
          await setAttribution(true);
        } finally { settleMutation(); }
      },
      redo: async () => {
        optimisticVersionRef.current++;
        pendingMutationsRef.current++;
        try {
          for (const made of sectionsMade) {
            const prevId = made.ref.id;
            // Reuse a section of that name if one exists now, as itemize itself would.
            const same = sectionsRef.current.find(s => s.name.toLowerCase() === made.name.toLowerCase());
            if (same) {
              remapId(prevId, same.id);
              made.ref.id = same.id;
              continue;
            }
            const tempId = generateTempId();
            update(prev => {
              const next = [...prev];
              next.splice(Math.min(made.position, next.length), 0, { id: tempId, name: made.name, position: made.position, items: [] });
              return next.map((s, i) => ({ ...s, position: i }));
            });
            await cache(() => saveLocalGrocerySections(sectionsRef.current.map(s => ({ id: s.id, name: s.name, position: s.position }))));
            let newId = tempId;
            await send(
              async () => {
                const sec = await createGrocerySectionAPI(made.name, made.position);
                newId = sec.id;
                update(prev => prev.map(s => s.id === tempId ? { ...s, id: sec.id } : s));
                await cache(() => saveTempIdMapping(tempId, sec.id));
              },
              () => queueChange('grocery-create-section', '', { tempId, name: made.name, position: made.position }),
            );
            remapId(prevId, newId);
            made.ref.id = newId;
          }
          for (const c of created) {
            const prevId = c.ref.id;
            const tempId = generateTempId();
            const restored: GroceryItem = { ...c.item, id: tempId, section_id: resolveId(c.item.section_id), updated_at: new Date().toISOString() };
            update(prev => prev.map(s => s.id === restored.section_id
              ? { ...s, items: [...s.items.filter(i => !i.checked), restored, ...s.items.filter(i => i.checked)] }
              : s
            ));
            await cache(() => saveLocalGroceryItem(toLocal(restored)));
            let added: GroceryItem | null = null;
            await send(
              async () => { added = await addGroceryItemAPI(await resolveIdAsync(restored.section_id), restored.name, restored.quantity, restored.store_id); },
              () => queueChange('grocery-add', '', { id: tempId, sectionId: restored.section_id, name: restored.name, quantity: restored.quantity, store_id: restored.store_id }),
            );
            const real = added as GroceryItem | null;
            if (real) {
              optimisticVersionRef.current++;
              const swapped = { ...restored, id: real.id, store_id: real.store_id, global_position: real.global_position, updated_at: real.updated_at };
              update(prev => prev.map(s => ({ ...s, items: s.items.map(i => i.id === tempId ? { ...i, ...swapped } : i) })));
              await cache(() => deleteLocalGroceryItem(tempId));
              await cache(() => saveLocalGroceryItem(toLocal(swapped)));
            }
            const newId = real ? real.id : tempId;
            // Older entries and the next undo find the row by its first id.
            remapId(prevId, newId);
            c.ref.id = newId;
          }
          await setQuantities('next');
          await setFlags(true);
          await setAttribution(false);
        } finally { settleMutation(); }
      },
    });

    // The server skips this client's realtime events; this updates the meals cache instead.
    for (const m of marked) {
      window.dispatchEvent(new CustomEvent('meal-planner-realtime', {
        detail: { type: 'item.updated', payload: { date: m.date, line_index: m.line_index, itemized: true } },
      }));
    }
    await cacheAll();
  }, [pushAction, resolveId, resolveIdAsync, remapId, settleMutation, setSections]);

  return { sections, loading, mergeList, toggleItem, addItem, deleteItem, editItem, clearChecked, clearAll, reorderSections, reorderItems, reorderItemsGlobal, renameSection, deleteSection, createSection, moveItem, batchUpdateStoreId, itemDefaultsMap, removeItemDefault, applyItemize };
}
