import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { GroceryListView, type GroceryMealie } from '../GroceryListView';

const sections = [
  { id: 's1', name: 'Produce', position: 0, items: [
    { id: 'i1', section_id: 's1', name: 'Lemon', quantity: null, checked: false, position: 0, global_position: 0, store_id: null, updated_at: '2026-01-01' },
  ] },
];

vi.mock('../../hooks/useGroceryList', () => ({
  useGroceryList: () => ({
    sections, loading: false, mergeList: vi.fn(), toggleItem: vi.fn(), addItem: vi.fn(), deleteItem: vi.fn(),
    editItem: vi.fn(), clearChecked: vi.fn(), clearAll: vi.fn(), reorderSections: vi.fn(), reorderItems: vi.fn(),
    reorderItemsGlobal: vi.fn(), renameSection: vi.fn(), moveItem: vi.fn(), createSection: vi.fn(), deleteSection: vi.fn(),
    batchUpdateStoreId: vi.fn(), itemDefaultsMap: new Map(), removeItemDefault: vi.fn(),
  }),
}));
vi.mock('../../hooks/useStores', () => ({
  useStores: () => ({ stores: [], loading: false, createStore: vi.fn(), renameStore: vi.fn(), removeStore: vi.fn(), reorderStores: vi.fn() }),
}));
vi.mock('../ItemizeFromMeals', () => ({
  ItemizeFromMeals: ({ onAdded }: { onAdded: (s: unknown[], n: number, m: unknown[]) => void }) => (
    <button onClick={() => onAdded([{ id: 'new' }], 3, [{ date: '2026-12-21', line_index: 1 }])}>fake add</button>
  ),
}));

const mealie = (enabled: boolean): GroceryMealie => ({ enabled, recipes: [], sync: vi.fn().mockResolvedValue(true) });

describe('GroceryListView Add from meals', () => {
  beforeEach(() => { vi.clearAllMocks(); });

  it('shows the button only when enabled', () => {
    const { rerender } = render(<GroceryListView mealie={mealie(false)} />);
    expect(screen.queryByRole('button', { name: 'Add from meals' })).not.toBeInTheDocument();
    rerender(<GroceryListView mealie={mealie(true)} />);
    expect(screen.getByRole('button', { name: 'Add from meals' })).toBeInTheDocument();
  });

  it('applies the result like realtime events, closes and shows a notice', () => {
    const events: { type: string; payload: unknown }[] = [];
    const listener = (e: Event) => events.push((e as CustomEvent).detail);
    window.addEventListener('meal-planner-realtime', listener);
    render(<GroceryListView mealie={mealie(true)} />);
    fireEvent.click(screen.getByRole('button', { name: 'Add from meals' }));
    fireEvent.click(screen.getByRole('button', { name: 'fake add' }));
    window.removeEventListener('meal-planner-realtime', listener);

    expect(events).toEqual([
      { type: 'grocery.updated', payload: { action: 'replaced', sections: [{ id: 'new' }] } },
      { type: 'item.updated', payload: { date: '2026-12-21', line_index: 1, itemized: true } },
    ]);
    expect(screen.queryByRole('button', { name: 'fake add' })).not.toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Added 3 ingredients');
  });
});
