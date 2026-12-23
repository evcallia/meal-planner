import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { GroceryListView, type GroceryMealie } from '../GroceryListView';

const applyItemize = vi.fn();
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
    batchUpdateStoreId: vi.fn(), itemDefaultsMap: new Map(), removeItemDefault: vi.fn(), applyItemize,
  }),
}));
vi.mock('../../hooks/useStores', () => ({
  useStores: () => ({ stores: [], loading: false, createStore: vi.fn(), renameStore: vi.fn(), removeStore: vi.fn(), reorderStores: vi.fn() }),
}));
const itemizeResult = {
  sections: [{ id: 'new' }], created: ['n1'], bumped: [],
  marked: [{ date: '2026-12-21', line_index: 1, was_itemized: false }],
};
vi.mock('../ItemizeFromMeals', () => ({
  ItemizeFromMeals: ({ onAdded }: { onAdded: (r: unknown, n: number) => void }) => (
    <button onClick={() => onAdded(itemizeResult, 3)}>fake add</button>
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

  it('applies the result through the undoable hook, closes and shows a notice', () => {
    render(<GroceryListView mealie={mealie(true)} />);
    fireEvent.click(screen.getByRole('button', { name: 'Add from meals' }));
    fireEvent.click(screen.getByRole('button', { name: 'fake add' }));

    expect(applyItemize).toHaveBeenCalledWith(itemizeResult);
    expect(screen.queryByRole('button', { name: 'fake add' })).not.toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Added 3 ingredients');
  });

  it('keeps both add buttons on one line so they share a height', () => {
    render(<GroceryListView mealie={mealie(true)} />);
    for (const name of ['Add items', 'Add from meals']) {
      const cls = screen.getByRole('button', { name }).className.split(/\s+/);
      expect(cls).toEqual(expect.arrayContaining(['truncate', 'min-w-0', 'py-3', 'text-sm']));
      expect(cls).not.toContain('flex-1');
    }
  });

  it('labels the header button "From meals" so it fits a phone', () => {
    render(<GroceryListView mealie={mealie(true)} />);
    expect(screen.getByRole('button', { name: 'Add from meals' })).toHaveTextContent(/^From meals$/);
  });
});
