import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';
import { useGroceryList, resetGrocerySessionLoaded } from '../useGroceryList';
import type { GrocerySection } from '../../types';
import type { ItemizeResult } from '../../api/client';

const pushActionCalls: any[] = [];

vi.mock('../../api/client', () => ({
  getGroceryList: vi.fn(),
  replaceGroceryList: vi.fn(),
  toggleGroceryItem: vi.fn(),
  addGroceryItem: vi.fn(),
  deleteGroceryItem: vi.fn(),
  editGroceryItem: vi.fn(),
  clearGroceryItems: vi.fn(),
  reorderGrocerySections: vi.fn(),
  reorderGroceryItems: vi.fn(),
  renameGrocerySection: vi.fn(),
  moveGroceryItem: vi.fn(),
  deleteItemDefault: vi.fn(() => Promise.resolve()),
  putItemDefault: vi.fn(() => Promise.resolve()),
  toggleItemized: vi.fn(() => Promise.resolve({})),
  setItemizeAttribution: vi.fn(),
  createGrocerySection: vi.fn(),
  deleteGrocerySection: vi.fn(),
}));

vi.mock('../../db', () => ({
  generateTempId: vi.fn(() => `temp-${Math.random().toString(36).slice(2)}`),
  queueChange: vi.fn(),
  saveLocalGrocerySections: vi.fn(),
  saveLocalGroceryItems: vi.fn(),
  getLocalGrocerySections: vi.fn(() => Promise.resolve([])),
  getLocalGroceryItems: vi.fn(() => Promise.resolve([])),
  saveLocalGroceryItem: vi.fn(),
  deleteLocalGroceryItem: vi.fn(),
  getPendingChanges: vi.fn(() => Promise.resolve([])),
  saveTempIdMapping: vi.fn(),
  getTempIdMapping: vi.fn(() => Promise.resolve(undefined)),
  isTempId: vi.fn((id: string) => id.startsWith('temp-')),
  getLocalItemDefaults: vi.fn(() => Promise.resolve([])),
  deleteLocalItemDefault: vi.fn(() => Promise.resolve()),
  putLocalItemDefault: vi.fn(() => Promise.resolve()),
}));

vi.mock('../useOnlineStatus', () => ({
  useOnlineStatus: vi.fn(),
}));

vi.mock('../../contexts/UndoContext', () => ({
  useUndo: () => ({
    canUndo: false,
    canRedo: false,
    pushAction: vi.fn((action: any) => { pushActionCalls.push(action); }),
    undo: vi.fn(),
    redo: vi.fn(),
  }),
}));

import {
  getGroceryList,
  addGroceryItem as addGroceryItemAPI,
  deleteGroceryItem as deleteGroceryItemAPI,
  editGroceryItem as editGroceryItemAPI,
  toggleItemized as toggleItemizedAPI,
  setItemizeAttribution as setItemizeAttributionAPI,
  createGrocerySection as createGrocerySectionAPI,
  deleteGrocerySection as deleteGrocerySectionAPI,
} from '../../api/client';
import { queueChange, saveLocalGroceryItem, saveLocalGroceryItems, deleteLocalGroceryItem } from '../../db';
import { useOnlineStatus } from '../useOnlineStatus';

const mockGetGroceryList = vi.mocked(getGroceryList);
const mockAddAPI = vi.mocked(addGroceryItemAPI);
const mockDeleteAPI = vi.mocked(deleteGroceryItemAPI);
const mockEditAPI = vi.mocked(editGroceryItemAPI);
const mockToggleItemized = vi.mocked(toggleItemizedAPI);
const mockAttribution = vi.mocked(setItemizeAttributionAPI);
const mockCreateSection = vi.mocked(createGrocerySectionAPI);
const mockDeleteSection = vi.mocked(deleteGrocerySectionAPI);
const mockQueueChange = vi.mocked(queueChange);
const mockSaveItem = vi.mocked(saveLocalGroceryItem);
const mockSaveItems = vi.mocked(saveLocalGroceryItems);
const mockDeleteLocal = vi.mocked(deleteLocalGroceryItem);
const mockUseOnlineStatus = vi.mocked(useOnlineStatus);

