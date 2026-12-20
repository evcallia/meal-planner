import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';
import { useGroceryList, resetGrocerySessionLoaded } from '../useGroceryList';
import type { GrocerySection } from '../../types';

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
  getLocalItemDefaults: vi.fn(() => Promise.resolve([{ item_name: 'onion', store_id: 'st', section_name: 'produce' }])),
  deleteLocalItemDefault: vi.fn(() => Promise.resolve()),
  putLocalItemDefault: vi.fn(() => Promise.resolve()),
  renameLocalItemDefaultSection: vi.fn(() => Promise.resolve()),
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

import { getGroceryList, renameGrocerySection } from '../../api/client';
import { renameLocalItemDefaultSection } from '../../db';
import { useOnlineStatus } from '../useOnlineStatus';

const ts = '2026-01-01T00:00:00Z';
const sections: GrocerySection[] = [
  { id: 's1', name: 'Produce', position: 0, items: [
    { id: 'lime', section_id: 's1', name: 'Lime', quantity: null, checked: false, position: 0, global_position: 0, store_id: null, updated_at: ts },
  ] },
  { id: 's2', name: 'Dairy', position: 1, items: [] },
];

describe('useGroceryList section rename moves item defaults', () => {
  beforeEach(() => {
    resetGrocerySessionLoaded();
    vi.clearAllMocks();
    pushActionCalls.length = 0;
    vi.mocked(useOnlineStatus).mockReturnValue(true);
    vi.mocked(getGroceryList).mockResolvedValue(sections);
    vi.mocked(renameGrocerySection).mockResolvedValue(undefined as never);
  });

  async function loaded() {
    const hook = renderHook(() => useGroceryList());
    await waitFor(() => expect(hook.result.current.loading).toBe(false));
    await waitFor(() => expect(hook.result.current.itemDefaultsMap.get('onion')?.sectionName).toBe('produce'));
    return hook;
  }

  it('renames remembered sections locally and in the cache, and undo/redo follow', async () => {
    const { result } = await loaded();
    await act(async () => { await result.current.renameSection('s1', 'veg'); });
    expect(result.current.itemDefaultsMap.get('onion')).toEqual({ storeId: 'st', sectionName: 'Veg' });
    expect(renameLocalItemDefaultSection).toHaveBeenLastCalledWith('Produce', 'Veg');

    await act(async () => { await pushActionCalls[0].undo(); });
    expect(result.current.itemDefaultsMap.get('onion')?.sectionName).toBe('Produce');
    expect(renameLocalItemDefaultSection).toHaveBeenLastCalledWith('Veg', 'Produce');

    await act(async () => { await pushActionCalls[0].redo(); });
    expect(result.current.itemDefaultsMap.get('onion')?.sectionName).toBe('Veg');
  });

  it('leaves defaults alone while another section keeps the old name', async () => {
    vi.mocked(getGroceryList).mockResolvedValue([...sections, { id: 's3', name: 'produce', position: 2, items: [] }]);
    const { result } = await loaded();
    await act(async () => { await result.current.renameSection('s1', 'Veg'); });
    expect(result.current.itemDefaultsMap.get('onion')?.sectionName).toBe('produce');
    expect(renameLocalItemDefaultSection).not.toHaveBeenCalled();
  });
});
