import React from 'react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, waitFor, fireEvent, act } from '@testing-library/react';
import App from '../App';

// Mock all the dependencies
vi.mock('../components/CalendarView', () => ({
  CalendarView: vi.fn(({ onTodayRefReady }) => {
    return (
      <div data-testid="calendar-view">
        <div
          data-testid="today-element"
          ref={(el) => onTodayRefReady && onTodayRefReady(el)}
        >
          Today
        </div>
      </div>
    );
  }),
  resetCalendarSessionLoaded: vi.fn(),
  markCalendarSessionLoaded: vi.fn(),
}));

vi.mock('../components/MealIdeasPanel', () => ({
  MealIdeasPanel: vi.fn(({ onSchedule }) => (
    <button
      data-testid="schedule-meal"
      onClick={() => onSchedule?.('Pasta Night', '2026-02-05')}
    >
      Schedule Meal
    </button>
  )),
}));

vi.mock('../components/RecipeImportView', () => ({
  RecipeImportView: vi.fn(() => <div data-testid="recipe-import-view" />),
}));

vi.mock('../components/PantryPanel', () => ({
  PantryPanel: vi.fn(() => <div data-testid="pantry-panel" />),
}));

vi.mock('../components/StatusBar', () => ({
  StatusChip: vi.fn(({ status }) => <div data-testid="status-chip">Status: {status}</div>),
  StatusToast: vi.fn(({ status, pendingCount }) => (
    <div data-testid="status-toast">
      Status: {status}, Pending: {pendingCount}
    </div>
  )),
}));

vi.mock('../components/SettingsModal', () => ({
  SettingsModal: vi.fn(({ onClose, onToggleDarkMode, onLogout }) => (
    <div data-testid="settings-modal">
      <button data-testid="toggle-dark-mode" onClick={onToggleDarkMode}>Toggle Dark Mode</button>
      <button data-testid="close-settings" onClick={onClose}>Close</button>
      <button data-testid="settings-logout" onClick={onLogout}>Logout</button>
    </div>
  ))
}));

vi.mock('../hooks/useSync', () => ({
  useSync: vi.fn(() => ({ status: 'online', pendingCount: 0 }))
}));

vi.mock('../hooks/useDarkMode', () => ({
  useDarkMode: vi.fn(() => ({ isDark: false, toggle: vi.fn() }))
}));

vi.mock('../hooks/useSettings', () => ({
  useSettings: vi.fn(() => ({ 
    settings: { showItemizedColumn: true, showMealIdeas: true, compactView: false, textScaleStandard: 1, textScaleCompact: 1 }, 
    updateSettings: vi.fn() 
  }))
}));

vi.mock('../hooks/useRealtime', () => ({
  useRealtime: vi.fn(),
}));

vi.mock('../hooks/useOnlineStatus', () => ({
  useOnlineStatus: vi.fn(() => true),
}));

vi.mock('../api/client', () => ({
  getCurrentUser: vi.fn(),
  logout: vi.fn().mockResolvedValue(null),
  getLoginUrl: vi.fn(() => '/api/auth/login'),
  getAuthMethods: vi.fn(() =>
    Promise.resolve({ oidc: true, oidc_name: 'SSO', password: true })
  ),
  loginWithPassword: vi.fn(),
  getDays: vi.fn(),
  updateNotes: vi.fn(),
  getPantryList: vi.fn(() => Promise.resolve([])),
  getMealIdeas: vi.fn(() => Promise.resolve([])),
  addPantryItem: vi.fn(),
  updatePantryItem: vi.fn(),
  deletePantryItem: vi.fn(),
  createMealIdea: vi.fn(),
  updateMealIdea: vi.fn(),
  deleteMealIdea: vi.fn(),
  getGroceryList: vi.fn(() => Promise.resolve([])),
  getStores: vi.fn(() => Promise.resolve([])),
  getEvents: vi.fn(() => Promise.resolve({})),
  getHiddenCalendarEvents: vi.fn(() => Promise.resolve([])),
  getItemDefaults: vi.fn(() => Promise.resolve([])),
  refreshCalendarCache: vi.fn(() => Promise.resolve({ message: '' })),
  getRecipeImportStatus: vi.fn(() => Promise.resolve({ enabled: false })),
  getMealieStatus: vi.fn(() => Promise.resolve({ enabled: false, public_url: '' })),
}));

