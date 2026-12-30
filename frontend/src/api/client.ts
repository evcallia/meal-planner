import { DayData, MealNote, MealItem, UserInfo, CalendarEvent, PantryItem, PantrySection, MealIdea } from '../types';
import { logDuration, logPerf, perfNow } from '../utils/perf';

const API_BASE = '/api';
const API_TIMEOUT = 5000; // 5 second timeout for API requests
export const SOURCE_ID = crypto.randomUUID();

export class AuthError extends Error {
  constructor(message = 'Authentication required') {
    super(message);
    this.name = 'AuthError';
  }
}

export class ApiError extends Error {
  status: number;
  detail: string | null;
  constructor(status: number, detail: string | null = null) {
    super(`API error: ${status}`);
    this.name = 'ApiError';
    this.status = status;
    this.detail = detail;
  }
}

async function errorDetail(response: Response): Promise<string | null> {
  try {
    const body = await response.json();
    return typeof body?.detail === 'string' ? body.detail : null;
  } catch {
    return null;
  }
}

async function fetchAPI<T>(path: string, options?: RequestInit, timeoutMs: number = API_TIMEOUT): Promise<T> {
  const method = options?.method ?? 'GET';
  const requestStart = perfNow();
  let response: Response;

  // Create an AbortController for timeout
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

  // A FormData body needs the browser to set the multipart Content-Type (with boundary).
  const isMultipart = typeof FormData !== 'undefined' && options?.body instanceof FormData;

  try {
    response = await fetch(`${API_BASE}${path}`, {
      ...options,
      headers: {
        ...(isMultipart ? {} : { 'Content-Type': 'application/json' }),
        'X-Source-Id': SOURCE_ID,
        ...options?.headers,
      },
      credentials: 'include',
      signal: controller.signal,
      // Don't follow redirects: an auth proxy (Cloudflare Access) answers
      // expired sessions with a 302 to its login origin, and following it
      // dies as an unclassifiable cross-origin TypeError. With 'manual' the
      // redirect surfaces as an opaqueredirect response we can detect.
      redirect: 'manual',
    });
  } catch (error) {
    clearTimeout(timeoutId);
    logDuration('api.request_error', requestStart, { path, method });
    throw error;
  }

  clearTimeout(timeoutId);

  logDuration('api.request', requestStart, { path, method, status: response.status });

  const contentType = response.headers.get('content-type') ?? '';
  const isHtml = contentType.toLowerCase().startsWith('text/html');

  // Detect auth-required conditions:
  //   - 401 from any path except GET /api/auth/me
  //   - 403 + HTML body (CF challenge denial)
  //   - 2xx + HTML body, excluding 204 (CF interstitial proxied as success)
  //   - any redirect: API endpoints never redirect, so this is an auth proxy
  //     (Cloudflare Access login) intercepting the request
  const is401Protected = response.status === 401 && path !== '/auth/me';
  const is403Html = response.status === 403 && isHtml;
  const is2xxHtml = response.ok && response.status !== 204 && isHtml;
  const isRedirect = response.type === 'opaqueredirect'
    || (response.status >= 300 && response.status < 400);

  if (is401Protected || is403Html || is2xxHtml || isRedirect) {
    window.dispatchEvent(new CustomEvent('auth-required'));
    throw new AuthError();
  }

  // Any successful response proves we're online — notify the status hook
  if (response.ok) {
    window.dispatchEvent(new Event('api-request-succeeded'));
  }

  if (!response.ok) {
    throw new ApiError(response.status, await errorDetail(response));
  }

  if (response.status === 204) {
    logPerf('api.response', { path, method, status: 204 });
    return undefined as T;
  }
  const parseStart = perfNow();
  const data = await response.json();
  logPerf('api.response', { path, method, status: response.status });
  logDuration('api.parse', parseStart, { path, method });
  return data;
}

export async function getDays(startDate: string, endDate: string): Promise<DayData[]> {
  return fetchAPI<DayData[]>(`/days?start_date=${startDate}&end_date=${endDate}`);
}

export async function getEvents(startDate: string, endDate: string, includeHidden: boolean = false, includeHolidays: boolean = true): Promise<Record<string, CalendarEvent[]>> {
  const params = new URLSearchParams({
    start_date: startDate,
    end_date: endDate,
    include_hidden: String(includeHidden),
    include_holidays: String(includeHolidays),
  });
  return fetchAPI<Record<string, CalendarEvent[]>>(`/days/events?${params}`);
}

export async function updateNotes(date: string, notes: string): Promise<MealNote> {
  return fetchAPI<MealNote>(`/days/${date}/notes`, {
    method: 'PUT',
    body: JSON.stringify({ notes }),
  });
}

