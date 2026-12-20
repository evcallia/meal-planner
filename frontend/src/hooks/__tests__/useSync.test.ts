import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';
import { useSync, __resetAuthRequiredForTests } from '../useSync';

// Mock dependencies
vi.mock('../useOnlineStatus', () => ({
  useOnlineStatus: vi.fn()
}));

vi.mock('../../db', () => ({
  getPendingChanges: vi.fn(),
  removePendingChange: vi.fn(),
  isTempId: vi.fn(),
  saveTempIdMapping: vi.fn(),
  getTempIdMapping: vi.fn(),
  deleteLocalPantryItem: vi.fn(),
  saveLocalPantryItem: vi.fn(),
  deleteLocalMealIdea: vi.fn(),
  saveLocalMealIdea: vi.fn(),
  updateLocalHiddenEventId: vi.fn(),
  deleteLocalHiddenEvent: vi.fn(),
  db: {
    pendingChanges: {
      toArray: vi.fn(),
      update: vi.fn(),
    },
  },
}));

vi.mock('../../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/client')>();
  return {
    ...actual,
    updateNotes: vi.fn(),
    toggleItemized: vi.fn(),
    setItemizeAttribution: vi.fn(),
    deleteGrocerySection: vi.fn(),
    addPantryItem: vi.fn(),
    updatePantryItem: vi.fn(),
    deletePantryItem: vi.fn(),
    replacePantryList: vi.fn(),
    reorderPantrySections: vi.fn(),
    reorderPantryItems: vi.fn(),
    renamePantrySection: vi.fn(),
    createMealIdea: vi.fn(),
    updateMealIdea: vi.fn(),
    deleteMealIdea: vi.fn(),
    hideCalendarEvent: vi.fn(),
    unhideCalendarEvent: vi.fn(),
  };
});

import { useOnlineStatus } from '../useOnlineStatus';
import {
  getPendingChanges,
  removePendingChange,
  isTempId,
  saveTempIdMapping,
  getTempIdMapping,
  deleteLocalPantryItem,
  saveLocalPantryItem,
  deleteLocalMealIdea,
  saveLocalMealIdea,
  updateLocalHiddenEventId,
  deleteLocalHiddenEvent,
  db,
} from '../../db';
import {
  updateNotes,
  toggleItemized,
  addPantryItem,
  updatePantryItem,
  deletePantryItem,
  createMealIdea,
  updateMealIdea,
  deleteMealIdea,
  hideCalendarEvent,
  unhideCalendarEvent,
} from '../../api/client';

