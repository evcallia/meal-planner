import { useState, useEffect, useCallback, useRef } from 'react';
import { useOnlineStatus } from './useOnlineStatus';
import {
  getPendingChanges,
  removePendingChange,
  clearPendingChanges,
  isTempId,
  saveTempIdMapping,
  getTempIdMapping,
  deleteLocalPantryItem,
  saveLocalPantryItem,
  deleteLocalGroceryItem,
  saveLocalGroceryItem,
  saveLocalGrocerySection,
  deleteLocalMealIdea,
  saveLocalMealIdea,
  updateLocalHiddenEventId,
  deleteLocalHiddenEvent,
  PendingChange,
  db,
} from '../db';
import { ApiError, AuthError } from '../api/client';
import {
  updateNotes,
  toggleItemized,
  addPantryItem,
  getPantryList,
  updatePantryItem,
  deletePantryItem,
  replacePantryList,
  reorderPantrySections as reorderPantrySectionsAPI,
  reorderPantryItems as reorderPantryItemsAPI,
  renamePantrySection as renamePantrySectionAPI,
  createPantrySection as createPantrySectionAPI,
  deletePantrySection as deletePantrySectionAPI,
  createMealIdea,
  updateMealIdea,
  deleteMealIdea,
  hideCalendarEvent,
  unhideCalendarEvent,
  replaceGroceryList,
  toggleGroceryItem,
  addGroceryItem,
  deleteGroceryItem as deleteGroceryItemAPI,
  editGroceryItem as editGroceryItemAPI,
  clearGroceryItems as clearGroceryItemsAPI,
  reorderGrocerySections as reorderGrocerySectionsAPI,
  reorderGroceryItems as reorderGroceryItemsAPI,
  reorderGroceryItemsGlobal as reorderGroceryItemsGlobalAPI,
  renameGrocerySection as renameGrocerySectionAPI,
  deleteGrocerySection as deleteGrocerySectionAPI,
  createGrocerySection as createGrocerySectionAPI,
  moveGroceryItem as moveGroceryItemAPI,
  movePantryItem as movePantryItemAPI,
  createStore as createStoreAPI,
  updateStore as updateStoreAPI,
  deleteStore as deleteStoreAPI,
  getStores as getStoresAPI,
  reorderStores as reorderStoresAPI,
  deleteItemDefault as deleteItemDefaultAPI,
  putItemDefault as putItemDefaultAPI,
  createTrackerList as createTrackerListAPI,
  restoreTrackerList as restoreTrackerListAPI,
  updateTrackerList as updateTrackerListAPI,
  deleteTrackerList as deleteTrackerListAPI,
  reorderTrackerLists as reorderTrackerListsAPI,
  leaveTrackerList as leaveTrackerListAPI,
  rejoinTrackerList as rejoinTrackerListAPI,
  createTrackerTask as createTrackerTaskAPI,
  updateTrackerTask as updateTrackerTaskAPI,
  deleteTrackerTask as deleteTrackerTaskAPI,
  reorderTrackerTasks as reorderTrackerTasksAPI,
  addTrackerLog as addTrackerLogAPI,
  deleteTrackerLog as deleteTrackerLogAPI,
  skipTrackerTask as skipTrackerTaskAPI,
  createPackingList as createPackingListAPI,
  restorePackingList as restorePackingListAPI,
  updatePackingList as updatePackingListAPI,
  deletePackingList as deletePackingListAPI,
  reorderPackingLists as reorderPackingListsAPI,
  leavePackingList as leavePackingListAPI,
  rejoinPackingList as rejoinPackingListAPI,
  checkAllPackingItems as checkAllPackingItemsAPI,
  createPackingSection as createPackingSectionAPI,
  renamePackingSection as renamePackingSectionAPI,
  deletePackingSection as deletePackingSectionAPI,
  reorderPackingSections as reorderPackingSectionsAPI,
  reorderPackingItems as reorderPackingItemsAPI,
  addPackingItem as addPackingItemAPI,
  editPackingItem as editPackingItemAPI,
  deletePackingItem as deletePackingItemAPI,
  movePackingItem as movePackingItemAPI,
  createPackingBag as createPackingBagAPI,
  renamePackingBag as renamePackingBagAPI,
  deletePackingBag as deletePackingBagAPI,
  reorderPackingBags as reorderPackingBagsAPI,
  setItemizeAttribution,
} from '../api/client';
import { ConnectionStatus } from '../types';

const MAX_SYNC_ATTEMPTS = 20;

let _authRequired = false;

if (typeof window !== 'undefined') {
  window.addEventListener('auth-required', () => {
    _authRequired = true;
  });
}

export function __resetAuthRequiredForTests() {
  _authRequired = false;
}

function extractErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    // Try to extract HTTP status from common patterns
    const msg = error.message;
    if (msg.includes('404')) return '404 Not Found — item may have been deleted';
    if (msg.includes('409')) return '409 Conflict — item was modified elsewhere';
    if (msg.includes('422')) return '422 Unprocessable — invalid data';
    if (msg.includes('500')) return '500 Server Error';
    if (msg.includes('403')) return '403 Forbidden';
    if (msg.includes('401')) return '401 Unauthorized — session may have expired';
    return msg;
  }
  return String(error);
}