export async function toggleItemized(date: string, lineIndex: number, itemized: boolean): Promise<MealItem> {
  return fetchAPI<MealItem>(`/days/${date}/items/${lineIndex}`, {
    method: 'PATCH',
    body: JSON.stringify({ itemized }),
  });
}

export async function getCurrentUser(): Promise<UserInfo | null> {
  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), API_TIMEOUT);

    const response = await fetch(`${API_BASE}/auth/me`, {
      credentials: 'include',
      signal: controller.signal,
    });

    clearTimeout(timeoutId);

    if (!response.ok) return null;
    return response.json();
  } catch {
    return null;
  }
}

export async function logout(): Promise<string | null> {
  const res = await fetch(`${API_BASE}/auth/logout`, {
    method: 'POST',
    credentials: 'include',
  });
  if (res.ok) {
    const data = await res.json();
    return data.end_session_url || null;
  }
  return null;
}

export function getLoginUrl(): string {
  return `${API_BASE}/auth/login`;
}

export interface AuthMethods {
  oidc: boolean;
  oidc_name: string;
  password: boolean;
}

// Public endpoint used by the login screen/re-auth modal — plain fetch (no
// fetchAPI) so a 401-adjacent state can't recursively trip auth-required.
export async function getAuthMethods(): Promise<AuthMethods> {
  const res = await fetch(`${API_BASE}/auth/methods`, { credentials: 'include' });
  if (!res.ok) throw new Error('Failed to load auth methods');
  return res.json();
}

export async function loginWithPassword(username: string, password: string): Promise<UserInfo> {
  const res = await fetch(`${API_BASE}/auth/login/password`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    body: JSON.stringify({ username, password }),
  });
  if (!res.ok) {
    let detail = 'Sign-in failed';
    try {
      detail = (await res.json()).detail || detail;
    } catch {
      // non-JSON error body — keep the generic message
    }
    throw new Error(detail);
  }
  return res.json();
}

export async function setPassword(password: string): Promise<void> {
  await fetchAPI<{ status: string }>('/auth/password', {
    method: 'POST',
    body: JSON.stringify({ password }),
  });
}

export async function getPantryList(): Promise<PantrySection[]> {
  return fetchAPI<PantrySection[]>('/pantry');
}

export async function replacePantryList(sections: { name: string; items: { name: string; quantity: number }[] }[]): Promise<PantrySection[]> {
  return fetchAPI<PantrySection[]>('/pantry', {
    method: 'PUT',
    body: JSON.stringify({ sections }),
  });
}

export async function addPantryItem(sectionId: string, name: string, quantity: number = 0): Promise<PantryItem> {
  return fetchAPI<PantryItem>('/pantry/items', {
    method: 'POST',
    body: JSON.stringify({ section_id: sectionId, name, quantity }),
  });
}

export async function updatePantryItem(itemId: string, payload: { name?: string; quantity?: number }): Promise<PantryItem> {
  return fetchAPI<PantryItem>(`/pantry/items/${itemId}`, {
    method: 'PUT',
    body: JSON.stringify(payload),
  });
}

export async function deletePantryItem(itemId: string): Promise<void> {
  await fetchAPI(`/pantry/items/${itemId}`, {
    method: 'DELETE',
  });
}

export async function reorderPantrySections(sectionIds: string[]): Promise<{ status: string }> {
  return fetchAPI<{ status: string }>('/pantry/reorder-sections', {
    method: 'PATCH',
    body: JSON.stringify({ section_ids: sectionIds }),
  });
}

export async function reorderPantryItems(sectionId: string, itemIds: string[]): Promise<{ status: string }> {
  return fetchAPI<{ status: string }>(`/pantry/sections/${sectionId}/reorder-items`, {
    method: 'PATCH',
    body: JSON.stringify({ item_ids: itemIds }),
  });
}

export async function renamePantrySection(sectionId: string, name: string): Promise<PantrySection> {
  return fetchAPI<PantrySection>(`/pantry/sections/${sectionId}`, {
    method: 'PATCH',
    body: JSON.stringify({ name }),
  });
}

export async function clearPantryItems(mode: 'all'): Promise<PantrySection[]> {
  return fetchAPI<PantrySection[]>(`/pantry/items?mode=${mode}`, {
    method: 'DELETE',
  });
}

export async function getMealIdeas(): Promise<MealIdea[]> {
  return fetchAPI<MealIdea[]>('/meal-ideas');
}