vi.mock('../db', () => ({
  generateTempId: vi.fn(() => `temp-${Date.now()}`),
  isTempId: vi.fn((id: string) => id.startsWith('temp-')),
  queueChange: vi.fn(),
  getLocalNote: vi.fn(() => Promise.resolve(null)),
  saveLocalNote: vi.fn(() => Promise.resolve()),
  saveLocalPantryItem: vi.fn(() => Promise.resolve()),
  saveLocalPantryItems: vi.fn(() => Promise.resolve()),
  getLocalPantryItems: vi.fn(() => Promise.resolve([])),
  getLocalPantrySections: vi.fn(() => Promise.resolve([])),
  saveLocalPantrySections: vi.fn(() => Promise.resolve()),
  deleteLocalPantryItem: vi.fn(() => Promise.resolve()),
  clearLocalPantryItems: vi.fn(() => Promise.resolve()),
  saveLocalMealIdea: vi.fn(() => Promise.resolve()),
  getLocalMealIdeas: vi.fn(() => Promise.resolve([])),
  deleteLocalMealIdea: vi.fn(() => Promise.resolve()),
  clearLocalMealIdeas: vi.fn(() => Promise.resolve()),
  saveLocalGrocerySections: vi.fn(() => Promise.resolve()),
  saveLocalGroceryItems: vi.fn(() => Promise.resolve()),
  saveLocalStores: vi.fn(() => Promise.resolve()),
  clearAllLocalData: vi.fn(() => Promise.resolve()),
  getPendingChanges: vi.fn(() => Promise.resolve([])),
  saveLocalCalendarEvents: vi.fn(() => Promise.resolve()),
  saveLocalHiddenEvents: vi.fn(() => Promise.resolve()),
  clearLocalHiddenEvents: vi.fn(() => Promise.resolve()),
  saveLocalItemDefaults: vi.fn(() => Promise.resolve()),
  deleteLocalHiddenEvent: vi.fn(() => Promise.resolve()),
  saveLocalHiddenEvent: vi.fn(() => Promise.resolve()),
}));

vi.mock('../utils/scroll', () => ({
  scrollToElementWithOffset: vi.fn(),
}));

// Mock intersection observer
const mockIntersectionObserver = vi.fn();
mockIntersectionObserver.mockReturnValue({
  observe: vi.fn(),
  unobserve: vi.fn(),
  disconnect: vi.fn(),
});
window.IntersectionObserver = mockIntersectionObserver;

import { useSync } from '../hooks/useSync';
import { useDarkMode } from '../hooks/useDarkMode';
import { useSettings } from '../hooks/useSettings';
import { getCurrentUser, logout, refreshCalendarCache } from '../api/client';
import { useOnlineStatus } from '../hooks/useOnlineStatus';
import { getDays, updateNotes, getGroceryList, getRecipeImportStatus } from '../api/client';
import { __resetCalendarFeedRefreshForTests } from '../App';
import { queueChange, getLocalNote, saveLocalNote, saveLocalGroceryItems } from '../db';
import { __setMockRegistration, __resetMockRegistration } from '../test/pwa-register-react';
import { claimStaleUpdate, __resetStaleUpdateForTests } from '../utils/appUpdate';
import { scrollToElementWithOffset } from '../utils/scroll';