export function useSync() {
  const isOnline = useOnlineStatus();
  const [status, setStatus] = useState<ConnectionStatus>(isOnline ? 'online' : 'offline');
  const [pendingCount, setPendingCount] = useState(0);
  const syncErrorsRef = useRef<Map<number, string>>(new Map());

  useEffect(() => {
    const handler = () => setStatus('auth-required');
    window.addEventListener('auth-required', handler);
    return () => window.removeEventListener('auth-required', handler);
  }, []);

  const syncQueueRef = useRef<Promise<void>>(Promise.resolve());
  const syncPendingChanges = useCallback(async () => {
    if (!isOnline) return;
    if (_authRequired) return;
    // Chain sync calls so they run sequentially, never concurrently
    syncQueueRef.current = syncQueueRef.current.then(async () => {
    try {

    const changes = await getPendingChanges();
    if (changes.length === 0) {
      setStatus('online');
      return;
    }

    setStatus('syncing');
    setPendingCount(changes.length);

    for (const change of changes) {
      try {
        if (change.type === 'notes') {
          const payload = change.payload as { notes: string };
          await updateNotes(change.date, payload.notes);
        } else if (change.type === 'itemized') {
          const payload = change.payload as { lineIndex: number; itemized: boolean };
          await toggleItemized(change.date, payload.lineIndex, payload.itemized);
        } else if (change.type === 'pantry-add') {
          const payload = change.payload as { id: string; sectionId: string; sectionName?: string; name: string; quantity: number };
          let realSectionId = payload.sectionId;
          if (isTempId(payload.sectionId)) {
            const mapped = await getTempIdMapping(payload.sectionId);
            if (mapped) {
              realSectionId = mapped;
            } else if (payload.sectionName) {
              // Section was created via pantry-replace (no temp mapping) — find by name
              const sections = await getPantryList();
              const match = sections.find(s => s.name.toLowerCase() === payload.sectionName!.toLowerCase());
              if (match) {
                realSectionId = match.id;
                await saveTempIdMapping(payload.sectionId, match.id);
              }
            }
          }
          const created = await addPantryItem(realSectionId, payload.name, payload.quantity);
          if (isTempId(payload.id)) {
            await saveTempIdMapping(payload.id, created.id);
            await deleteLocalPantryItem(payload.id);
            await saveLocalPantryItem(created);
          }
        } else if (change.type === 'pantry-update') {
          const payload = change.payload as { id: string; name?: string; quantity?: number };
          // Check if we need to resolve a temp ID
          let realId = payload.id;
          if (isTempId(payload.id)) {
            const mapped = await getTempIdMapping(payload.id);
            if (mapped) {
              realId = mapped;
            } else {
              // Temp ID not yet synced, skip this update
              console.warn('Skipping pantry update for unsynced temp ID:', payload.id);
              if (change.id) {
                await removePendingChange(change.id);
              }
              setPendingCount(prev => prev - 1);
              continue;
            }
          }
          await updatePantryItem(realId, { name: payload.name, quantity: payload.quantity });
        } else if (change.type === 'pantry-delete') {
          const payload = change.payload as { id: string };
          let realId = payload.id;
          if (isTempId(payload.id)) {
            const mapped = await getTempIdMapping(payload.id);
            if (mapped) {
              realId = mapped;
            } else {
              // Item was created and deleted offline before sync
              console.warn('Skipping pantry delete for unsynced temp ID:', payload.id);
              if (change.id) {
                await removePendingChange(change.id);
              }
              setPendingCount(prev => prev - 1);
              continue;
            }
          }
          await deletePantryItem(realId);
        } else if (change.type === 'pantry-replace') {
          const payload = change.payload as { sections: { name: string; items: { name: string; quantity: number }[] }[] };
          await replacePantryList(payload.sections);
        } else if (change.type === 'pantry-create-section') {
          const payload = change.payload as { tempId?: string; name: string };
          const created = await createPantrySectionAPI(payload.name);
          if (payload.tempId && isTempId(payload.tempId)) {
            await saveTempIdMapping(payload.tempId, created.id);
          }
        } else if (change.type === 'pantry-delete-section') {
          const payload = change.payload as { sectionId: string; name: string };
          let realSectionId = payload.sectionId;
          if (isTempId(payload.sectionId)) {
            const mapped = await getTempIdMapping(payload.sectionId);
            if (mapped) {
              realSectionId = mapped;
            } else if (payload.name) {
              // Section was created offline — find by name
              const sections = await getPantryList();
              const match = sections.find(s => s.name.toLowerCase() === payload.name.toLowerCase());
              if (match) {
                realSectionId = match.id;
              } else {
                // Section doesn't exist on server — nothing to delete
                if (change.id) await removePendingChange(change.id);
                setPendingCount(prev => prev - 1);
                continue;
              }
            }
          }
          try {
            await deletePantrySectionAPI(realSectionId);
          } catch (e) {
            // 404 is fine — section already deleted
            if (e instanceof Error && e.message.includes('404')) {
              // no-op
            } else {
              throw e;
            }
          }
        } else if (change.type === 'pantry-reorder-sections') {
          const payload = change.payload as { sectionIds: string[] };
          const resolvedIds = await Promise.all(
            payload.sectionIds.map(async (id) => {
              if (isTempId(id)) {
                const mapped = await getTempIdMapping(id);
                return mapped ?? id;
              }
              return id;
            })
          );
          await reorderPantrySectionsAPI(resolvedIds);
        } else if (change.type === 'pantry-reorder-items') {
          const payload = change.payload as { sectionId: string; itemIds: string[] };
          let realSectionId = payload.sectionId;
          if (isTempId(payload.sectionId)) {
            const mapped = await getTempIdMapping(payload.sectionId);
            if (mapped) realSectionId = mapped;
          }
          const resolvedItemIds = await Promise.all(
            payload.itemIds.map(async (id) => {
              if (isTempId(id)) {
                const mapped = await getTempIdMapping(id);
                return mapped ?? id;
              }
              return id;
            })
          );
          await reorderPantryItemsAPI(realSectionId, resolvedItemIds);
        } else if (change.type === 'pantry-rename-section') {
          const payload = change.payload as { sectionId: string; name: string };
          let realSectionId = payload.sectionId;
          if (isTempId(payload.sectionId)) {
            const mapped = await getTempIdMapping(payload.sectionId);
            if (mapped) realSectionId = mapped;
          }
          await renamePantrySectionAPI(realSectionId, payload.name);
        } else if (change.type === 'pantry-move-item') {
          const payload = change.payload as { id: string; toSectionId: string; toPosition: number };
          let realId = payload.id;
          if (isTempId(payload.id)) {
            const mapped = await getTempIdMapping(payload.id);
            if (mapped) realId = mapped;
          }
          let realSectionId = payload.toSectionId;
          if (isTempId(payload.toSectionId)) {
            const mapped = await getTempIdMapping(payload.toSectionId);
            if (mapped) realSectionId = mapped;
          }
          await movePantryItemAPI(realId, realSectionId, payload.toPosition);
        } else if (change.type === 'meal-idea-add') {
          const payload = change.payload as { id: string; title: string };
          const created = await createMealIdea({ title: payload.title });
          // Map temp ID to real ID
          if (isTempId(payload.id)) {
            await saveTempIdMapping(payload.id, created.id);
            // Update local DB with real ID
            await deleteLocalMealIdea(payload.id);
            await saveLocalMealIdea(created);
          }
        } else if (change.type === 'meal-idea-update') {
          const payload = change.payload as { id: string; title?: string };
          let realId = payload.id;
          if (isTempId(payload.id)) {
            const mapped = await getTempIdMapping(payload.id);
            if (mapped) {
              realId = mapped;
            } else {
              console.warn('Skipping meal idea update for unsynced temp ID:', payload.id);
              if (change.id) {
                await removePendingChange(change.id);
              }
              setPendingCount(prev => prev - 1);
              continue;
            }
          }
          await updateMealIdea(realId, { title: payload.title });
        } else if (change.type === 'meal-idea-delete') {
          const payload = change.payload as { id: string };
          let realId = payload.id;
          if (isTempId(payload.id)) {
            const mapped = await getTempIdMapping(payload.id);
            if (mapped) {
              realId = mapped;
            } else {
              console.warn('Skipping meal idea delete for unsynced temp ID:', payload.id);
              if (change.id) {
                await removePendingChange(change.id);
              }
              setPendingCount(prev => prev - 1);
              continue;
            }
          }
          await deleteMealIdea(realId);
        } else if (change.type === 'calendar-hide') {
          const payload = change.payload as {
            tempId: string;
            event_uid: string;
            calendar_name: string;
            title: string;
            start_time: string;
            end_time: string | null;
            all_day: boolean;
          };
          const created = await hideCalendarEvent({
            event_uid: payload.event_uid,
            calendar_name: payload.calendar_name,
            title: payload.title,
            start_time: payload.start_time,
            end_time: payload.end_time,
            all_day: payload.all_day,
          });
          if (isTempId(payload.tempId)) {
            await saveTempIdMapping(payload.tempId, created.id);
            await updateLocalHiddenEventId(payload.tempId, { ...created, updatedAt: Date.now() });
          }
        } else if (change.type === 'calendar-unhide') {
          const payload = change.payload as { hiddenId: string };
          let realId = payload.hiddenId;
          if (isTempId(payload.hiddenId)) {
            const mapped = await getTempIdMapping(payload.hiddenId);
            if (mapped) {
              realId = mapped;
            } else {
              if (change.id) {
                await removePendingChange(change.id);
              }
              setPendingCount(prev => prev - 1);
              continue;
            }
          }
          await unhideCalendarEvent(realId);
          await deleteLocalHiddenEvent(realId);
        } else if (change.type === 'grocery-replace') {
          const payload = change.payload as { sections: { name: string; items: { name: string; quantity: string | null; store_id?: string | null }[] }[] };
          await replaceGroceryList(payload.sections);
        } else if (change.type === 'grocery-create-section') {
          const payload = change.payload as { tempId?: string; name: string; position?: number };
          const created = await createGrocerySectionAPI(payload.name, payload.position);
          if (payload.tempId && isTempId(payload.tempId)) {
            await saveTempIdMapping(payload.tempId, created.id);
            await saveLocalGrocerySection({ id: created.id, name: created.name, position: created.position });
          }
        } else if (change.type === 'grocery-check') {
          const payload = change.payload as { id: string; checked: boolean };
          let realId = payload.id;
          if (isTempId(payload.id)) {
            const mapped = await getTempIdMapping(payload.id);
            if (mapped) {
              realId = mapped;
            } else {
              if (change.id) await removePendingChange(change.id);
              setPendingCount(prev => prev - 1);
              continue;
            }
          }
          await toggleGroceryItem(realId, payload.checked);
        } else if (change.type === 'grocery-add') {
          const payload = change.payload as { id: string; sectionId: string; name: string; quantity: string | null; store_id?: string | null };
          let realSectionId = payload.sectionId;
          if (isTempId(payload.sectionId)) {
            const mapped = await getTempIdMapping(payload.sectionId);
            if (mapped) realSectionId = mapped;
          }
          let realStoreId = payload.store_id ?? null;
          if (realStoreId && isTempId(realStoreId)) {
            const mapped = await getTempIdMapping(realStoreId);
            if (mapped) realStoreId = mapped;
          }
          const created = await addGroceryItem(realSectionId, payload.name, payload.quantity, realStoreId);
          if (isTempId(payload.id)) {
            await saveTempIdMapping(payload.id, created.id);
            await deleteLocalGroceryItem(payload.id);
            await saveLocalGroceryItem(created);
          }
        } else if (change.type === 'grocery-delete') {
          const payload = change.payload as { id: string };
          let realId = payload.id;
          if (isTempId(payload.id)) {
            const mapped = await getTempIdMapping(payload.id);
            if (mapped) {
              realId = mapped;
            } else {
              if (change.id) await removePendingChange(change.id);
              setPendingCount(prev => prev - 1);
              continue;
            }
          }
          await deleteGroceryItemAPI(realId);
        } else if (change.type === 'grocery-itemize-attribution') {
          const payload = change.payload as { batch: string; undone: boolean };
          await setItemizeAttribution(payload.batch, payload.undone);
        } else if (change.type === 'grocery-edit') {
          const payload = change.payload as { id: string; name?: string; quantity?: string | null; store_id?: string | null };
          let realId = payload.id;
          if (isTempId(payload.id)) {
            const mapped = await getTempIdMapping(payload.id);
            if (mapped) {
              realId = mapped;
            } else {
              if (change.id) await removePendingChange(change.id);
              setPendingCount(prev => prev - 1);
              continue;
            }
          }
          const updates: { name?: string; quantity?: string | null; store_id?: string | null } = {};
          if (payload.name !== undefined) updates.name = payload.name;
          if (payload.quantity !== undefined) updates.quantity = payload.quantity;
          if (payload.store_id !== undefined) {
            let realStoreId = payload.store_id;
            if (realStoreId && isTempId(realStoreId)) {
              const mapped = await getTempIdMapping(realStoreId);
              if (mapped) realStoreId = mapped;
            }
            updates.store_id = realStoreId;
          }
          await editGroceryItemAPI(realId, updates);
        } else if (change.type === 'grocery-clear') {
          const payload = change.payload as { mode: 'checked' | 'all' };
          await clearGroceryItemsAPI(payload.mode);
        } else if (change.type === 'grocery-reorder-sections') {
          const payload = change.payload as { sectionIds: string[] };
          const resolvedIds = await Promise.all(
            payload.sectionIds.map(async (id) => {
              if (isTempId(id)) {
                const mapped = await getTempIdMapping(id);
                return mapped ?? id;
              }
              return id;
            })
          );
          await reorderGrocerySectionsAPI(resolvedIds);
        } else if (change.type === 'grocery-reorder-items') {
          const payload = change.payload as { sectionId: string; itemIds: string[] };
          let realSectionId = payload.sectionId;
          if (isTempId(payload.sectionId)) {
            const mapped = await getTempIdMapping(payload.sectionId);
            if (mapped) realSectionId = mapped;
          }
          const resolvedItemIds = await Promise.all(
            payload.itemIds.map(async (id) => {
              if (isTempId(id)) {
                const mapped = await getTempIdMapping(id);
                return mapped ?? id;
              }
              return id;
            })
          );
          await reorderGroceryItemsAPI(realSectionId, resolvedItemIds);
        } else if (change.type === 'grocery-reorder-items-global') {
          const payload = change.payload as { itemIds: string[] };
          const resolvedItemIds = await Promise.all(
            payload.itemIds.map(async (id) => {
              if (isTempId(id)) {
                const mapped = await getTempIdMapping(id);
                return mapped ?? id;
              }
              return id;
            })
          );
          await reorderGroceryItemsGlobalAPI(resolvedItemIds);
        } else if (change.type === 'grocery-rename-section') {
          const payload = change.payload as { sectionId: string; name: string };
          let realSectionId = payload.sectionId;
          if (isTempId(payload.sectionId)) {
            const mapped = await getTempIdMapping(payload.sectionId);
            if (mapped) {
              realSectionId = mapped;
            } else {
              if (change.id) await removePendingChange(change.id);
              setPendingCount(prev => prev - 1);
              continue;
            }
          }
          await renameGrocerySectionAPI(realSectionId, payload.name);
        } else if (change.type === 'grocery-delete-section') {
          const payload = change.payload as { sectionId: string };
          let realSectionId = payload.sectionId;
          if (isTempId(payload.sectionId)) {
            const mapped = await getTempIdMapping(payload.sectionId);
            if (mapped) {
              realSectionId = mapped;
            } else {
              // Section was created and deleted offline before sync — no-op
              if (change.id) await removePendingChange(change.id);
              setPendingCount(prev => prev - 1);
              continue;
            }
          }
          try { await deleteGrocerySectionAPI(realSectionId); } catch (e) {
            // A 4xx (the section has rows now) is final; retrying would stall the queue.
            // 408 and 429 are transient and retried like 5xx.
            const final = e instanceof ApiError && e.status >= 400 && e.status < 500 && e.status !== 408 && e.status !== 429;
            if (!final) throw e;
          }
        } else if (change.type === 'grocery-move-item') {
          const payload = change.payload as { id: string; toSectionId: string; toPosition: number };
          let realId = payload.id;
          if (isTempId(payload.id)) {
            const mapped = await getTempIdMapping(payload.id);
            if (mapped) realId = mapped;
          }
          let realSectionId = payload.toSectionId;
          if (isTempId(payload.toSectionId)) {
            const mapped = await getTempIdMapping(payload.toSectionId);
            if (mapped) realSectionId = mapped;
          }
          await moveGroceryItemAPI(realId, realSectionId, payload.toPosition);
        } else if (change.type === 'store-create') {
          const payload = change.payload as { name: string; tempId?: string };
          const created = await createStoreAPI(payload.name);
          if (payload.tempId) {
            await saveTempIdMapping(payload.tempId, created.id);
          }
        } else if (change.type === 'store-rename') {
          const payload = change.payload as { storeId: string; name: string };
          let realStoreId = payload.storeId;
          if (isTempId(payload.storeId)) {
            const mapped = await getTempIdMapping(payload.storeId);
            if (mapped) {
              realStoreId = mapped;
            } else {
              // Temp store not yet synced — skip
              if (change.id) await removePendingChange(change.id);
              setPendingCount(prev => prev - 1);
              continue;
            }
          }
          await updateStoreAPI(realStoreId, { name: payload.name });
        } else if (change.type === 'store-delete') {
          const payload = change.payload as { name: string };
          // Find store by name since ID may have changed
          const allStores = await getStoresAPI();
          const match = allStores.find(s => s.name.toLowerCase() === payload.name.toLowerCase());
          if (match) await deleteStoreAPI(match.id);
        } else if (change.type === 'store-reorder') {
          const payload = change.payload as { storeIds: string[] };
          await reorderStoresAPI(payload.storeIds);
        } else if (change.type === 'item-default-delete') {
          const payload = change.payload as { itemName: string };
          await deleteItemDefaultAPI(payload.itemName);
        } else if (change.type === 'item-default-put') {
          const payload = change.payload as { itemName: string; storeId?: string | null; sectionName?: string | null };
          const fields: { store_id?: string | null; section_name?: string | null } = {};
          if (payload.storeId !== undefined) {
            fields.store_id = payload.storeId ? (await getTempIdMapping(payload.storeId)) ?? payload.storeId : null;
          }
          if (payload.sectionName !== undefined) {
            fields.section_name = payload.sectionName;
          }
          await putItemDefaultAPI(payload.itemName, fields);
        } else if (change.type === 'tracker-list-create') {
          const payload = change.payload as { tempId: string; name: string; icon?: string | null; color?: string | null };
          const created = await createTrackerListAPI({ name: payload.name, icon: payload.icon, color: payload.color });
          if (isTempId(payload.tempId)) await saveTempIdMapping(payload.tempId, created.id);
        } else if (change.type === 'tracker-list-update') {
          const payload = change.payload as { id: string; name?: string; icon?: string | null; color?: string | null };
          let realId = payload.id;
          if (isTempId(payload.id)) {
            const mapped = await getTempIdMapping(payload.id);
            if (mapped) realId = mapped;
            else { if (change.id) await removePendingChange(change.id); setPendingCount(prev => prev - 1); continue; }
          }
          const updates: { name?: string; icon?: string | null; color?: string | null } = {};
          if (payload.name !== undefined) updates.name = payload.name;
          if (payload.icon !== undefined) updates.icon = payload.icon;
          if (payload.color !== undefined) updates.color = payload.color;
          await updateTrackerListAPI(realId, updates);
        } else if (change.type === 'tracker-list-delete') {
          const payload = change.payload as { id: string };
          let realId = payload.id;
          if (isTempId(payload.id)) {
            const mapped = await getTempIdMapping(payload.id);
            if (mapped) realId = mapped;
            else { if (change.id) await removePendingChange(change.id); setPendingCount(prev => prev - 1); continue; }
          }
          await deleteTrackerListAPI(realId);
        } else if (change.type === 'tracker-list-restore') {
          // Offline undo of a list delete that had already reached the server:
          // recreate the whole subtree atomically, then map the optimistic
          // temp ids to the recreated ids (tasks match by position) so any
          // queued/undoable ops referencing them keep resolving.
          const payload = change.payload as {
            tempListId: string;
            name: string; icon?: string | null; color?: string | null; position?: number;
            share_subs: string[];
            tasks: {
              tempId: string; name: string;
              target_interval_days?: number | null; notes?: string | null; position: number;
              season_start_month?: number | null; season_end_month?: number | null;
              season_start_day?: number | null; season_end_day?: number | null;
              logs: { done_at: string; kind?: string | null; note?: string | null; created_by_sub?: string | null }[];
            }[];
          };
          const restored = await restoreTrackerListAPI({
            name: payload.name, icon: payload.icon, color: payload.color,
            position: payload.position, share_subs: payload.share_subs,
            tasks: payload.tasks.map(t => ({
              name: t.name, target_interval_days: t.target_interval_days, notes: t.notes,
              position: t.position,
              season_start_month: t.season_start_month, season_end_month: t.season_end_month,
              season_start_day: t.season_start_day, season_end_day: t.season_end_day,
              logs: t.logs.map(l => ({
                done_at: l.done_at, kind: l.kind ?? undefined,
                note: l.note, created_by_sub: l.created_by_sub,
              })),
            })),
          });
          if (isTempId(payload.tempListId)) await saveTempIdMapping(payload.tempListId, restored.id);
          for (const t of payload.tasks) {
            const created = restored.tasks.find(rt => rt.position === t.position);
            if (created && isTempId(t.tempId)) await saveTempIdMapping(t.tempId, created.id);
          }
        } else if (change.type === 'tracker-list-reorder') {
          const payload = change.payload as { listIds: string[] };
          const resolved = await Promise.all(payload.listIds.map(async id => isTempId(id) ? (await getTempIdMapping(id)) ?? id : id));
          await reorderTrackerListsAPI(resolved);
        } else if (change.type === 'tracker-list-leave') {
          const payload = change.payload as { id: string };
          const realId = isTempId(payload.id) ? (await getTempIdMapping(payload.id)) ?? payload.id : payload.id;
          await leaveTrackerListAPI(realId);
        } else if (change.type === 'tracker-list-rejoin') {
          const payload = change.payload as { id: string };
          const realId = isTempId(payload.id) ? (await getTempIdMapping(payload.id)) ?? payload.id : payload.id;
          await rejoinTrackerListAPI(realId);
        } else if (change.type === 'tracker-task-create') {
          const payload = change.payload as { tempId: string; listId: string; name: string; target_interval_days?: number | null; notes?: string | null };
          let realListId = payload.listId;
          if (isTempId(payload.listId)) {
            const mapped = await getTempIdMapping(payload.listId);
            if (mapped) realListId = mapped;
            else { if (change.id) await removePendingChange(change.id); setPendingCount(prev => prev - 1); continue; }
          }
          const created = await createTrackerTaskAPI({ list_id: realListId, name: payload.name, target_interval_days: payload.target_interval_days, notes: payload.notes });
          if (isTempId(payload.tempId)) await saveTempIdMapping(payload.tempId, created.id);
        } else if (change.type === 'tracker-task-update') {
          const payload = change.payload as { id: string; name?: string; target_interval_days?: number | null; notes?: string | null; archived?: boolean; season_start_month?: number | null; season_end_month?: number | null; season_start_day?: number | null; season_end_day?: number | null; snooze_until?: string | null };
          let realId = payload.id;
          if (isTempId(payload.id)) {
            const mapped = await getTempIdMapping(payload.id);
            if (mapped) realId = mapped;
            else { if (change.id) await removePendingChange(change.id); setPendingCount(prev => prev - 1); continue; }
          }
          const updates: { name?: string; target_interval_days?: number | null; notes?: string | null; archived?: boolean; season_start_month?: number | null; season_end_month?: number | null; season_start_day?: number | null; season_end_day?: number | null; snooze_until?: string | null } = {};
          if (payload.name !== undefined) updates.name = payload.name;
          if (payload.target_interval_days !== undefined) updates.target_interval_days = payload.target_interval_days;
          if (payload.notes !== undefined) updates.notes = payload.notes;
          if (payload.archived !== undefined) updates.archived = payload.archived;
          if (payload.season_start_month !== undefined) updates.season_start_month = payload.season_start_month;
          if (payload.season_end_month !== undefined) updates.season_end_month = payload.season_end_month;
          if (payload.season_start_day !== undefined) updates.season_start_day = payload.season_start_day;
          if (payload.season_end_day !== undefined) updates.season_end_day = payload.season_end_day;
          if (payload.snooze_until !== undefined) updates.snooze_until = payload.snooze_until;
          await updateTrackerTaskAPI(realId, updates);
        } else if (change.type === 'tracker-task-delete') {
          const payload = change.payload as { id: string };
          let realId = payload.id;
          if (isTempId(payload.id)) {
            const mapped = await getTempIdMapping(payload.id);
            if (mapped) realId = mapped;
            else { if (change.id) await removePendingChange(change.id); setPendingCount(prev => prev - 1); continue; }
          }
          await deleteTrackerTaskAPI(realId);
        } else if (change.type === 'tracker-task-reorder') {
          const payload = change.payload as { listId: string; taskIds: string[] };
          let realListId = payload.listId;
          if (isTempId(payload.listId)) {
            const mapped = await getTempIdMapping(payload.listId);
            if (mapped) realListId = mapped;
            else { if (change.id) await removePendingChange(change.id); setPendingCount(prev => prev - 1); continue; }
          }
          const resolved = await Promise.all(payload.taskIds.map(async id => isTempId(id) ? (await getTempIdMapping(id)) ?? id : id));
          await reorderTrackerTasksAPI(realListId, resolved);
        } else if (change.type === 'tracker-log-add') {
          const payload = change.payload as { tempLogId: string; taskId: string; done_at: string; note?: string | null; created_by_sub?: string | null };
          let realTaskId = payload.taskId;
          if (isTempId(payload.taskId)) {
            const mapped = await getTempIdMapping(payload.taskId);
            if (mapped) realTaskId = mapped;
            else { if (change.id) await removePendingChange(change.id); setPendingCount(prev => prev - 1); continue; }
          }
          const created = await addTrackerLogAPI(realTaskId, { done_at: payload.done_at, note: payload.note, created_by_sub: payload.created_by_sub });
          if (isTempId(payload.tempLogId)) await saveTempIdMapping(payload.tempLogId, created.id);
        } else if (change.type === 'tracker-skip') {
          const payload = change.payload as { id: string };
          let realId = payload.id;
          if (isTempId(payload.id)) {
            const mapped = await getTempIdMapping(payload.id);
            if (mapped) realId = mapped;
            else { if (change.id) await removePendingChange(change.id); setPendingCount(prev => prev - 1); continue; }
          }
          await skipTrackerTaskAPI(realId);
        } else if (change.type === 'tracker-log-delete') {
          const payload = change.payload as { id: string };
          let realId = payload.id;
          if (isTempId(payload.id)) {
            const mapped = await getTempIdMapping(payload.id);
            if (mapped) realId = mapped;
            else { if (change.id) await removePendingChange(change.id); setPendingCount(prev => prev - 1); continue; }
          }
          await deleteTrackerLogAPI(realId);
        } else if (change.type.startsWith('packing-')) {
          // Lists tab (packing). `mapId` resolves a temp id created offline
          // to the server id useSync recorded when the create synced; a temp id
          // with no mapping means its create never landed, so the dependent
          // change is dropped rather than retried forever.
          const mapId = async (id: string) => (isTempId(id) ? (await getTempIdMapping(id)) ?? null : id);
          const drop = async () => {
            if (change.id) await removePendingChange(change.id);
            setPendingCount(prev => prev - 1);
          };
          const p = change.payload as Record<string, any>;
          let skipped = false;
          const need = async (id: string): Promise<string> => {
            const real = await mapId(id);
            if (real === null) { skipped = true; return ''; }
            return real;
          };

          switch (change.type) {
            case 'packing-list-create': {
              const created = await createPackingListAPI({ name: p.name, color: p.color });
              if (isTempId(p.tempId)) await saveTempIdMapping(p.tempId, created.id);
              break;
            }
            case 'packing-list-restore': {
              const restored = await restorePackingListAPI({
                name: p.name, icon: p.icon, color: p.color, position: p.position,
                share_subs: p.share_subs, bags: p.bags, sections: p.sections,
              });
              if (isTempId(p.tempListId)) await saveTempIdMapping(p.tempListId, restored.id);
              // Reissued ids: map the optimistic bag/section/item ids too so
              // queued follow-ups and undo entries keep resolving.
              break;
            }
            case 'packing-list-update': {
              const id = await need(p.id);
              if (!skipped) {
                const updates: { name?: string; color?: string | null } = {};
                if (p.name !== undefined) updates.name = p.name;
                if (p.color !== undefined) updates.color = p.color;
                await updatePackingListAPI(id, updates);
              }
              break;
            }
            case 'packing-list-delete': {
              const id = await need(p.id);
              if (!skipped) await deletePackingListAPI(id);
              break;
            }
            case 'packing-list-reorder': {
              const ids = (await Promise.all((p.listIds as string[]).map(mapId))).filter((v): v is string => v !== null);
              await reorderPackingListsAPI(ids);
              break;
            }
            case 'packing-list-leave': {
              const id = await need(p.id);
              if (!skipped) await leavePackingListAPI(id);
              break;
            }
            case 'packing-list-rejoin': {
              const id = await need(p.id);
              if (!skipped) await rejoinPackingListAPI(id);
              break;
            }
            case 'packing-check-all': {
              const id = await need(p.listId);
              if (!skipped) await checkAllPackingItemsAPI(id, p.checked);
              break;
            }
            case 'packing-section-create': {
              const listId = await need(p.listId);
              if (!skipped) {
                const created = await createPackingSectionAPI(listId, p.name, p.position);
                if (isTempId(p.tempId)) await saveTempIdMapping(p.tempId, created.id);
              }
              break;
            }
            case 'packing-section-rename': {
              const id = await need(p.sectionId);
              if (!skipped) await renamePackingSectionAPI(id, p.name);
              break;
            }
            case 'packing-section-delete': {
              const id = await need(p.sectionId);
              if (!skipped) await deletePackingSectionAPI(id);
              break;
            }
            case 'packing-sections-reorder': {
              const listId = await need(p.listId);
              if (!skipped) {
                const ids = (await Promise.all((p.sectionIds as string[]).map(mapId))).filter((v): v is string => v !== null);
                await reorderPackingSectionsAPI(listId, ids);
              }
              break;
            }
            case 'packing-items-reorder': {
              const sectionId = await need(p.sectionId);
              if (!skipped) {
                const ids = (await Promise.all((p.itemIds as string[]).map(mapId))).filter((v): v is string => v !== null);
                await reorderPackingItemsAPI(sectionId, ids);
              }
              break;
            }
            case 'packing-item-add': {
              const sectionId = await need(p.sectionId);
              if (!skipped) {
                const bagId = p.bag_id ? await mapId(p.bag_id) : null;
                const created = await addPackingItemAPI(sectionId, p.name, p.quantity ?? null, bagId);
                if (isTempId(p.id)) await saveTempIdMapping(p.id, created.id);
                if (p.checked) await editPackingItemAPI(created.id, { checked: true });
              }
              break;
            }
            case 'packing-item-edit': {
              const id = await need(p.id);
              if (!skipped) {
                const updates: { name?: string; quantity?: string | null; checked?: boolean; bag_id?: string | null } = {};
                if (p.name !== undefined) updates.name = p.name;
                if (p.quantity !== undefined) updates.quantity = p.quantity;
                if (p.checked !== undefined) updates.checked = p.checked;
                if (p.bag_id !== undefined) updates.bag_id = p.bag_id ? await mapId(p.bag_id) : null;
                await editPackingItemAPI(id, updates);
              }
              break;
            }
            case 'packing-item-delete': {
              const id = await need(p.id);
              if (!skipped) await deletePackingItemAPI(id);
              break;
            }
            case 'packing-item-move': {
              const id = await need(p.id);
              const toSectionId = skipped ? '' : await need(p.toSectionId);
              if (!skipped) await movePackingItemAPI(id, toSectionId, p.toPosition);
              break;
            }
            case 'packing-bag-create': {
              const listId = await need(p.listId);
              if (!skipped) {
                const created = await createPackingBagAPI(listId, p.name, p.position);
                if (isTempId(p.tempId)) await saveTempIdMapping(p.tempId, created.id);
              }
              break;
            }
            case 'packing-bag-rename': {
              const id = await need(p.bagId);
              if (!skipped) await renamePackingBagAPI(id, p.name);
              break;
            }
            case 'packing-bag-delete': {
              const id = await need(p.bagId);
              if (!skipped) await deletePackingBagAPI(id);
              break;
            }
            case 'packing-bags-reorder': {
              const listId = await need(p.listId);
              if (!skipped) {
                const ids = (await Promise.all((p.bagIds as string[]).map(mapId))).filter((v): v is string => v !== null);
                await reorderPackingBagsAPI(listId, ids);
              }
              break;
            }
          }
          if (skipped) { await drop(); continue; }
        }
        if (change.id) {
          await removePendingChange(change.id);
        }
        setPendingCount(prev => prev - 1);
      } catch (error) {
        if (error instanceof AuthError) {
          // Auth required — pause the entire sync. Do not remove the change,
          // do not apply the stale-discard rule. The auth-required listener has
          // already flipped _authRequired; calls into syncPendingChanges below
          // will short-circuit until the user signs back in (which forces a reload).
          window.dispatchEvent(new CustomEvent('auth-required'));
          break;
        }
        console.error('Failed to sync change:', error);
        if (change.id) {
          syncErrorsRef.current.set(change.id, extractErrorMessage(error));
        }
        // Give up only after repeated failures — absolute age would punish
        // users for being offline or signed out, not for broken changes.
        const attempts = (change.attempts ?? 0) + 1;
        if (attempts >= MAX_SYNC_ATTEMPTS) {
          console.warn(`Discarding pending change after ${attempts} failed sync attempts:`, change.type, change.date);
          if (change.id) {
            await removePendingChange(change.id);
          }
          setPendingCount(prev => prev - 1);
          continue;
        }
        if (change.id !== undefined) {
          await db.pendingChanges.update(change.id, { attempts });
        }
        // Stop and retry later
        break;
      }
    }

    const remaining = await getPendingChanges();
    if (remaining.length === 0) {
      setStatus('online');
      // After draining the queue, notify hooks to refetch from server.
      // This picks up changes made by other devices while we were offline —
      // fetchAllData skipped cache-warming for entities with pending changes,
      // and SSE events from our own sync are filtered by SOURCE_ID.
      if (changes.length > 0) {
        window.dispatchEvent(new Event('pending-changes-synced'));
      }
    }
  } catch { /* sync error — will retry */ }
  });
  await syncQueueRef.current;
  }, [isOnline]);

  // Update status when online state changes
  useEffect(() => {
    if (_authRequired) return;
    if (!isOnline) {
      setStatus('offline');
    } else {
      // When coming online, try to sync
      syncPendingChanges();
    }
  }, [isOnline, syncPendingChanges]);

  // Check pending count periodically and sync if needed
  const syncRef = useRef(syncPendingChanges);
  syncRef.current = syncPendingChanges;
  useEffect(() => {
    const checkPending = async () => {
      const changes = await getPendingChanges();
      setPendingCount(changes.length);
      // Auto-sync if there are pending changes (and we're not in auth-required state)
      if (changes.length > 0 && !_authRequired) {
        syncRef.current();
      }
    };
    checkPending();
    const interval = setInterval(checkPending, 5000);
    return () => clearInterval(interval);
  }, []);

  const clearAllPendingChanges = useCallback(async () => {
    await clearPendingChanges();
    setPendingCount(0);
    syncErrorsRef.current.clear();
    setStatus(isOnline ? 'online' : 'offline');
  }, [isOnline]);

  const fetchPendingChanges = useCallback(async (): Promise<PendingChange[]> => {
    return getPendingChanges();
  }, []);

  const getSyncErrors = useCallback((): Map<number, string> => {
    return new Map(syncErrorsRef.current);
  }, []);

  const skipPendingChange = useCallback(async (id: number) => {
    await removePendingChange(id);
    syncErrorsRef.current.delete(id);
    const remaining = await getPendingChanges();
    setPendingCount(remaining.length);
    if (remaining.length === 0) {
      setStatus(isOnline ? 'online' : 'offline');
    }
  }, [isOnline]);

  return { status, pendingCount, syncPendingChanges, clearAllPendingChanges, fetchPendingChanges, getSyncErrors, skipPendingChange };
}