export async function createMealIdea(payload: { title: string }): Promise<MealIdea> {
  return fetchAPI<MealIdea>('/meal-ideas', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function updateMealIdea(ideaId: string, payload: { title?: string }): Promise<MealIdea> {
  return fetchAPI<MealIdea>(`/meal-ideas/${ideaId}`, {
    method: 'PUT',
    body: JSON.stringify(payload),
  });
}

export async function deleteMealIdea(ideaId: string): Promise<void> {
  await fetchAPI(`/meal-ideas/${ideaId}`, {
    method: 'DELETE',
  });
}

export interface CalendarCacheStatus {
  last_refresh: string | null;
  cache_start: string | null;
  cache_end: string | null;
  is_refreshing: boolean;
}

export async function getCalendarCacheStatus(): Promise<CalendarCacheStatus> {
  return fetchAPI<CalendarCacheStatus>('/calendar/cache-status');
}

export async function refreshCalendarCache(): Promise<{ message: string }> {
  return fetchAPI<{ message: string }>('/calendar/refresh', {
    method: 'POST',
  });
}

export interface CalendarListResponse {
  available: string[];
  selected: string[];
}

export async function getCalendarList(): Promise<CalendarListResponse> {
  return fetchAPI<CalendarListResponse>('/calendar/list');
}

export interface HiddenCalendarEvent {
  id: string;
  event_uid: string;
  event_date: string;
  calendar_name: string;
  title: string;
  start_time: string;
  end_time: string | null;
  all_day: boolean;
}

export async function getHiddenCalendarEvents(): Promise<HiddenCalendarEvent[]> {
  return fetchAPI<HiddenCalendarEvent[]>('/calendar/hidden');
}

export async function hideCalendarEvent(payload: {
  event_uid: string;
  calendar_name: string;
  title: string;
  start_time: string;
  end_time: string | null;
  all_day: boolean;
}): Promise<HiddenCalendarEvent> {
  return fetchAPI<HiddenCalendarEvent>('/calendar/hidden', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function unhideCalendarEvent(hiddenId: string): Promise<{ status: string }> {
  return fetchAPI<{ status: string }>(`/calendar/hidden/${hiddenId}`, {
    method: 'DELETE',
  });
}

// Grocery API
import type { GrocerySection, GroceryItem, GroceryItemUpdateResult } from '../types';

export async function getGroceryList(): Promise<GrocerySection[]> {
  return fetchAPI<GrocerySection[]>('/grocery');
}

export interface ItemDefault {
  item_name: string;
  store_id: string | null;
  section_name: string | null;
}

export async function getItemDefaults(): Promise<ItemDefault[]> {
  return fetchAPI<ItemDefault[]>('/grocery/item-defaults');
}

export async function deleteItemDefault(itemName: string): Promise<void> {
  await fetchAPI(`/grocery/item-defaults/${encodeURIComponent(itemName)}`, {
    method: 'DELETE',
  });
}

export async function putItemDefault(
  itemName: string,
  fields: { store_id?: string | null; section_name?: string | null },
): Promise<void> {
  // Partial update: only include keys that were explicitly provided so the
  // server preserves the other field.
  const body: Record<string, string | null> = {};
  if (fields.store_id !== undefined) body.store_id = fields.store_id;
  if (fields.section_name !== undefined) body.section_name = fields.section_name;
  await fetchAPI(`/grocery/item-defaults/${encodeURIComponent(itemName)}`, {
    method: 'PUT',
    body: JSON.stringify(body),
  });
}

export async function replaceGroceryList(sections: { name: string; items: { name: string; quantity: string | null; checked?: boolean; store_id?: string | null }[] }[]): Promise<GrocerySection[]> {
  return fetchAPI<GrocerySection[]>('/grocery', {
    method: 'PUT',
    body: JSON.stringify({ sections }),
  });
}

export async function toggleGroceryItem(itemId: string, checked: boolean): Promise<GroceryItem | undefined> {
  return fetchAPI<GroceryItem | undefined>(`/grocery/items/${itemId}`, {
    method: 'PATCH',
    body: JSON.stringify({ checked }),
  });
}

export async function addGroceryItem(sectionId: string, name: string, quantity: string | null = null, storeId: string | null = null): Promise<GroceryItem> {
  return fetchAPI<GroceryItem>('/grocery/items', {
    method: 'POST',
    body: JSON.stringify({ section_id: sectionId, name, quantity, store_id: storeId }),
  });
}

export async function deleteGroceryItem(itemId: string): Promise<{ status: string }> {
  return fetchAPI<{ status: string }>(`/grocery/items/${itemId}`, {
    method: 'DELETE',
  });
}

export async function reorderGrocerySections(sectionIds: string[]): Promise<{ status: string }> {
  return fetchAPI<{ status: string }>('/grocery/reorder-sections', {
    method: 'PATCH',
    body: JSON.stringify({ section_ids: sectionIds }),
  });
}

export async function reorderGroceryItems(sectionId: string, itemIds: string[]): Promise<{ status: string }> {
  return fetchAPI<{ status: string }>(`/grocery/sections/${sectionId}/reorder-items`, {
    method: 'PATCH',
    body: JSON.stringify({ item_ids: itemIds }),
  });
}

// Cross-section flat ordering for the "group by: none" view. itemIds is the
// full ordered list of (unchecked) item ids; the server assigns global_position
// by index. Section-scoped order is untouched.
export async function reorderGroceryItemsGlobal(itemIds: string[]): Promise<{ status: string }> {
  return fetchAPI<{ status: string }>(`/grocery/reorder-items-global`, {
    method: 'PATCH',
    body: JSON.stringify({ item_ids: itemIds }),
  });
}

export async function renameGrocerySection(sectionId: string, name: string): Promise<GrocerySection> {
  return fetchAPI<GrocerySection>(`/grocery/sections/${sectionId}`, {
    method: 'PATCH',
    body: JSON.stringify({ name }),
  });
}

export async function createGrocerySection(name: string, position?: number): Promise<GrocerySection> {
  return fetchAPI<GrocerySection>('/grocery/sections', {
    method: 'POST',
    body: JSON.stringify({ name, position }),
  });
}

export async function deleteGrocerySection(sectionId: string): Promise<void> {
  await fetchAPI(`/grocery/sections/${sectionId}`, { method: 'DELETE' });
}

// Returns undefined on a 204: the server treats a PATCH to an item it can no
// longer find as already-applied rather than a 404 (e.g. Recipe Keeper
// deleted the row behind Meal Planner's back before a queued offline change
// landed) — see handleUpdateGroceryItem. Callers must check before reading
// any property.
export async function editGroceryItem(itemId: string, updates: { name?: string; quantity?: string | null; store_id?: string | null }): Promise<GroceryItemUpdateResult | undefined> {
  return fetchAPI<GroceryItemUpdateResult | undefined>(`/grocery/items/${itemId}`, {
    method: 'PATCH',
    body: JSON.stringify(updates),
  });
}

export async function clearGroceryItems(mode: 'checked' | 'all'): Promise<GrocerySection[]> {
  return fetchAPI<GrocerySection[]>(`/grocery/items?mode=${mode}`, {
    method: 'DELETE',
  });
}

export async function moveGroceryItem(itemId: string, toSectionId: string, toPosition: number): Promise<GroceryItem> {
  return fetchAPI<GroceryItem>(`/grocery/items/${itemId}/move`, {
    method: 'PATCH',
    body: JSON.stringify({ to_section_id: toSectionId, to_position: toPosition }),
  });
}

export async function movePantryItem(itemId: string, toSectionId: string, toPosition: number): Promise<PantryItem> {
  return fetchAPI<PantryItem>(`/pantry/items/${itemId}/move`, {
    method: 'PATCH',
    body: JSON.stringify({ to_section_id: toSectionId, to_position: toPosition }),
  });
}

export async function createPantrySection(name: string): Promise<PantrySection> {
  return fetchAPI<PantrySection>('/pantry/sections', {
    method: 'POST',
    body: JSON.stringify({ name }),
  });
}

export async function deletePantrySection(sectionId: string): Promise<{ status: string }> {
  return fetchAPI<{ status: string }>(`/pantry/sections/${sectionId}`, {
    method: 'DELETE',
  });
}

// Store API
import type { Store } from '../types';

export async function getStores(): Promise<Store[]> {
  return fetchAPI<Store[]>('/stores');
}

export async function createStore(name: string): Promise<Store> {
  return fetchAPI<Store>('/stores', {
    method: 'POST',
    body: JSON.stringify({ name }),
  });
}

export async function updateStore(storeId: string, updates: { name?: string; position?: number }): Promise<Store> {
  return fetchAPI<Store>(`/stores/${storeId}`, {
    method: 'PATCH',
    body: JSON.stringify(updates),
  });
}

export async function deleteStore(storeId: string): Promise<{ status: string }> {
  return fetchAPI<{ status: string }>(`/stores/${storeId}`, {
    method: 'DELETE',
  });
}

export async function reorderStores(storeIds: string[]): Promise<{ status: string }> {
  return fetchAPI<{ status: string }>('/stores/reorder', {
    method: 'PATCH',
    body: JSON.stringify({ store_ids: storeIds }),
  });
}

// Tracker / Lists API
import type { TrackerList, TrackerTask, TrackerLog, DirectoryUser } from '../types';

export async function getTrackerLists(): Promise<TrackerList[]> {
  return fetchAPI<TrackerList[]>('/tracker');
}

export async function createTrackerList(payload: { name: string; icon?: string | null; color?: string | null }): Promise<TrackerList> {
  return fetchAPI<TrackerList>('/tracker/lists', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export interface TrackerListRestorePayload {
  name: string;
  icon?: string | null;
  color?: string | null;
  position?: number | null;
  share_subs?: string[];
  tasks?: {
    name: string;
    target_interval_days?: number | null;
    notes?: string | null;
    position?: number;
    season_start_month?: number | null;
    season_end_month?: number | null;
    season_start_day?: number | null;
    season_end_day?: number | null;
    logs?: { done_at?: string | null; kind?: string; note?: string | null; created_by_sub?: string | null }[];
  }[];
}

export async function restoreTrackerList(payload: TrackerListRestorePayload): Promise<TrackerList> {
  return fetchAPI<TrackerList>('/tracker/lists/restore', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function updateTrackerList(listId: string, payload: { name?: string; icon?: string | null; color?: string | null }): Promise<TrackerList> {
  return fetchAPI<TrackerList>(`/tracker/lists/${listId}`, {
    method: 'PATCH',
    body: JSON.stringify(payload),
  });
}

export async function deleteTrackerList(listId: string): Promise<void> {
  await fetchAPI(`/tracker/lists/${listId}`, { method: 'DELETE' });
}

export async function reorderTrackerLists(listIds: string[]): Promise<{ status: string }> {
  return fetchAPI<{ status: string }>('/tracker/reorder-lists', {
    method: 'PATCH',
    body: JSON.stringify({ list_ids: listIds }),
  });
}

export async function addTrackerShare(listId: string, payload: { email?: string; sub?: string }): Promise<TrackerList> {
  return fetchAPI<TrackerList>(`/tracker/lists/${listId}/shares`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function leaveTrackerList(listId: string): Promise<void> {
  await fetchAPI(`/tracker/lists/${listId}/leave`, { method: 'POST' });
}

export async function rejoinTrackerList(listId: string): Promise<TrackerList> {
  return fetchAPI<TrackerList>(`/tracker/lists/${listId}/rejoin`, { method: 'POST' });
}

export async function removeTrackerShare(listId: string, shareSub: string): Promise<TrackerList> {
  return fetchAPI<TrackerList>(`/tracker/lists/${listId}/shares/${encodeURIComponent(shareSub)}`, {
    method: 'DELETE',
  });
}

export async function createTrackerTask(payload: { list_id: string; name: string; target_interval_days?: number | null; notes?: string | null; season_start_month?: number | null; season_end_month?: number | null; season_start_day?: number | null; season_end_day?: number | null }): Promise<TrackerTask> {
  return fetchAPI<TrackerTask>('/tracker/tasks', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function updateTrackerTask(taskId: string, payload: { name?: string; target_interval_days?: number | null; notes?: string | null; archived?: boolean; season_start_month?: number | null; season_end_month?: number | null; season_start_day?: number | null; season_end_day?: number | null; snooze_until?: string | null }): Promise<TrackerTask> {
  return fetchAPI<TrackerTask>(`/tracker/tasks/${taskId}`, {
    method: 'PATCH',
    body: JSON.stringify(payload),
  });
}

export async function skipTrackerTask(taskId: string): Promise<TrackerTask> {
  return fetchAPI<TrackerTask>(`/tracker/tasks/${taskId}/skip`, { method: 'POST' });
}

export async function deleteTrackerTask(taskId: string): Promise<void> {
  await fetchAPI(`/tracker/tasks/${taskId}`, { method: 'DELETE' });
}

export async function reorderTrackerTasks(listId: string, taskIds: string[]): Promise<{ status: string }> {
  return fetchAPI<{ status: string }>(`/tracker/lists/${listId}/reorder-tasks`, {
    method: 'PATCH',
    body: JSON.stringify({ task_ids: taskIds }),
  });
}

export async function getTrackerLogs(taskId: string): Promise<TrackerLog[]> {
  return fetchAPI<TrackerLog[]>(`/tracker/tasks/${taskId}/logs`);
}

export async function addTrackerLog(taskId: string, payload: { done_at?: string; note?: string | null; created_by_sub?: string | null; kind?: string }): Promise<TrackerLog> {
  return fetchAPI<TrackerLog>(`/tracker/tasks/${taskId}/logs`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function deleteTrackerLog(logId: string): Promise<void> {
  await fetchAPI(`/tracker/logs/${logId}`, { method: 'DELETE' });
}

// Lists tab (packing) API
import type { PackingList, PackingSection, PackingItem, PackingBag } from '../types';

export async function getPackingLists(): Promise<PackingList[]> {
  return fetchAPI<PackingList[]>('/packing');
}

export async function createPackingList(payload: { name: string; icon?: string | null; color?: string | null }): Promise<PackingList> {
  return fetchAPI<PackingList>('/packing/lists', { method: 'POST', body: JSON.stringify(payload) });
}

export interface PackingListRestorePayload {
  name: string;
  icon?: string | null;
  color?: string | null;
  position?: number | null;
  share_subs?: string[];
  bags?: { name: string; position: number }[];
  sections?: {
    name: string;
    position: number;
    items: { name: string; quantity: string | null; checked: boolean; position: number; bag_name?: string | null }[];
  }[];
}

export async function restorePackingList(payload: PackingListRestorePayload): Promise<PackingList> {
  return fetchAPI<PackingList>('/packing/lists/restore', { method: 'POST', body: JSON.stringify(payload) });
}

export async function updatePackingList(listId: string, payload: { name?: string; icon?: string | null; color?: string | null }): Promise<PackingList> {
  return fetchAPI<PackingList>(`/packing/lists/${listId}`, { method: 'PATCH', body: JSON.stringify(payload) });
}

export async function deletePackingList(listId: string): Promise<void> {
  await fetchAPI(`/packing/lists/${listId}`, { method: 'DELETE' });
}

export async function reorderPackingLists(listIds: string[]): Promise<{ status: string }> {
  return fetchAPI<{ status: string }>('/packing/reorder-lists', {
    method: 'PATCH', body: JSON.stringify({ list_ids: listIds }),
  });
}

export async function addPackingShare(listId: string, payload: { email?: string; sub?: string }): Promise<PackingList> {
  return fetchAPI<PackingList>(`/packing/lists/${listId}/shares`, { method: 'POST', body: JSON.stringify(payload) });
}

export async function removePackingShare(listId: string, shareSub: string): Promise<PackingList> {
  return fetchAPI<PackingList>(`/packing/lists/${listId}/shares/${encodeURIComponent(shareSub)}`, { method: 'DELETE' });
}

export async function leavePackingList(listId: string): Promise<void> {
  await fetchAPI(`/packing/lists/${listId}/leave`, { method: 'POST' });
}

export async function rejoinPackingList(listId: string): Promise<PackingList> {
  return fetchAPI<PackingList>(`/packing/lists/${listId}/rejoin`, { method: 'POST' });
}

export async function checkAllPackingItems(listId: string, checked: boolean): Promise<PackingList> {
  return fetchAPI<PackingList>(`/packing/lists/${listId}/check-all`, {
    method: 'POST', body: JSON.stringify({ checked }),
  });
}

export async function createPackingSection(listId: string, name: string, position?: number): Promise<PackingSection> {
  return fetchAPI<PackingSection>(`/packing/lists/${listId}/sections`, {
    method: 'POST', body: JSON.stringify({ name, position }),
  });
}

export async function renamePackingSection(sectionId: string, name: string): Promise<PackingSection> {
  return fetchAPI<PackingSection>(`/packing/sections/${sectionId}`, {
    method: 'PATCH', body: JSON.stringify({ name }),
  });
}

export async function deletePackingSection(sectionId: string): Promise<void> {
  await fetchAPI(`/packing/sections/${sectionId}`, { method: 'DELETE' });
}

export async function reorderPackingSections(listId: string, sectionIds: string[]): Promise<{ status: string }> {
  return fetchAPI<{ status: string }>(`/packing/lists/${listId}/reorder-sections`, {
    method: 'PATCH', body: JSON.stringify({ section_ids: sectionIds }),
  });
}

export async function reorderPackingItems(sectionId: string, itemIds: string[]): Promise<{ status: string }> {
  return fetchAPI<{ status: string }>(`/packing/sections/${sectionId}/reorder-items`, {
    method: 'PATCH', body: JSON.stringify({ item_ids: itemIds }),
  });
}

export async function addPackingItem(sectionId: string, name: string, quantity: string | null = null, bagId: string | null = null): Promise<PackingItem> {
  return fetchAPI<PackingItem>('/packing/items', {
    method: 'POST', body: JSON.stringify({ section_id: sectionId, name, quantity, bag_id: bagId }),
  });
}

export async function editPackingItem(itemId: string, updates: { name?: string; quantity?: string | null; checked?: boolean; bag_id?: string | null }): Promise<PackingItem> {
  return fetchAPI<PackingItem>(`/packing/items/${itemId}`, { method: 'PATCH', body: JSON.stringify(updates) });
}

export async function deletePackingItem(itemId: string): Promise<{ status: string }> {
  return fetchAPI<{ status: string }>(`/packing/items/${itemId}`, { method: 'DELETE' });
}

export async function movePackingItem(itemId: string, toSectionId: string, toPosition: number): Promise<PackingItem> {
  return fetchAPI<PackingItem>(`/packing/items/${itemId}/move`, {
    method: 'PATCH', body: JSON.stringify({ to_section_id: toSectionId, to_position: toPosition }),
  });
}

export async function createPackingBag(listId: string, name: string, position?: number): Promise<PackingBag> {
  return fetchAPI<PackingBag>(`/packing/lists/${listId}/bags`, {
    method: 'POST', body: JSON.stringify({ name, position }),
  });
}

export async function renamePackingBag(bagId: string, name: string): Promise<PackingBag> {
  return fetchAPI<PackingBag>(`/packing/bags/${bagId}`, { method: 'PATCH', body: JSON.stringify({ name }) });
}

export async function deletePackingBag(bagId: string): Promise<void> {
  await fetchAPI(`/packing/bags/${bagId}`, { method: 'DELETE' });
}

export async function reorderPackingBags(listId: string, bagIds: string[]): Promise<{ status: string }> {
  return fetchAPI<{ status: string }>(`/packing/lists/${listId}/reorder-bags`, {
    method: 'PATCH', body: JSON.stringify({ bag_ids: bagIds }),
  });
}

export async function getUsers(): Promise<DirectoryUser[]> {
  return fetchAPI<DirectoryUser[]>('/users');
}

export async function getSettings(): Promise<{ settings: Record<string, unknown>; updated_at: string | null }> {
  return fetchAPI<{ settings: Record<string, unknown>; updated_at: string | null }>('/settings');
}

export async function putSettings(settings: Record<string, unknown>, updatedAt: string): Promise<{ settings: Record<string, unknown>; updated_at: string }> {
  return fetchAPI<{ settings: Record<string, unknown>; updated_at: string }>('/settings', {
    method: 'PUT',
    body: JSON.stringify({ settings, updated_at: updatedAt }),
  });
}

// Push notification API

export async function getPushPublicKey(): Promise<{ key: string }> {
  return fetchAPI<{ key: string }>('/push/public-key');
}

export async function savePushSubscription(subscription: PushSubscriptionJSON): Promise<{ status: string }> {
  return fetchAPI<{ status: string }>('/push/subscriptions', {
    method: 'POST',
    body: JSON.stringify(subscription),
  });
}

export async function deletePushSubscription(endpoint: string): Promise<void> {
  await fetchAPI('/push/subscriptions', {
    method: 'DELETE',
    body: JSON.stringify({ endpoint }),
  });
}

export interface PushTestResult {
  endpoint: string;
  status?: number;
  error?: string;
}

export async function sendTestPushNotification(): Promise<{ sent: number; results: PushTestResult[] }> {
  return fetchAPI<{ sent: number; results: PushTestResult[] }>('/push/test', { method: 'POST' });
}

// Activity feed API

export interface ActivityEntry {
  id: string;
  at: string;
  actor_name: string;
  category: string;
  detail: string;
  list_name?: string;
  list_id?: string;
  task_id?: string;
}

export async function getActivity(): Promise<{ entries: ActivityEntry[]; last_seen: string | null }> {
  return fetchAPI<{ entries: ActivityEntry[]; last_seen: string | null }>('/activity');
}

export async function markActivitySeen(): Promise<{ status: string; seen_at: string }> {
  return fetchAPI<{ status: string; seen_at: string }>('/activity/seen', { method: 'POST' });
}

// Recipe Keeper sync API. The household connection (server config, not
// per-user) mirrors one Recipe Keeper shopping list into the grocery list —
// see CLAUDE.md "Recipe Keeper Sync". `enabled: false` means the backend has
// no credentials configured; every endpoint still responds (status 200 /
// errors), so the UI can render a clean "not configured" state.

export interface RecipeKeeperListOption {
  id: string;
  name: string;
}

export interface RecipeKeeperStatus {
  enabled: boolean;
  last_sync: string | null;
  last_error: string;
  auth_failed: boolean;
  selected_list_id: string;
  selected_list_name: string;
  // Household-global pause switch: while true, nothing syncs in either
  // direction (no polling, no reconcile kicks, no manual sync) — a safety
  // valve so shopping can continue through a misbehaving sync. See
  // CLAUDE.md "Recipe Keeper Sync".
  paused: boolean;
  // True while a grocery drain is in flight. POST /recipe-keeper/sync
  // returns 202 as soon as it has kicked one — a full drain outlives
  // API_TIMEOUT — so a caller that wants the outcome polls the status
  // endpoint until this clears.
  syncing: boolean;
}

export async function getRecipeKeeperStatus(): Promise<RecipeKeeperStatus> {
  return fetchAPI<RecipeKeeperStatus>('/recipe-keeper/status');
}

export async function getRecipeKeeperLists(): Promise<RecipeKeeperListOption[]> {
  return fetchAPI<RecipeKeeperListOption[]>('/recipe-keeper/lists');
}

// Selecting an already-selected-before list resets its links/tombstones/
// watermark server-side for a clean re-import — the caller should warn
// before switching away from a list that's already set.
export async function selectRecipeKeeperList(listId: string): Promise<RecipeKeeperStatus> {
  return fetchAPI<RecipeKeeperStatus>('/recipe-keeper/list', {
    method: 'PUT',
    body: JSON.stringify({ list_id: listId }),
  });
}

export async function syncRecipeKeeperNow(): Promise<RecipeKeeperStatus> {
  return fetchAPI<RecipeKeeperStatus>('/recipe-keeper/sync', { method: 'POST' });
}

// Resuming (paused: false) kicks an immediate sync server-side — nothing
// further to do here once the promise resolves.
export async function setRecipeKeeperPaused(paused: boolean): Promise<RecipeKeeperStatus> {
  return fetchAPI<RecipeKeeperStatus>('/recipe-keeper/paused', {
    method: 'PUT',
    body: JSON.stringify({ paused }),
  });
}

export type RecipeImportState = 'queued' | 'reading' | 'creating' | 'failed' | 'done';

export interface RecipeImportJob {
  id: string;
  state: RecipeImportState;
  book: string | null;
  error: string | null;
  created_at: string;
  recipe_urls: string[];
  titles?: string[];
}

const RECIPE_IMPORT_UPLOAD_TIMEOUT = 120000;

export async function uploadRecipeImport(images: Blob[], book: string): Promise<{ id: string }> {
  const form = new FormData();
  images.forEach((image, i) => form.append('images', image, `page-${i + 1}.jpg`));
  if (book) form.append('book', book);
  return fetchAPI<{ id: string }>('/recipe-imports', { method: 'POST', body: form }, RECIPE_IMPORT_UPLOAD_TIMEOUT);
}

export async function getRecipeImportStatus(): Promise<{ enabled: boolean }> {
  return fetchAPI<{ enabled: boolean }>('/recipe-imports/status');
}

export async function listRecipeImports(): Promise<RecipeImportJob[]> {
  return fetchAPI<RecipeImportJob[]>('/recipe-imports');
}

export async function retryRecipeImport(id: string): Promise<void> {
  return fetchAPI<void>(`/recipe-imports/${encodeURIComponent(id)}/retry`, { method: 'POST' });
}

export interface MealieRecipe {
  id: string;
  slug: string;
  name: string;
}

export async function getMealieStatus(): Promise<{ enabled: boolean; public_url: string }> {
  return fetchAPI<{ enabled: boolean; public_url: string }>('/mealie/status');
}

export async function listMealieRecipes(): Promise<MealieRecipe[]> {
  return fetchAPI<MealieRecipe[]>('/mealie/recipes');
}

export async function syncMealieRecipes(force: boolean = false): Promise<{ synced: boolean; count: number }> {
  return fetchAPI<{ synced: boolean; count: number }>(`/mealie/recipes/sync${force ? '?force=1' : ''}`, { method: 'POST' });
}

// labels[i] is lines[i]'s Mealie food label ("" for none); older servers omit it.
// A recipe referenced by an ingredient line; error is 'not_found', 'failed', 'too_deep' or
// 'too_many' when unread. hint is the referencing line; path names the sub-recipes above it.
export interface MealieSubrecipe {
  id: string;
  name: string;
  hint?: string;
  path?: string[];
  lines: string[];
  labels?: string[];
  quantities?: number[];
  details?: string[];
  headers?: string[];
  plurals?: string[];
  error?: string;
}

// quantities: a whole-item count per line, 0 when the line carries none.
// details: a parsed line's full text with measurements, "" when none.
// headers: the section title or header line shown above a line, "" when none.
// plurals: the food's plural name, shown for a count above one; "" when none.
export interface MealieIngredients {
  lines: string[];
  labels?: string[];
  quantities?: number[];
  details?: string[];
  headers?: string[];
  plurals?: string[];
  subrecipes?: MealieSubrecipe[];
}

// ref: the id is a referenced recipe, which may not be in the synced table.
export async function getMealieIngredients(id: string, opts?: { ref?: boolean }): Promise<MealieIngredients> {
  const q = opts?.ref ? '?ref=1' : '';
  return fetchAPI<MealieIngredients>(`/mealie/recipes/${encodeURIComponent(id)}/ingredients${q}`);
}

// created/bumped/marked/batch are what undo reverses; marked holds only the meal lines that exist.
export interface ItemizeResult {
  sections: GrocerySection[];
  created: string[];
  bumped: { id: string; previous_quantity: string | null }[];
  marked: { date: string; line_index: number; was_itemized: boolean }[];
  // Names the recipe attribution this request added.
  batch: string;
  // Sections created to hold new rows; optional for older servers.
  created_sections?: string[];
}

// Hides (undone) or restores the recipe attribution one itemize added.
export async function setItemizeAttribution(batch: string, undone: boolean): Promise<{ sections: GrocerySection[] }> {
  return fetchAPI<{ sections: GrocerySection[] }>(`/grocery/itemize/${batch}`, { method: 'PATCH', body: JSON.stringify({ undone }) });
}

export async function itemizeGroceries(body: {
  // quantity: units to add, omitted for one.
  items: { name: string; recipe_id: string; recipe_name: string; category?: string; quantity?: number }[];
  meals: { date: string; line_index: number }[];
}): Promise<ItemizeResult> {
  return fetchAPI<ItemizeResult>('/grocery/itemize', { method: 'POST', body: JSON.stringify(body) });
}