describe('App', () => {
  const mockUseSync = vi.mocked(useSync);
  const mockUseDarkMode = vi.mocked(useDarkMode);
  const mockUseSettings = vi.mocked(useSettings);
  const mockGetCurrentUser = vi.mocked(getCurrentUser);
  const mockLogout = vi.mocked(logout);
  const mockUseOnlineStatus = vi.mocked(useOnlineStatus);
  const mockGetDays = vi.mocked(getDays);
  const mockUpdateNotes = vi.mocked(updateNotes);
  const mockQueueChange = vi.mocked(queueChange);
  const mockGetLocalNote = vi.mocked(getLocalNote);
  const mockSaveLocalNote = vi.mocked(saveLocalNote);
  const mockScrollToElementWithOffset = vi.mocked(scrollToElementWithOffset);
  const mockRefreshCalendarCache = vi.mocked(refreshCalendarCache);

  beforeEach(() => {
    vi.clearAllMocks();
    __resetCalendarFeedRefreshForTests();

    mockUseSync.mockReturnValue({ status: 'online', pendingCount: 0 });

    const mockToggle = vi.fn();
    mockUseDarkMode.mockReturnValue({ isDark: false, toggle: mockToggle });

    const mockUpdateSettings = vi.fn();
    mockUseSettings.mockReturnValue({
      settings: { showItemizedColumn: true, showMealIdeas: true, compactView: false, textScaleStandard: 1, textScaleCompact: 1 },
      updateSettings: mockUpdateSettings
    });
    mockUseOnlineStatus.mockReturnValue(true);
  });

  it('should render loading state initially', () => {
    mockGetCurrentUser.mockImplementation(() => new Promise(() => {})); // Never resolves

    render(<App />);

    expect(screen.getByTestId('app-loading')).toBeInTheDocument();
  });

  it('should render login screen when not authenticated', async () => {
    mockGetCurrentUser.mockResolvedValue(null);

    render(<App />);

    await waitFor(() => {
      expect(screen.getByText(/meal planner/i)).toBeInTheDocument();
      expect(screen.getByText('Sign in with SSO')).toBeInTheDocument();
      expect(screen.getByLabelText('Password')).toBeInTheDocument();
    });
  });

  it('should render main app when authenticated', async () => {
    const mockUser = {
      id: '123',
      name: 'Test User',
      email: 'test@example.com'
    };

    mockGetCurrentUser.mockResolvedValue(mockUser);

    render(<App />);

    await waitFor(() => {
      expect(screen.getByTestId('calendar-view')).toBeInTheDocument();
      expect(screen.getByTestId('status-toast')).toBeInTheDocument();
    });
  });

  it('should handle logout', async () => {
    const mockUser = {
      id: '123',
      name: 'Test User',
      email: 'test@example.com'
    };

    mockGetCurrentUser.mockResolvedValue(mockUser);
    mockLogout.mockResolvedValue(null);

    render(<App />);

    await waitFor(() => {
      expect(screen.getByTestId('calendar-view')).toBeInTheDocument();
    });

    // Logout now lives inside the settings modal
    fireEvent.click(screen.getByLabelText('Settings'));
    await waitFor(() => expect(screen.getByTestId('settings-modal')).toBeInTheDocument());
    fireEvent.click(screen.getByTestId('settings-logout'));

    await waitFor(() => {
      expect(mockLogout).toHaveBeenCalled();
      expect(screen.getByText('Sign in with SSO')).toBeInTheDocument();
    });
  });

  it('should toggle settings modal', async () => {
    const mockUser = {
      id: '123',
      name: 'Test User',
      email: 'test@example.com'
    };

    mockGetCurrentUser.mockResolvedValue(mockUser);

    render(<App />);

    await waitFor(() => {
      expect(screen.getByTestId('calendar-view')).toBeInTheDocument();
    });

    // Open settings
    fireEvent.click(screen.getByLabelText('Settings'));

    await waitFor(() => {
      expect(screen.getByTestId('settings-modal')).toBeInTheDocument();
    });

    // Close settings
    const closeButton = screen.getByTestId('close-settings');
    fireEvent.click(closeButton);

    expect(screen.queryByTestId('settings-modal')).not.toBeInTheDocument();
  });

  it('should show jump to today button when today is not visible', async () => {
    const mockUser = {
      id: '123',
      name: 'Test User',
      email: 'test@example.com'
    };

    mockGetCurrentUser.mockResolvedValue(mockUser);

    // Mock intersection observer to report today as not intersecting
    mockIntersectionObserver.mockImplementation((callback) => ({
      observe: vi.fn((element) => {
        // Simulate today element going out of view
        setTimeout(() => {
          callback([{ isIntersecting: false }]);
        }, 100);
      }),
      unobserve: vi.fn(),
      disconnect: vi.fn(),
    }));

    render(<App />);

    await waitFor(() => {
      expect(screen.getByTestId('calendar-view')).toBeInTheDocument();
    });

    await waitFor(() => {
      expect(screen.getByLabelText('Jump to today')).toBeInTheDocument();
    });
  });

  it('should handle auth check errors gracefully', async () => {
    mockGetCurrentUser.mockRejectedValue(new Error('Auth check failed'));
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    render(<App />);

    await waitFor(() => {
      expect(screen.getByText('Sign in with SSO')).toBeInTheDocument();
      expect(consoleSpy).toHaveBeenCalledWith('Auth check failed:', expect.any(Error));
    });

    consoleSpy.mockRestore();
  });

  it('should pass correct props to child components', async () => {
    const mockUser = {
      id: '123',
      name: 'Test User',
      email: 'test@example.com'
    };

    mockGetCurrentUser.mockResolvedValue(mockUser);
    
    mockUseSync.mockReturnValue({ status: 'syncing', pendingCount: 5 });

    render(<App />);

    await waitFor(() => {
      expect(screen.getByText('Status: syncing, Pending: 5')).toBeInTheDocument();
    });
  });

  it('should toggle dark mode from settings', async () => {
    const mockUser = {
      id: '123',
      name: 'Test User',  
      email: 'test@example.com'
    };

    const mockToggle = vi.fn();
    mockUseDarkMode.mockReturnValue({ isDark: false, toggle: mockToggle });
    mockGetCurrentUser.mockResolvedValue(mockUser);

    render(<App />);

    await waitFor(() => {
      expect(screen.getByTestId('calendar-view')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByLabelText('Settings'));
    await waitFor(() => {
      expect(screen.getByTestId('settings-modal')).toBeInTheDocument();
    });
    fireEvent.click(screen.getByTestId('toggle-dark-mode'));

    expect(mockToggle).toHaveBeenCalled();
  });

  it('uses cached user when API returns null', async () => {
    const cachedUser = { id: '999', name: 'Cached User', email: 'cached@example.com' };
    localStorage.getItem = vi.fn(() => JSON.stringify(cachedUser));
    mockGetCurrentUser.mockResolvedValue(null);

    render(<App />);

    await waitFor(() => {
      expect(screen.getByTestId('calendar-view')).toBeInTheDocument();
      // Header shows the first name only
      expect(screen.getAllByText('Cached').length).toBeGreaterThan(0);
    });
  });

  it('uses cached user when API throws', async () => {
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const cachedUser = { id: '999', name: 'Cached User', email: 'cached@example.com' };
    localStorage.getItem = vi.fn(() => JSON.stringify(cachedUser));
    mockGetCurrentUser.mockRejectedValue(new Error('API down'));

    render(<App />);

    await waitFor(() => {
      expect(screen.getByTestId('calendar-view')).toBeInTheDocument();
      // Header shows the first name only
      expect(screen.getAllByText('Cached').length).toBeGreaterThan(0);
    });
    consoleSpy.mockRestore();
  });

  it('schedules a meal online and updates notes', async () => {
    const mockUser = { id: '123', name: 'Test User', email: 'test@example.com' };
    mockGetCurrentUser.mockResolvedValue(mockUser);
    mockUseOnlineStatus.mockReturnValue(true);
    mockGetDays.mockResolvedValue([
      {
        date: '2026-02-05',
        meal_note: {
          id: 'note-1',
          date: '2026-02-05',
          notes: 'Breakfast',
          items: [],
          updated_at: '2026-02-05T00:00:00Z',
        },
        events: [],
      },
    ]);
    mockUpdateNotes.mockResolvedValue({
      id: 'note-1',
      date: '2026-02-05',
      notes: 'Breakfast\nPasta Night',
      items: [],
      updated_at: '2026-02-05T00:00:00Z',
    });

    const dispatchSpy = vi.spyOn(window, 'dispatchEvent');

    render(<App />);

    await waitFor(() => {
      expect(screen.getByTestId('calendar-view')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByTestId('schedule-meal'));

    await waitFor(() => {
      expect(mockGetDays).toHaveBeenCalledWith('2026-02-05', '2026-02-05');
      expect(mockUpdateNotes).toHaveBeenCalledWith('2026-02-05', 'Breakfast\nPasta Night');
      expect(dispatchSpy).toHaveBeenCalled();
    });
  });

  it('schedules a meal offline and queues changes', async () => {
    const mockUser = { id: '123', name: 'Test User', email: 'test@example.com' };
    mockGetCurrentUser.mockResolvedValue(mockUser);
    mockUseOnlineStatus.mockReturnValue(false);
    mockGetLocalNote.mockResolvedValue({
      id: 'note-2',
      date: '2026-02-05',
      notes: 'Lunch',
      items: [],
      updated_at: '2026-02-05T00:00:00Z',
    });

    render(<App />);

    await waitFor(() => {
      expect(screen.getByTestId('calendar-view')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByTestId('schedule-meal'));

    await waitFor(() => {
      expect(mockSaveLocalNote).toHaveBeenCalledWith('2026-02-05', 'Lunch\nPasta Night', []);
      expect(mockQueueChange).toHaveBeenCalledWith('notes', '2026-02-05', { notes: 'Lunch\nPasta Night' });
    });
  });

  it('scrolls to today when button is clicked', async () => {
    const mockUser = { id: '123', name: 'Test User', email: 'test@example.com' };
    mockGetCurrentUser.mockResolvedValue(mockUser);

    render(<App />);

    await waitFor(() => {
      expect(screen.getByTestId('calendar-view')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByLabelText('Jump to today'));

    expect(mockScrollToElementWithOffset).toHaveBeenCalled();
  });

  it('triggers a server calendar refresh on focus at most once per cooldown', async () => {
    __resetCalendarFeedRefreshForTests();
    const mockUser = { id: '123', name: 'Test User', email: 'test@example.com' };
    mockGetCurrentUser.mockResolvedValue(mockUser);

    render(<App />);

    await waitFor(() => {
      expect(screen.getByTestId('calendar-view')).toBeInTheDocument();
    });

    // Reset call count after initial render (fetchAllData may call related things)
    mockRefreshCalendarCache.mockClear();

    // First hide/show cycle — should trigger refreshCalendarCache
    Object.defineProperty(document, 'hidden', { value: true, configurable: true });
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
    });

    Object.defineProperty(document, 'hidden', { value: false, configurable: true });
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
    });

    expect(mockRefreshCalendarCache).toHaveBeenCalledTimes(1);

    // Second hide/show cycle — cooldown still active, should NOT call again
    Object.defineProperty(document, 'hidden', { value: true, configurable: true });
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
    });

    Object.defineProperty(document, 'hidden', { value: false, configurable: true });
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
    });

    expect(mockRefreshCalendarCache).toHaveBeenCalledTimes(1); // still — cooldown
  });
});