const ts = '2026-01-01T00:00:00Z';
const before: GrocerySection[] = [
  {
    id: 's1', name: 'Produce', position: 0,
    items: [
      { id: 'pepper', section_id: 's1', name: 'Red pepper', quantity: '3', checked: false, position: 0, global_position: 0, store_id: null, updated_at: ts },
      { id: 'lime', section_id: 's1', name: 'Lime', quantity: null, checked: false, position: 1, global_position: 1, store_id: null, updated_at: ts },
    ],
  },
];

// Server answer for itemizing Red pepper ×2, Lime, Shallot ×2 and two meal lines,
// one of which was already itemized.
const result: ItemizeResult = {
  sections: [
    {
      id: 's1', name: 'Produce', position: 0,
      items: [
        { ...before[0].items[0], quantity: '5' },
        { ...before[0].items[1], quantity: '2' },
      ],
    },
    {
      id: 's2', name: 'Uncategorized', position: 1,
      items: [
        { id: 'shallot', section_id: 's2', name: 'Shallot', quantity: '2', checked: false, position: 0, global_position: 2, store_id: 'store-1', updated_at: ts },
      ],
    },
  ],
  created: ['shallot'],
  bumped: [
    { id: 'pepper', previous_quantity: '3' },
    { id: 'lime', previous_quantity: null },
  ],
  marked: [
    { date: '2026-12-21', line_index: 0, was_itemized: false },
    { date: '2026-12-22', line_index: 2, was_itemized: true },
  ],
  batch: 'batch-1',
};

const tacos = { id: 'mealie:a1', title: 'Tacos', count: 1 };

function item(sections: GrocerySection[], id: string) {
  return sections.flatMap(s => s.items).find(i => i.id === id);
}