describe('useSync', () => {
  const mockUseOnlineStatus = vi.mocked(useOnlineStatus);
  const mockGetPendingChanges = vi.mocked(getPendingChanges);
  const mockRemovePendingChange = vi.mocked(removePendingChange);
  const mockUpdateNotes = vi.mocked(updateNotes);
  const mockToggleItemized = vi.mocked(toggleItemized);
  const mockIsTempId = vi.mocked(isTempId);
  const mockSaveTempIdMapping = vi.mocked(saveTempIdMapping);
  const mockGetTempIdMapping = vi.mocked(getTempIdMapping);
  const mockDeleteLocalPantryItem = vi.mocked(deleteLocalPantryItem);
  const mockSaveLocalPantryItem = vi.mocked(saveLocalPantryItem);
  const mockDeleteLocalMealIdea = vi.mocked(deleteLocalMealIdea);
  const mockSaveLocalMealIdea = vi.mocked(saveLocalMealIdea);
  const mockAddPantryItem = vi.mocked(addPantryItem);
  const mockUpdatePantryItem = vi.mocked(updatePantryItem);
  const mockDeletePantryItem = vi.mocked(deletePantryItem);
  const mockCreateMealIdea = vi.mocked(createMealIdea);
  const mockUpdateMealIdea = vi.mocked(updateMealIdea);
  const mockDeleteMealIdea = vi.mocked(deleteMealIdea);
  const mockUpdateLocalHiddenEventId = vi.mocked(updateLocalHiddenEventId);
  const mockDeleteLocalHiddenEvent = vi.mocked(deleteLocalHiddenEvent);
  const mockHideCalendarEvent = vi.mocked(hideCalendarEvent);
  const mockUnhideCalendarEvent = vi.mocked(unhideCalendarEvent);

  beforeEach(() => {
    __resetAuthRequiredForTests();
    vi.clearAllMocks();
    mockGetPendingChanges.mockResolvedValue([]);
  });

  const setupSyncQueue = (sequence: Array<Array<unknown>>) => {
    let inSync = false;
    const queue = [...sequence];
    mockGetPendingChanges.mockImplementation(() => Promise.resolve(inSync ? (queue.shift() ?? []) : []));
    return async (fn: () => Promise<void>) => {
      inSync = true;
      try {
        await fn();
      } finally {
        inSync = false;
      }
    };
  };

  it('should initialize with offline status when not online', () => {
    mockUseOnlineStatus.mockReturnValue(false);

    const { result } = renderHook(() => useSync());

    expect(result.current.status).toBe('offline');
    expect(result.current.pendingCount).toBe(0);
  });

  it('should initialize with online status when online', () => {
    mockUseOnlineStatus.mockReturnValue(true);

    const { result } = renderHook(() => useSync());

    expect(result.current.status).toBe('online');
    expect(result.current.pendingCount).toBe(0);
  });

  it('should sync notes changes when online', async () => {
    mockUseOnlineStatus.mockReturnValue(true);
    
    const mockChanges = [
      {
        id: 1,
        type: 'notes' as const,
        date: '2024-01-01',
        payload: { notes: 'Test notes' },
        createdAt: Date.now()
      }
    ];

    mockGetPendingChanges.mockResolvedValue(mockChanges);
    mockUpdateNotes.mockResolvedValue({
      id: '123',
      date: '2024-01-01',
      notes: 'Test notes'
    });

    const { result } = renderHook(() => useSync());

    await waitFor(() => {
      expect(mockUpdateNotes).toHaveBeenCalledWith('2024-01-01', 'Test notes');
      expect(mockRemovePendingChange).toHaveBeenCalledWith(1);
    });
  });

  it('should sync itemized changes when online', async () => {
    mockUseOnlineStatus.mockReturnValue(true);
    
    const mockChanges = [
      {
        id: 2,
        type: 'itemized' as const,
        date: '2024-01-01',
        payload: { lineIndex: 0, itemized: true },
        createdAt: Date.now()
      }
    ];

    mockGetPendingChanges.mockResolvedValue(mockChanges);
    mockToggleItemized.mockResolvedValue({
      id: '456',
      line_index: 0,
      itemized: true
    });

    const { result } = renderHook(() => useSync());

    await waitFor(() => {
      expect(mockToggleItemized).toHaveBeenCalledWith('2024-01-01', 0, true);
      expect(mockRemovePendingChange).toHaveBeenCalledWith(2);
    });
  });

  it('should sync itemize attribution changes when online', async () => {
    mockUseOnlineStatus.mockReturnValue(true);
    mockGetPendingChanges.mockResolvedValue([
      { id: 9, type: 'grocery-itemize-attribution' as const, date: '', payload: { batch: 'b1', undone: true }, createdAt: Date.now() },
    ]);
    const { setItemizeAttribution } = await import('../../api/client');
    vi.mocked(setItemizeAttribution).mockResolvedValue({ sections: [] });

    renderHook(() => useSync());

    await waitFor(() => {
      expect(setItemizeAttribution).toHaveBeenCalledWith('b1', true);
      expect(mockRemovePendingChange).toHaveBeenCalledWith(9);
    });
  });

  it('drops a section delete the server refuses with a 4xx', async () => {
    mockUseOnlineStatus.mockReturnValue(true);
    mockGetPendingChanges.mockResolvedValue([
      { id: 11, type: 'grocery-delete-section' as const, date: '', payload: { sectionId: 's2' }, createdAt: Date.now() },
    ]);
    const { deleteGrocerySection, ApiError } = await import('../../api/client');
    vi.mocked(deleteGrocerySection).mockRejectedValue(new ApiError(400, 'Cannot delete section with items'));

    renderHook(() => useSync());

    await waitFor(() => {
      expect(deleteGrocerySection).toHaveBeenCalledWith('s2');
      expect(mockRemovePendingChange).toHaveBeenCalledWith(11);
    });
  });

  it.each([408, 429])('keeps a section delete the server answered %i', async (status) => {
    mockUseOnlineStatus.mockReturnValue(true);
    mockGetPendingChanges.mockResolvedValue([
      { id: 13, type: 'grocery-delete-section' as const, date: '', payload: { sectionId: 's2' }, createdAt: Date.now() },
    ]);
    const { deleteGrocerySection, ApiError } = await import('../../api/client');
    vi.mocked(deleteGrocerySection).mockRejectedValue(new ApiError(status));
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    renderHook(() => useSync());

    await waitFor(() => expect(deleteGrocerySection).toHaveBeenCalledWith('s2'));
    await new Promise(r => setTimeout(r, 20));
    expect(mockRemovePendingChange).not.toHaveBeenCalledWith(13);
    consoleErrorSpy.mockRestore();
  });

  it('keeps a section delete that failed without a 4xx', async () => {
    mockUseOnlineStatus.mockReturnValue(true);
    mockGetPendingChanges.mockResolvedValue([
      { id: 12, type: 'grocery-delete-section' as const, date: '', payload: { sectionId: 's2' }, createdAt: Date.now() },
    ]);
    const { deleteGrocerySection } = await import('../../api/client');
    vi.mocked(deleteGrocerySection).mockRejectedValue(new TypeError('Failed to fetch'));
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    renderHook(() => useSync());

    await waitFor(() => expect(deleteGrocerySection).toHaveBeenCalledWith('s2'));
    await new Promise(r => setTimeout(r, 20));
    expect(mockRemovePendingChange).not.toHaveBeenCalledWith(12);
    consoleErrorSpy.mockRestore();
  });

  it('should handle sync errors gracefully', async () => {
    mockUseOnlineStatus.mockReturnValue(true);
    
    const mockChanges = [
      {
        id: 3,
        type: 'notes' as const,
        date: '2024-01-01',
        payload: { notes: 'Test notes' },
        createdAt: Date.now()
      }
    ];

    mockGetPendingChanges.mockResolvedValue(mockChanges);
    mockUpdateNotes.mockRejectedValue(new Error('Sync failed'));

    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    const { result } = renderHook(() => useSync());

    await waitFor(() => {
      expect(consoleErrorSpy).toHaveBeenCalledWith('Failed to sync change:', expect.any(Error));
    });

    consoleErrorSpy.mockRestore();
  });

  it('should not sync when offline', async () => {
    mockUseOnlineStatus.mockReturnValue(false);
    
    const mockChanges = [
      {
        id: 4,
        type: 'notes' as const,
        date: '2024-01-01',
        payload: { notes: 'Test notes' },
        createdAt: Date.now()
      }
    ];

    mockGetPendingChanges.mockResolvedValue(mockChanges);

    const { result } = renderHook(() => useSync());

    await act(async () => {
      await result.current.syncPendingChanges();
    });

    await waitFor(() => {
      expect(mockUpdateNotes).not.toHaveBeenCalled();
      expect(result.current.status).toBe('offline');
    });
  });

  it('should update pending count during sync', async () => {
    mockUseOnlineStatus.mockReturnValue(true);
    
    const mockChanges = [
      {
        id: 1,
        type: 'notes' as const,
        date: '2024-01-01',
        payload: { notes: 'Test notes' },
        createdAt: Date.now()
      },
      {
        id: 2,
        type: 'itemized' as const,
        date: '2024-01-02',
        payload: { lineIndex: 0, itemized: true },
        createdAt: Date.now()
      }
    ];

    mockGetPendingChanges.mockResolvedValue(mockChanges);
    mockUpdateNotes.mockResolvedValue({
      id: '123',
      date: '2024-01-01',
      notes: 'Test notes'
    });
    mockToggleItemized.mockResolvedValue({
      id: '456',
      line_index: 0,
      itemized: true
    });

    const { result } = renderHook(() => useSync());

    await waitFor(() => {
      expect(result.current.status).toBe('online');
      expect(result.current.pendingCount).toBe(0);
    });
  });

  it('syncs pantry add changes and maps temp ids', async () => {
    mockUseOnlineStatus.mockReturnValue(true);
    mockIsTempId.mockImplementation((id: string) => id.startsWith('temp-'));

    const mockChanges = [
      {
        id: 10,
        type: 'pantry-add' as const,
        date: '',
        payload: { id: 'temp-1', sectionId: 'sec-1', name: 'Milk', quantity: 2 },
        createdAt: Date.now()
      }
    ];

    mockGetPendingChanges.mockResolvedValue(mockChanges);
    mockAddPantryItem.mockResolvedValue({ id: 'real-1', section_id: 'sec-1', name: 'Milk', quantity: 2, position: 0, updated_at: '2026-01-01T00:00:00Z' });

    renderHook(() => useSync());

    await waitFor(() => {
      expect(mockAddPantryItem).toHaveBeenCalledWith('sec-1', 'Milk', 2);
      expect(mockSaveTempIdMapping).toHaveBeenCalledWith('temp-1', 'real-1');
      expect(mockDeleteLocalPantryItem).toHaveBeenCalledWith('temp-1');
      expect(mockSaveLocalPantryItem).toHaveBeenCalled();
      expect(mockRemovePendingChange).toHaveBeenCalledWith(10);
    });
  });

  it('syncs pantry updates with mapped temp ids', async () => {
    mockUseOnlineStatus.mockReturnValue(true);
    mockIsTempId.mockImplementation((id: string) => id.startsWith('temp-'));
    mockGetTempIdMapping.mockResolvedValue('real-2');
    mockUpdatePantryItem.mockResolvedValue({ id: 'real-2', section_id: 'sec-1', name: 'Bread', quantity: 2, position: 0, updated_at: '2026-01-01T00:00:00Z' });

    const mockChanges = [
      {
        id: 21,
        type: 'pantry-update' as const,
        date: '',
        payload: { id: 'temp-2', name: 'Bread', quantity: 2 },
        createdAt: Date.now()
      }
    ];

    const runSync = setupSyncQueue([mockChanges, []]);

    const { result } = renderHook(() => useSync());

    await act(async () => {
      await runSync(() => result.current.syncPendingChanges());
    });

    await waitFor(() => {
      expect(mockUpdatePantryItem).toHaveBeenCalledWith('real-2', { name: 'Bread', quantity: 2 });
      expect(mockRemovePendingChange).toHaveBeenCalledWith(21);
      expect(result.current.status).toBe('online');
    });
  });

  it('skips pantry updates for unresolved temp ids', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    mockUseOnlineStatus.mockReturnValue(true);
    mockIsTempId.mockReturnValue(true);
    mockGetTempIdMapping.mockResolvedValue(undefined);

    const mockChanges = [
      {
        id: 11,
        type: 'pantry-update' as const,
        date: '',
        payload: { id: 'temp-2', name: 'Bread' },
        createdAt: Date.now()
      }
    ];

    mockGetPendingChanges.mockResolvedValue(mockChanges);

    renderHook(() => useSync());

    await waitFor(() => {
      expect(mockUpdatePantryItem).not.toHaveBeenCalled();
      expect(mockRemovePendingChange).toHaveBeenCalledWith(11);
    });
    warnSpy.mockRestore();
  });

  it('syncs pantry deletes with mapped temp ids', async () => {
    mockUseOnlineStatus.mockReturnValue(true);
    mockIsTempId.mockReturnValue(true);
    mockGetTempIdMapping.mockResolvedValue('real-3');
    mockDeletePantryItem.mockResolvedValue();

    const mockChanges = [
      {
        id: 22,
        type: 'pantry-delete' as const,
        date: '',
        payload: { id: 'temp-3' },
        createdAt: Date.now()
      }
    ];

    const runSync = setupSyncQueue([mockChanges, []]);

    const { result } = renderHook(() => useSync());

    await act(async () => {
      await runSync(() => result.current.syncPendingChanges());
    });

    await waitFor(() => {
      expect(mockDeletePantryItem).toHaveBeenCalledWith('real-3');
      expect(mockRemovePendingChange).toHaveBeenCalledWith(22);
      expect(result.current.status).toBe('online');
    });
  });

  it('skips pantry deletes for unresolved temp ids', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    mockUseOnlineStatus.mockReturnValue(true);
    mockIsTempId.mockReturnValue(true);
    mockGetTempIdMapping.mockResolvedValue(undefined);

    const mockChanges = [
      {
        id: 23,
        type: 'pantry-delete' as const,
        date: '',
        payload: { id: 'temp-4' },
        createdAt: Date.now()
      }
    ];

    const runSync = setupSyncQueue([mockChanges, []]);

    const { result } = renderHook(() => useSync());

    await act(async () => {
      await runSync(() => result.current.syncPendingChanges());
    });

    await waitFor(() => {
      expect(mockDeletePantryItem).not.toHaveBeenCalled();
      expect(mockRemovePendingChange).toHaveBeenCalledWith(23);
      expect(result.current.status).toBe('online');
    });
    warnSpy.mockRestore();
  });

  it('syncs meal idea adds and maps temp ids', async () => {
    mockUseOnlineStatus.mockReturnValue(true);
    mockIsTempId.mockReturnValue(true);
    mockCreateMealIdea.mockResolvedValue({ id: 'real-idea-1', title: 'Pasta', updated_at: '2026-01-01T00:00:00Z' });

    const mockChanges = [
      {
        id: 24,
        type: 'meal-idea-add' as const,
        date: '',
        payload: { id: 'temp-idea-1', title: 'Pasta' },
        createdAt: Date.now()
      }
    ];

    const runSync = setupSyncQueue([mockChanges, []]);

    const { result } = renderHook(() => useSync());

    await act(async () => {
      await runSync(() => result.current.syncPendingChanges());
    });

    await waitFor(() => {
      expect(mockCreateMealIdea).toHaveBeenCalledWith({ title: 'Pasta' });
      expect(mockSaveTempIdMapping).toHaveBeenCalledWith('temp-idea-1', 'real-idea-1');
      expect(mockDeleteLocalMealIdea).toHaveBeenCalledWith('temp-idea-1');
      expect(mockSaveLocalMealIdea).toHaveBeenCalled();
      expect(mockRemovePendingChange).toHaveBeenCalledWith(24);
      expect(result.current.status).toBe('online');
    });
  });

  it('syncs meal idea updates with mapped temp ids', async () => {
    mockUseOnlineStatus.mockReturnValue(true);
    mockIsTempId.mockReturnValue(true);
    mockGetTempIdMapping.mockResolvedValue('real-idea');

    const mockChanges = [
      {
        id: 12,
        type: 'meal-idea-update' as const,
        date: '',
        payload: { id: 'temp-idea', title: 'Tacos' },
        createdAt: Date.now()
      }
    ];

    mockGetPendingChanges.mockResolvedValue(mockChanges);

    renderHook(() => useSync());

    await waitFor(() => {
      expect(mockUpdateMealIdea).toHaveBeenCalledWith('real-idea', { title: 'Tacos' });
      expect(mockRemovePendingChange).toHaveBeenCalledWith(12);
    });
  });

  it('skips meal idea updates for unresolved temp ids', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    mockUseOnlineStatus.mockReturnValue(true);
    mockIsTempId.mockReturnValue(true);
    mockGetTempIdMapping.mockResolvedValue(undefined);

    const mockChanges = [
      {
        id: 25,
        type: 'meal-idea-update' as const,
        date: '',
        payload: { id: 'temp-idea-2', title: 'Burgers' },
        createdAt: Date.now()
      }
    ];

    const runSync = setupSyncQueue([mockChanges, []]);

    const { result } = renderHook(() => useSync());

    await act(async () => {
      await runSync(() => result.current.syncPendingChanges());
    });

    await waitFor(() => {
      expect(mockUpdateMealIdea).not.toHaveBeenCalled();
      expect(mockRemovePendingChange).toHaveBeenCalledWith(25);
      expect(result.current.status).toBe('online');
    });
    warnSpy.mockRestore();
  });

  it('skips meal idea deletes for unresolved temp ids', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    mockUseOnlineStatus.mockReturnValue(true);
    mockIsTempId.mockReturnValue(true);
    mockGetTempIdMapping.mockResolvedValue(undefined);

    const mockChanges = [
      {
        id: 13,
        type: 'meal-idea-delete' as const,
        date: '',
        payload: { id: 'temp-idea' },
        createdAt: Date.now()
      }
    ];

    mockGetPendingChanges.mockResolvedValue(mockChanges);

    renderHook(() => useSync());

    await waitFor(() => {
      expect(mockDeleteMealIdea).not.toHaveBeenCalled();
      expect(mockRemovePendingChange).toHaveBeenCalledWith(13);
    });
    warnSpy.mockRestore();
  });

  it('syncs meal idea deletes with mapped temp ids', async () => {
    mockUseOnlineStatus.mockReturnValue(true);
    mockIsTempId.mockReturnValue(true);
    mockGetTempIdMapping.mockResolvedValue('real-idea-2');
    mockDeleteMealIdea.mockResolvedValue();

    const mockChanges = [
      {
        id: 26,
        type: 'meal-idea-delete' as const,
        date: '',
        payload: { id: 'temp-idea-3' },
        createdAt: Date.now()
      }
    ];

    const runSync = setupSyncQueue([mockChanges, []]);

    const { result } = renderHook(() => useSync());

    await act(async () => {
      await runSync(() => result.current.syncPendingChanges());
    });

    await waitFor(() => {
      expect(mockDeleteMealIdea).toHaveBeenCalledWith('real-idea-2');
      expect(mockRemovePendingChange).toHaveBeenCalledWith(26);
      expect(result.current.status).toBe('online');
    });
  });

  it('syncs calendar hide changes when online', async () => {
    mockUseOnlineStatus.mockReturnValue(true);

    const mockChanges = [
      {
        id: 14,
        type: 'calendar-hide' as const,
        date: '2024-01-01',
        payload: {
          tempId: 'temp-hidden-1',
          event_uid: 'uid-1',
          calendar_name: 'Personal',
          title: 'Event',
          start_time: '2024-01-01T10:00:00Z',
          end_time: null,
          all_day: false,
        },
        createdAt: Date.now()
      }
    ];

    mockGetPendingChanges.mockResolvedValue(mockChanges);
    mockIsTempId.mockReturnValue(true);
    mockHideCalendarEvent.mockResolvedValue({
      id: 'hidden-1',
      event_uid: 'uid-1',
      event_date: '2024-01-01',
      calendar_name: 'Personal',
      title: 'Event',
      start_time: '2024-01-01T10:00:00Z',
      end_time: null,
      all_day: false,
    });

    renderHook(() => useSync());

    await waitFor(() => {
      expect(mockHideCalendarEvent).toHaveBeenCalled();
      expect(mockUpdateLocalHiddenEventId).toHaveBeenCalledWith(
        'temp-hidden-1',
        expect.objectContaining({ id: 'hidden-1' }),
      );
      expect(mockRemovePendingChange).toHaveBeenCalledWith(14);
    });
  });

  it('syncs calendar unhide changes when online', async () => {
    mockUseOnlineStatus.mockReturnValue(true);

    const mockChanges = [
      {
        id: 15,
        type: 'calendar-unhide' as const,
        date: '2024-01-02',
        payload: { hiddenId: 'hidden-2' },
        createdAt: Date.now()
      }
    ];

    mockGetPendingChanges.mockResolvedValue(mockChanges);
    mockIsTempId.mockReturnValue(false);

    renderHook(() => useSync());

    await waitFor(() => {
      expect(mockUnhideCalendarEvent).toHaveBeenCalledWith('hidden-2');
      expect(mockDeleteLocalHiddenEvent).toHaveBeenCalledWith('hidden-2');
      expect(mockRemovePendingChange).toHaveBeenCalledWith(15);
    });
  });

  it('syncs calendar unhide changes with mapped temp ids', async () => {
    mockUseOnlineStatus.mockReturnValue(true);
    mockIsTempId.mockReturnValue(true);
    mockGetTempIdMapping.mockResolvedValue('hidden-3');

    const mockChanges = [
      {
        id: 27,
        type: 'calendar-unhide' as const,
        date: '2024-01-03',
        payload: { hiddenId: 'temp-hidden-3' },
        createdAt: Date.now()
      }
    ];

    const runSync = setupSyncQueue([mockChanges, []]);

    const { result } = renderHook(() => useSync());

    await act(async () => {
      await runSync(() => result.current.syncPendingChanges());
    });

    await waitFor(() => {
      expect(mockUnhideCalendarEvent).toHaveBeenCalledWith('hidden-3');
      expect(mockDeleteLocalHiddenEvent).toHaveBeenCalledWith('hidden-3');
      expect(mockRemovePendingChange).toHaveBeenCalledWith(27);
      expect(result.current.status).toBe('online');
    });
  });

  it('skips calendar unhide for unresolved temp ids', async () => {
    mockUseOnlineStatus.mockReturnValue(true);
    mockIsTempId.mockReturnValue(true);
    mockGetTempIdMapping.mockResolvedValue(undefined);

    const mockChanges = [
      {
        id: 28,
        type: 'calendar-unhide' as const,
        date: '2024-01-04',
        payload: { hiddenId: 'temp-hidden-4' },
        createdAt: Date.now()
      }
    ];

    const runSync = setupSyncQueue([mockChanges, []]);

    const { result } = renderHook(() => useSync());

    await act(async () => {
      await runSync(() => result.current.syncPendingChanges());
    });

    await waitFor(() => {
      expect(mockUnhideCalendarEvent).not.toHaveBeenCalled();
      expect(mockRemovePendingChange).toHaveBeenCalledWith(28);
      expect(result.current.status).toBe('online');
    });
  });

  describe('auth-required handling', () => {
    it('does not sync when auth-required event has fired', async () => {
      mockUseOnlineStatus.mockReturnValue(true);
      mockGetPendingChanges.mockResolvedValue([
        { id: 1, type: 'notes', date: '2024-01-01', payload: { notes: 'x' }, createdAt: Date.now() } as any,
      ]);

      // Fire auth-required BEFORE rendering the hook
      act(() => { window.dispatchEvent(new CustomEvent('auth-required')); });

      renderHook(() => useSync());

      // Give it a moment — sync should not run
      await new Promise(r => setTimeout(r, 50));

      expect(mockUpdateNotes).not.toHaveBeenCalled();
      expect(mockRemovePendingChange).not.toHaveBeenCalled();
    });

    it('sets status to auth-required when the event fires', async () => {
      mockUseOnlineStatus.mockReturnValue(true);
      mockGetPendingChanges.mockResolvedValue([]);

      const { result } = renderHook(() => useSync());

      // Initially should be 'online' (mocked)
      await waitFor(() => expect(result.current.status).toBe('online'));

      act(() => { window.dispatchEvent(new CustomEvent('auth-required')); });

      await waitFor(() => expect(result.current.status).toBe('auth-required'));
    });
  });

  describe('retry-count stale discard', () => {
    const mockDbUpdate = vi.mocked(db.pendingChanges.update);

    it('increments attempts and keeps the change when a sync attempt fails, even if the change is hours old', async () => {
      mockUseOnlineStatus.mockReturnValue(true);
      mockUpdateNotes.mockRejectedValue(new Error('API error: 500'));
      const mockChanges = [
        {
          id: 50,
          type: 'notes',
          date: '2024-01-01',
          payload: { notes: 'x' },
          createdAt: Date.now() - 2 * 60 * 60 * 1000, // 2h old — must NOT be discarded
          attempts: 0,
        },
      ];

      const runSync = setupSyncQueue([mockChanges as any, []]);
      const { result } = renderHook(() => useSync());

      await act(async () => {
        await runSync(() => result.current.syncPendingChanges());
      });

      expect(mockDbUpdate).toHaveBeenCalledWith(50, { attempts: 1 });
      expect(mockRemovePendingChange).not.toHaveBeenCalled();
    });

    it('discards a change once it reaches 20 failed attempts', async () => {
      mockUseOnlineStatus.mockReturnValue(true);
      mockUpdateNotes.mockRejectedValue(new Error('API error: 500'));
      const mockChanges = [
        {
          id: 51,
          type: 'notes',
          date: '2024-01-01',
          payload: { notes: 'x' },
          createdAt: Date.now(),
          attempts: 19, // this failure is the 20th
        },
      ];

      const runSync = setupSyncQueue([mockChanges as any, []]);
      const { result } = renderHook(() => useSync());

      await act(async () => {
        await runSync(() => result.current.syncPendingChanges());
      });

      expect(mockRemovePendingChange).toHaveBeenCalledWith(51);
    });

    it('treats changes without an attempts field as attempts 0 (legacy queue rows)', async () => {
      mockUseOnlineStatus.mockReturnValue(true);
      mockUpdateNotes.mockRejectedValue(new Error('API error: 500'));
      const mockChanges = [
        {
          id: 52,
          type: 'notes',
          date: '2024-01-01',
          payload: { notes: 'x' },
          createdAt: Date.now() - 2 * 60 * 60 * 1000,
        },
      ];

      const runSync = setupSyncQueue([mockChanges as any, []]);
      const { result } = renderHook(() => useSync());

      await act(async () => {
        await runSync(() => result.current.syncPendingChanges());
      });

      expect(mockDbUpdate).toHaveBeenCalledWith(52, { attempts: 1 });
      expect(mockRemovePendingChange).not.toHaveBeenCalled();
    });

    it('does not increment attempts or discard on AuthError', async () => {
      const { AuthError } = await import('../../api/client');
      mockUseOnlineStatus.mockReturnValue(true);
      mockUpdateNotes.mockRejectedValue(new AuthError());
      const mockChanges = [
        {
          id: 53,
          type: 'notes',
          date: '2024-01-01',
          payload: { notes: 'x' },
          createdAt: Date.now(),
          attempts: 19,
        },
      ];

      const runSync = setupSyncQueue([mockChanges as any, []]);
      const { result } = renderHook(() => useSync());

      await act(async () => {
        await runSync(() => result.current.syncPendingChanges());
      });

      expect(mockDbUpdate).not.toHaveBeenCalledWith(53, expect.anything());
      expect(mockRemovePendingChange).not.toHaveBeenCalled();
    });
  });
});