describe('SSE reconnect refresh', () => {
  it('refetches all data when the realtime stream reconnects', async () => {
    const mockUser = { sub: 'u1', name: 'Test User', email: 'test@example.com' };
    vi.mocked(getCurrentUser).mockResolvedValue(mockUser);

    render(<App />);
    await waitFor(() => {
      expect(screen.getByTestId('calendar-view')).toBeInTheDocument();
    });
    await waitFor(() => expect(vi.mocked(getGroceryList)).toHaveBeenCalled());
    const before = vi.mocked(getGroceryList).mock.calls.length;

    await act(async () => {
      window.dispatchEvent(new Event('meal-planner-realtime-connected'));
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(vi.mocked(getGroceryList).mock.calls.length).toBeGreaterThan(before);
    });
  });
});

describe('Features setting', () => {
  it('hides the bottom nav and lands on the enabled tab when only one feature is on', async () => {
    const mockUser = { sub: 'u1', name: 'Test User', email: 'test@example.com' };
    vi.mocked(getCurrentUser).mockResolvedValue(mockUser);
    vi.mocked(useSettings).mockReturnValue({
      settings: {
        featureMeals: false, featurePantry: true, featureGrocery: false, featureLists: false, featureTravel: false,
        showItemizedColumn: true, showMealIdeas: true, compactView: false, textScaleStandard: 1, textScaleCompact: 1,
      },
      updateSettings: vi.fn(),
    } as any);

    render(<App />);

    // Auto-switched off the (disabled) meals tab onto pantry
    await waitFor(() => {
      expect(screen.getByTestId('pantry-panel')).toBeInTheDocument();
    });
    // Single feature → no bottom navigation at all
    expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
    expect(screen.queryByText('Grocery')).not.toBeInTheDocument();
  });

  it('shows only enabled tabs in the nav', async () => {
    const mockUser = { sub: 'u1', name: 'Test User', email: 'test@example.com' };
    vi.mocked(getCurrentUser).mockResolvedValue(mockUser);
    vi.mocked(useSettings).mockReturnValue({
      settings: {
        featureMeals: true, featurePantry: false, featureGrocery: true, featureLists: false,
        featureTravel: false,
        showItemizedColumn: true, showMealIdeas: true, compactView: false, textScaleStandard: 1, textScaleCompact: 1,
      },
      updateSettings: vi.fn(),
    } as any);

    render(<App />);
    await waitFor(() => {
      expect(screen.getByTestId('calendar-view')).toBeInTheDocument();
    });
    const nav = screen.getByRole('navigation');
    expect(nav).toHaveTextContent('Meals');
    expect(nav).toHaveTextContent('Grocery');
    expect(nav).not.toHaveTextContent('Pantry');
    expect(nav).not.toHaveTextContent('Tasks');
    expect(nav).not.toHaveTextContent('Lists');
  });

  // The nav order is the canonical one; Settings → Features mirrors it.
  it('renders the tabs in order: Meals, Pantry, Grocery, Lists, Tasks, Import', async () => {
    const mockUser = { sub: 'u1', name: 'Test User', email: 'test@example.com' };
    vi.mocked(getCurrentUser).mockResolvedValue(mockUser);
    vi.mocked(getRecipeImportStatus).mockResolvedValueOnce({ enabled: true });
    vi.mocked(useSettings).mockReturnValue({
      settings: {
        showItemizedColumn: true, showMealIdeas: true, compactView: false, textScaleStandard: 1, textScaleCompact: 1, featureImport: true,
      },
      updateSettings: vi.fn(),
    } as any);

    render(<App />);
    await waitFor(() => {
      expect(screen.getByTestId('calendar-view')).toBeInTheDocument();
    });
    await screen.findByRole('button', { name: 'Import recipe' });
    const labels = Array.from(screen.getByRole('navigation').querySelectorAll('button span'))
      .map(el => el.textContent);
    expect(labels).toEqual(['Meals', 'Pantry', 'Grocery', 'Lists', 'Tasks', 'Import']);
  });
});