describe('useGroceryList itemize undo/redo', () => {
  let mealEvents: unknown[];
  const listener = (e: Event) => {
    const detail = (e as CustomEvent).detail;
    if (detail?.type === 'item.updated') mealEvents.push(detail.payload);
  };

  beforeEach(() => {
    resetGrocerySessionLoaded();
    vi.clearAllMocks();
    pushActionCalls.length = 0;
    mealEvents = [];
    mockUseOnlineStatus.mockReturnValue(true);
    mockGetGroceryList.mockResolvedValue(before);
    mockDeleteAPI.mockResolvedValue({ status: 'ok' });
    mockEditAPI.mockResolvedValue(undefined);
    mockAttribution.mockResolvedValue({ sections: before });
    window.addEventListener('meal-planner-realtime', listener);
  });

  afterEach(() => {
    window.removeEventListener('meal-planner-realtime', listener);
  });

  async function itemized() {
    const hook = renderHook(() => useGroceryList());
    await waitFor(() => expect(hook.result.current.loading).toBe(false));
    await act(async () => { await hook.result.current.applyItemize(result); });
    return hook;
  }

  it('applies the result and records one undo entry', async () => {
    const { result: hook } = await itemized();

    expect(item(hook.current.sections, 'shallot')?.quantity).toBe('2');
    expect(item(hook.current.sections, 'pepper')?.quantity).toBe('5');
    expect(pushActionCalls).toHaveLength(1);
    expect(pushActionCalls[0].type).toBe('itemize-groceries');
    expect(mealEvents).toEqual([
      { date: '2026-12-21', line_index: 0, itemized: true },
      { date: '2026-12-22', line_index: 2, itemized: true },
    ]);
  });

  it('undo removes created rows, restores bumped quantities and clears new itemized flags', async () => {
    const { result: hook } = await itemized();
    mealEvents = [];

    await act(async () => { await pushActionCalls[0].undo(); });

    expect(item(hook.current.sections, 'shallot')).toBeUndefined();
    expect(item(hook.current.sections, 'pepper')?.quantity).toBe('3');
    expect(item(hook.current.sections, 'lime')?.quantity).toBeNull();
    expect(mockDeleteAPI).toHaveBeenCalledWith('shallot');
    expect(mockEditAPI).toHaveBeenCalledWith('pepper', { quantity: '3' });
    expect(mockEditAPI).toHaveBeenCalledWith('lime', { quantity: null });
    // Only the line that was not itemized before goes back.
    expect(mockToggleItemized).toHaveBeenCalledTimes(1);
    expect(mockToggleItemized).toHaveBeenCalledWith('2026-12-21', 0, false);
    expect(mealEvents).toEqual([{ date: '2026-12-21', line_index: 0, itemized: false }]);
    expect(mockQueueChange).not.toHaveBeenCalled();
  });

  it('redo re-applies it, and a second undo deletes the re-created row', async () => {
    const { result: hook } = await itemized();
    await act(async () => { await pushActionCalls[0].undo(); });
    vi.clearAllMocks();
    mealEvents = [];
    mockAddAPI.mockResolvedValue({ ...result.sections[1].items[0], id: 'shallot-2' });
    // The server answers with the re-applied list.
    mockAttribution.mockResolvedValue({
      sections: [result.sections[0], { ...result.sections[1], items: [{ ...result.sections[1].items[0], id: 'shallot-2' }] }],
    });

    await act(async () => { await pushActionCalls[0].redo(); });

    expect(mockAddAPI).toHaveBeenCalledWith('s2', 'Shallot', '2', 'store-1');
    expect(item(hook.current.sections, 'shallot-2')?.quantity).toBe('2');
    expect(item(hook.current.sections, 'pepper')?.quantity).toBe('5');
    expect(item(hook.current.sections, 'lime')?.quantity).toBe('2');
    expect(mockEditAPI).toHaveBeenCalledWith('pepper', { quantity: '5' });
    expect(mockEditAPI).toHaveBeenCalledWith('lime', { quantity: '2' });
    expect(mockToggleItemized).toHaveBeenCalledWith('2026-12-21', 0, true);
    expect(mockToggleItemized).toHaveBeenCalledTimes(1);
    expect(mealEvents).toEqual([{ date: '2026-12-21', line_index: 0, itemized: true }]);

    vi.clearAllMocks();
    mockAttribution.mockResolvedValue({ sections: before });
    await act(async () => { await pushActionCalls[0].undo(); });
    expect(mockDeleteAPI).toHaveBeenCalledWith('shallot-2');
    expect(item(hook.current.sections, 'shallot-2')).toBeUndefined();
  });

  it('offline undo and redo queue the same changes', async () => {
    const { result: hook, rerender } = await itemized();
    mockUseOnlineStatus.mockReturnValue(false);
    rerender();

    await act(async () => { await pushActionCalls[0].undo(); });

    expect(mockDeleteAPI).not.toHaveBeenCalled();
    expect(mockEditAPI).not.toHaveBeenCalled();
    expect(mockToggleItemized).not.toHaveBeenCalled();
    expect(mockQueueChange).toHaveBeenCalledWith('grocery-delete', '', { id: 'shallot' });
    expect(mockQueueChange).toHaveBeenCalledWith('grocery-edit', '', { id: 'pepper', quantity: '3' });
    expect(mockQueueChange).toHaveBeenCalledWith('grocery-edit', '', { id: 'lime', quantity: null });
    expect(mockQueueChange).toHaveBeenCalledWith('itemized', '2026-12-21', { lineIndex: 0, itemized: false });
    expect(item(hook.current.sections, 'shallot')).toBeUndefined();

    mockQueueChange.mockClear();
    await act(async () => { await pushActionCalls[0].redo(); });

    expect(mockAddAPI).not.toHaveBeenCalled();
    const add = mockQueueChange.mock.calls.find(c => c[0] === 'grocery-add');
    expect(add?.[2]).toMatchObject({ sectionId: 's2', name: 'Shallot', quantity: '2', store_id: 'store-1' });
    const tempId = (add?.[2] as { id: string }).id;
    expect(tempId).toMatch(/^temp-/);
    expect(item(hook.current.sections, tempId)?.name).toBe('Shallot');
    expect(mockQueueChange).toHaveBeenCalledWith('itemized', '2026-12-21', { lineIndex: 0, itemized: true });

    // Undo after an offline redo targets the queued temp row.
    mockQueueChange.mockClear();
    await act(async () => { await pushActionCalls[0].undo(); });
    expect(mockQueueChange).toHaveBeenCalledWith('grocery-delete', '', { id: tempId });
  });

  it('undo hides the batch attribution last and applies the server list; redo restores it', async () => {
    const { result: hook } = await itemized();
    const order: string[] = [];
    mockDeleteAPI.mockImplementation(async () => { order.push('delete'); return { status: 'ok' }; });
    mockAttribution.mockImplementation(async () => { order.push('attribution'); return { sections: before }; });

    await act(async () => { await pushActionCalls[0].undo(); });
    expect(mockAttribution).toHaveBeenCalledWith('batch-1', true);
    expect(order.at(-1)).toBe('attribution');
    expect(item(hook.current.sections, 'pepper')?.recipes ?? []).toEqual([]);

    const attributed = result.sections.map(s => ({ ...s, items: s.items.map(i => ({ ...i, recipes: [tacos] })) }));
    mockAddAPI.mockResolvedValue({ ...result.sections[1].items[0], id: 'shallot-2' });
    mockAttribution.mockResolvedValue({ sections: attributed });
    await act(async () => { await pushActionCalls[0].redo(); });
    expect(mockAttribution).toHaveBeenLastCalledWith('batch-1', false);
    expect(item(hook.current.sections, 'pepper')?.recipes).toEqual([tacos]);
  });

  it('offline, the attribution change is queued', async () => {
    const { rerender } = await itemized();
    mockUseOnlineStatus.mockReturnValue(false);
    rerender();

    await act(async () => { await pushActionCalls[0].undo(); });
    expect(mockAttribution).not.toHaveBeenCalled();
    expect(mockQueueChange).toHaveBeenCalledWith('grocery-itemize-attribution', '', { batch: 'batch-1', undone: true });

    await act(async () => { await pushActionCalls[0].redo(); });
    expect(mockQueueChange).toHaveBeenCalledWith('grocery-itemize-attribution', '', { batch: 'batch-1', undone: false });
  });

  it('accepts a result without created/bumped from an older server', async () => {
    const hook = renderHook(() => useGroceryList());
    await waitFor(() => expect(hook.result.current.loading).toBe(false));
    const old = { sections: result.sections, marked: [] } as unknown as ItemizeResult;
    await act(async () => { await hook.result.current.applyItemize(old); });
    expect(pushActionCalls).toHaveLength(1);
    await act(async () => { await pushActionCalls[0].undo(); });
    expect(mockDeleteAPI).not.toHaveBeenCalled();
  });

  it('records the undo entry even when the local cache write fails', async () => {
    mockSaveItems.mockRejectedValue(new Error('quota'));
    const hook = renderHook(() => useGroceryList());
    await waitFor(() => expect(hook.result.current.loading).toBe(false));
    await act(async () => { await hook.result.current.applyItemize(result); });
    expect(pushActionCalls).toHaveLength(1);
    expect(item(hook.result.current.sections, 'shallot')).toBeDefined();
    mockSaveItems.mockReset();
  });

  it('a failed cache write for one row does not stop the next', async () => {
    const two: ItemizeResult = {
      ...result,
      sections: [result.sections[0], { ...result.sections[1], items: [
        result.sections[1].items[0],
        { ...result.sections[1].items[0], id: 'mint', name: 'Mint', position: 1 },
      ] }],
      created: ['shallot', 'mint'],
    };
    const hook = renderHook(() => useGroceryList());
    await waitFor(() => expect(hook.result.current.loading).toBe(false));
    await act(async () => { await hook.result.current.applyItemize(two); });
    mockDeleteLocal.mockRejectedValueOnce(new Error('idb'));
    mockAttribution.mockRejectedValue(new Error('offline'));

    await act(async () => { await pushActionCalls[0].undo(); });
    expect(mockDeleteAPI).toHaveBeenCalledWith('shallot');
    expect(mockDeleteAPI).toHaveBeenCalledWith('mint');
    expect(mockEditAPI).toHaveBeenCalledWith('pepper', { quantity: '3' });
  });

  it('writes the whole fresh row to the cache when a quantity goes back', async () => {
    const withRecipes: ItemizeResult = {
      ...result,
      sections: [{ ...result.sections[0], items: [{ ...result.sections[0].items[0], recipes: [tacos] }, result.sections[0].items[1]] }, result.sections[1]],
    };
    const hook = renderHook(() => useGroceryList());
    await waitFor(() => expect(hook.result.current.loading).toBe(false));
    await act(async () => { await hook.result.current.applyItemize(withRecipes); });
    mockSaveItem.mockClear();
    mockAttribution.mockRejectedValue(new Error('offline'));

    await act(async () => { await pushActionCalls[0].undo(); });
    expect(mockSaveItem).toHaveBeenCalledWith(expect.objectContaining({
      id: 'pepper', quantity: '3', checked: false, global_position: 0, recipes: [tacos],
    }));
  });

  it('highlights the rows it touched after undo and redo', async () => {
    await itemized();
    expect(pushActionCalls[0].highlight()).toEqual(['shallot', 'pepper', 'lime']);
    await act(async () => { await pushActionCalls[0].undo(); });
    mockAddAPI.mockResolvedValue({ ...result.sections[1].items[0], id: 'shallot-2' });
    await act(async () => { await pushActionCalls[0].redo(); });
    expect(pushActionCalls[0].highlight()).toEqual(['shallot-2', 'pepper', 'lime']);
  });

  it('merges only recipes from the server list, keeping queued local changes, and caches it', async () => {
    const { result: hook } = await itemized();
    // The delete fails and is queued, so the server still has the row.
    mockDeleteAPI.mockRejectedValue(new Error('502'));
    const server = result.sections.map(s => ({ ...s, items: s.items.map(i => ({ ...i, recipes: i.id === 'lime' ? [tacos] : [] })) }));
    mockAttribution.mockResolvedValue({ sections: server });
    mockSaveItems.mockClear();

    await act(async () => { await pushActionCalls[0].undo(); });
    expect(mockQueueChange).toHaveBeenCalledWith('grocery-delete', '', { id: 'shallot' });
    expect(item(hook.current.sections, 'shallot')).toBeUndefined();
    expect(item(hook.current.sections, 'pepper')?.quantity).toBe('3');
    expect(item(hook.current.sections, 'lime')?.recipes).toEqual([tacos]);
    const cached = mockSaveItems.mock.calls.at(-1)?.[0] ?? [];
    expect(cached.find(i => i.id === 'lime')?.recipes).toEqual([tacos]);
    expect(cached.find(i => i.id === 'shallot')).toBeUndefined();
  });

  describe('when the itemize created a section', () => {
    const withSection: ItemizeResult = { ...result, created_sections: ['s2'] };

    async function itemizedWithSection() {
      const hook = renderHook(() => useGroceryList());
      await waitFor(() => expect(hook.result.current.loading).toBe(false));
      await act(async () => { await hook.result.current.applyItemize(withSection); });
      return hook;
    }

    it('undo removes the emptied section; redo creates it again for the row', async () => {
      const { result: hook } = await itemizedWithSection();
      mockAttribution.mockRejectedValue(new Error('offline'));

      await act(async () => { await pushActionCalls[0].undo(); });
      expect(mockDeleteSection).toHaveBeenCalledWith('s2');
      expect(hook.current.sections.map(s => s.id)).toEqual(['s1']);

      mockCreateSection.mockResolvedValue({ id: 's3', name: 'Uncategorized', position: 1, items: [] });
      mockAddAPI.mockResolvedValue({ ...result.sections[1].items[0], id: 'shallot-2', section_id: 's3' });
      await act(async () => { await pushActionCalls[0].redo(); });
      expect(mockCreateSection).toHaveBeenCalledWith('Uncategorized', 1);
      expect(mockAddAPI).toHaveBeenCalledWith('s3', 'Shallot', '2', 'store-1');
      expect(hook.current.sections.find(s => s.id === 's3')?.items.map(i => i.id)).toEqual(['shallot-2']);

      mockDeleteSection.mockClear();
      await act(async () => { await pushActionCalls[0].undo(); });
      expect(mockDeleteSection).toHaveBeenCalledWith('s3');
    });

    it('offline, the section delete and create are queued', async () => {
      const { result: hook, rerender } = await itemizedWithSection();
      mockUseOnlineStatus.mockReturnValue(false);
      rerender();

      await act(async () => { await pushActionCalls[0].undo(); });
      expect(mockQueueChange).toHaveBeenCalledWith('grocery-delete-section', '', { sectionId: 's2' });

      await act(async () => { await pushActionCalls[0].redo(); });
      const create = mockQueueChange.mock.calls.find(c => c[0] === 'grocery-create-section');
      expect(create?.[2]).toMatchObject({ name: 'Uncategorized', position: 1 });
      const tempSection = (create?.[2] as { tempId: string }).tempId;
      const add = mockQueueChange.mock.calls.find(c => c[0] === 'grocery-add');
      expect(add?.[2]).toMatchObject({ sectionId: tempSection });
      expect(hook.current.sections.find(s => s.id === tempSection)?.items).toHaveLength(1);
    });

    it('a refused section delete keeps the section, is not queued, and refetches', async () => {
      const { result: hook } = await itemizedWithSection();
      mockAttribution.mockRejectedValue(new Error('offline'));
      mockDeleteSection.mockRejectedValue(Object.assign(new Error('API error: 400'), { status: 400 }));
      const fromServer: GrocerySection[] = [before[0], { id: 's2', name: 'Uncategorized', position: 1, items: [
        { id: 'rk-row', section_id: 's2', name: 'Basil', quantity: null, checked: false, position: 0, global_position: 3, store_id: null, updated_at: ts },
      ] }];
      mockGetGroceryList.mockClear();
      mockGetGroceryList.mockResolvedValue(fromServer);

      await act(async () => { await pushActionCalls[0].undo(); });
      expect(mockQueueChange).not.toHaveBeenCalledWith('grocery-delete-section', '', { sectionId: 's2' });
      expect(hook.current.sections.map(s => s.id)).toEqual(['s1', 's2']);
      await waitFor(() => expect(mockGetGroceryList).toHaveBeenCalled());
      await waitFor(() => expect(item(hook.current.sections, 'rk-row')).toBeDefined());
    });

    it.each([
      ['a network failure', new TypeError('Failed to fetch')],
      ['a 408', Object.assign(new Error('API error: 408'), { status: 408 })],
      ['a 429', Object.assign(new Error('API error: 429'), { status: 429 })],
    ])('%s on the section delete is still queued', async (_what, error) => {
      await itemizedWithSection();
      mockAttribution.mockRejectedValue(new Error('offline'));
      mockDeleteSection.mockRejectedValue(error);
      await act(async () => { await pushActionCalls[0].undo(); });
      expect(mockQueueChange).toHaveBeenCalledWith('grocery-delete-section', '', { sectionId: 's2' });
    });

    it('undo keeps a created section that has gained other rows', async () => {
      const { result: hook } = await itemizedWithSection();
      mockAttribution.mockRejectedValue(new Error('offline'));
      await act(async () => {
        await hook.current.addItem('s2', 'Basil');
      });
      await act(async () => { await pushActionCalls[0].undo(); });
      expect(mockDeleteSection).not.toHaveBeenCalled();
      expect(hook.current.sections.map(s => s.id)).toContain('s2');
    });
  });
});