// A service worker parked in `waiting` re-announces itself on EVERY
// registration, so before this the update banner came back on every launch of
// a build that had been stable for days.
describe('leftover service-worker update', () => {
  const mockUser = { sub: 'u1', name: 'Test User', email: 'test@example.com' };
  let cacheKeys: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    __resetMockRegistration();
    __resetStaleUpdateForTests();
    vi.mocked(getCurrentUser).mockResolvedValue(mockUser);
    // applyUpdate's "nuclear" path clears the caches — observable proof it ran.
    cacheKeys = vi.fn().mockResolvedValue([]);
    vi.stubGlobal('caches', { keys: cacheKeys, delete: vi.fn().mockResolvedValue(true) });
  });

  afterEach(() => {
    __resetMockRegistration();
    __resetStaleUpdateForTests();
    vi.unstubAllGlobals();
  });

  it('applies an update that was already waiting at launch instead of prompting', async () => {
    __setMockRegistration({ waiting: {}, update: vi.fn().mockResolvedValue(undefined) });

    render(<App />);
    await waitFor(() => expect(cacheKeys).toHaveBeenCalled());
    // Taken automatically — never left sitting as a banner for the user.
    expect(screen.queryByText('A new version is available')).not.toBeInTheDocument();
    // The once-per-session latch is spent, so a failed activation can't loop.
    expect(claimStaleUpdate()).toBe(false);
  });

  it('does nothing when no worker is waiting', async () => {
    __setMockRegistration({ waiting: null, update: vi.fn().mockResolvedValue(undefined) });

    render(<App />);
    await waitFor(() => expect(screen.getByTestId('calendar-view')).toBeInTheDocument());
    expect(cacheKeys).not.toHaveBeenCalled();
    expect(screen.queryByText('A new version is available')).not.toBeInTheDocument();
    // Latch untouched — a real update later in the session can still claim it.
    expect(claimStaleUpdate()).toBe(true);
  });
});

describe('grocery off-tab cache warmer', () => {
  // The global test setup (src/test/setup.ts) replaces localStorage with a
  // bare vi.fn() mock that stores nothing — the warmer path reads/writes
  // 'meal-planner-grocery' through real getItem/setItem semantics, so this
  // test needs a working one installed (same pattern as push.test.ts).
  function installWorkingLocalStorage() {
    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
      setItem: (k: string, v: string) => { store.set(k, String(v)); },
      removeItem: (k: string) => { store.delete(k); },
      clear: () => store.clear(),
    });
  }

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  // The Recipe Keeper sync is the app's only producer of a grocery.updated
  // event with NO action key: building real per-item deltas would need the
  // app package's serializers, which recipekeeper can't import (circular),
  // so it broadcasts a bare {source: 'recipe-keeper'} and every consumer is
  // supposed to fall back to a full refetch. The mounted hook does exactly
  // that (useGroceryList's applyRealtimeEvent). The warmer did not: its
  // switch had no default, so an import that landed while the user sat on
  // any other tab left the cache stale with nothing marking it stale —
  // and because a tab switch mounts the hook with skipApi (cache-only,
  // grocerySessionLoaded already true), the new items stayed invisible
  // until a full page reload.
  it('refreshes the grocery cache when a grocery.updated event carries no action', async () => {
    installWorkingLocalStorage();
    const mockUser = { sub: 'u1', name: 'Test User', email: 'test@example.com' };
    vi.mocked(getCurrentUser).mockResolvedValue(mockUser);

    render(<App />);
    // The Meals tab — i.e. NOT grocery, so the warmer owns this event.
    await waitFor(() => expect(screen.getByTestId('calendar-view')).toBeInTheDocument());
    await waitFor(() => expect(vi.mocked(saveLocalGroceryItems)).toHaveBeenCalled());
    vi.mocked(saveLocalGroceryItems).mockClear();

    // What the sync has just imported, which only an API fetch can reveal.
    vi.mocked(getGroceryList).mockResolvedValue([
      {
        id: 's1', name: 'Produce', position: 0,
        items: [{
          id: 'i9', section_id: 's1', name: 'Fig', quantity: '2', checked: false,
          position: 0, global_position: 0, store_id: null,
          updated_at: '2026-01-01T00:00:00',
          recipes: [{ id: 'r1', title: 'Fig Cocktail' }],
        }],
      },
    ] as unknown as Awaited<ReturnType<typeof getGroceryList>>);

    await act(async () => {
      window.dispatchEvent(new CustomEvent('meal-planner-realtime', {
        detail: { type: 'grocery.updated', payload: { source: 'recipe-keeper' } },
      }));
      await Promise.resolve();
    });

    await waitFor(() => {
      const calls = vi.mocked(saveLocalGroceryItems).mock.calls;
      const last = calls[calls.length - 1]?.[0] as { id: string; recipes?: unknown }[] | undefined;
      expect(last?.find(i => i.id === 'i9')).toBeTruthy();
    });
  });

  it('carries recipes through when applying a grocery.updated delta to IndexedDB', async () => {
    installWorkingLocalStorage();
    const mockUser = { sub: 'u1', name: 'Test User', email: 'test@example.com' };
    vi.mocked(getCurrentUser).mockResolvedValue(mockUser);

    render(<App />);
    await waitFor(() => expect(screen.getByTestId('calendar-view')).toBeInTheDocument());
    // Let the initial fetchAllData() cache-warm pass finish (it overwrites
    // the 'meal-planner-grocery' localStorage snapshot with the fetched —
    // here empty — list) before seeding the section the SSE delta expects
    // to find, so the seed doesn't get clobbered by the mount-time write.
    await waitFor(() => expect(vi.mocked(saveLocalGroceryItems)).toHaveBeenCalled());
    localStorage.setItem('meal-planner-grocery', JSON.stringify([
      { id: 's1', name: 'Produce', position: 0, items: [] },
    ]));
    vi.mocked(saveLocalGroceryItems).mockClear();

    const itemWithRecipes = {
      id: 'i1', section_id: 's1', name: 'Lemon', quantity: '4', checked: false, position: 0,
      global_position: 0, store_id: null, updated_at: '2026-01-01T00:00:00',
      recipes: [{ id: 'r1', title: 'Fig Cocktail' }],
    };

    await act(async () => {
      window.dispatchEvent(new CustomEvent('meal-planner-realtime', {
        detail: { type: 'grocery.updated', payload: { action: 'item-added', sectionId: 's1', item: itemWithRecipes } },
      }));
      await Promise.resolve();
    });

    await waitFor(() => {
      const calls = vi.mocked(saveLocalGroceryItems).mock.calls;
      const lastCall = calls[calls.length - 1]?.[0] as { id: string; recipes?: unknown }[] | undefined;
      const saved = lastCall?.find(i => i.id === 'i1');
      expect(saved?.recipes).toEqual([{ id: 'r1', title: 'Fig Cocktail' }]);
    });
  });
});

describe('Recipe import page', () => {
  const user = { sub: 'u1', name: 'Test User', email: 'test@example.com' };
  const baseSettings = { showItemizedColumn: true, showMealIdeas: true, compactView: false, textScaleStandard: 1, textScaleCompact: 1, featureImport: true };

  beforeEach(() => {
    vi.mocked(getCurrentUser).mockResolvedValue(user);
    vi.mocked(getRecipeImportStatus).mockResolvedValue({ enabled: true });
    vi.mocked(useSettings).mockReturnValue({ settings: baseSettings, updateSettings: vi.fn() } as any);
  });

  afterEach(() => {
    window.history.replaceState({}, '', '/');
    sessionStorage.clear();
    vi.mocked(getRecipeImportStatus).mockImplementation(() => Promise.resolve({ enabled: false }));
  });

  it('opens from the "Import recipe" nav entry', async () => {
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Import recipe' }));
    expect(await screen.findByTestId('recipe-import-view')).toBeInTheDocument();
  });

  it('opens directly on /?view=recipe-import', async () => {
    window.history.replaceState({}, '', '/?view=recipe-import');
    render(<App />);
    expect(await screen.findByTestId('recipe-import-view')).toBeInTheDocument();
    expect(window.location.search).not.toContain('view');
  });

  it('keeps a saved Import tab while availability is still loading', async () => {
    let resolve!: (v: { enabled: boolean }) => void;
    vi.mocked(getRecipeImportStatus).mockReturnValue(new Promise(r => { resolve = r; }));
    sessionStorage.setItem('meal-planner-tab', 'recipe-import');
    render(<App />);
    await waitFor(() => expect(getRecipeImportStatus).toHaveBeenCalled());
    expect(screen.queryByTestId('calendar-view')).not.toBeInTheDocument();
    await act(async () => { resolve({ enabled: true }); });
    expect(await screen.findByTestId('recipe-import-view')).toBeInTheDocument();
  });

  it('hides the tab when the Import feature is switched off', async () => {
    vi.mocked(useSettings).mockReturnValue({ settings: { ...baseSettings, featureImport: false }, updateSettings: vi.fn() } as any);
    render(<App />);
    await screen.findByTestId('calendar-view');
    await waitFor(() => expect(getRecipeImportStatus).toHaveBeenCalled());
    expect(screen.queryByRole('button', { name: 'Import recipe' })).not.toBeInTheDocument();
  });

  describe('when the server is not configured for it', () => {
    beforeEach(() => {
      vi.mocked(getRecipeImportStatus).mockResolvedValue({ enabled: false });
    });

    it('shows no Import tab', async () => {
      render(<App />);
      await screen.findByTestId('calendar-view');
      await waitFor(() => expect(getRecipeImportStatus).toHaveBeenCalled());
      expect(screen.queryByRole('button', { name: 'Import recipe' })).not.toBeInTheDocument();
    });

    it('sends /?view=recipe-import to the first tab', async () => {
      window.history.replaceState({}, '', '/?view=recipe-import');
      render(<App />);
      expect(await screen.findByTestId('calendar-view')).toBeInTheDocument();
      expect(screen.queryByTestId('recipe-import-view')).not.toBeInTheDocument();
    });

    it('sends a saved Import tab to the first tab', async () => {
      sessionStorage.setItem('meal-planner-tab', 'recipe-import');
      render(<App />);
      expect(await screen.findByTestId('calendar-view')).toBeInTheDocument();
      expect(screen.queryByTestId('recipe-import-view')).not.toBeInTheDocument();
    });
  });
});
