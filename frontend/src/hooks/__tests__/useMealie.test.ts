import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, waitFor, act } from '@testing-library/react';

vi.mock('../../api/client', () => ({
  getMealieStatus: vi.fn(),
  listMealieRecipes: vi.fn(),
  syncMealieRecipes: vi.fn(),
}));
vi.mock('../useOnlineStatus', () => ({
  useOnlineStatus: vi.fn(() => true),
}));

import { useMealie, canSuggestRecipes, MEALIE_RECIPES_KEY, MEALIE_AVAILABLE_KEY } from '../useMealie';
import { getMealieStatus, listMealieRecipes, syncMealieRecipes } from '../../api/client';

const mockStatus = vi.mocked(getMealieStatus);
const mockList = vi.mocked(listMealieRecipes);
const mockSync = vi.mocked(syncMealieRecipes);
const recipes = [{ id: '1', slug: 'a', name: 'A' }];

function cache(values: Record<string, string>) {
  vi.mocked(localStorage.getItem).mockImplementation((k: string) => values[k] ?? null);
}

describe('useMealie', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    cache({});
    mockSync.mockResolvedValue({ synced: true, count: 1 });
    mockList.mockResolvedValue(recipes);
  });

  it('is unknown until the server answers, then reports and caches', async () => {
    mockStatus.mockResolvedValue({ enabled: true, public_url: 'https://m.example' });
    const { result } = renderHook(() => useMealie(true, false));
    expect(result.current.available).toBeNull();
    await waitFor(() => expect(result.current.available).toBe(true));
    expect(result.current.publicUrl).toBe('https://m.example');
    expect(localStorage.setItem).toHaveBeenCalledWith(MEALIE_AVAILABLE_KEY, 'true');
  });

  it('starts from cached recipes and availability', () => {
    cache({ [MEALIE_AVAILABLE_KEY]: 'true', [MEALIE_RECIPES_KEY]: JSON.stringify(recipes) });
    mockStatus.mockReturnValue(new Promise(() => {}));
    const { result } = renderHook(() => useMealie(true, false));
    expect(result.current.available).toBe(true);
    expect(result.current.recipes).toEqual(recipes);
  });

  it('does not sync when the setting is off', async () => {
    mockStatus.mockResolvedValue({ enabled: true, public_url: '' });
    const { result } = renderHook(() => useMealie(true, false));
    await waitFor(() => expect(result.current.available).toBe(true));
    expect(mockSync).not.toHaveBeenCalled();
  });

  it('syncs then reloads the list when the setting is on and available', async () => {
    mockStatus.mockResolvedValue({ enabled: true, public_url: '' });
    const { result } = renderHook(() => useMealie(true, true));
    await waitFor(() => expect(result.current.recipes).toEqual(recipes));
    expect(mockSync).toHaveBeenCalledWith(false);
    expect(localStorage.setItem).toHaveBeenCalledWith(MEALIE_RECIPES_KEY, JSON.stringify(recipes));
  });

  it('does not sync when unavailable', async () => {
    mockStatus.mockResolvedValue({ enabled: false, public_url: '' });
    const { result } = renderHook(() => useMealie(true, true));
    await waitFor(() => expect(result.current.available).toBe(false));
    expect(mockSync).not.toHaveBeenCalled();
  });

  it('sync(true) forces a refresh', async () => {
    mockStatus.mockResolvedValue({ enabled: true, public_url: '' });
    const { result } = renderHook(() => useMealie(true, false));
    await waitFor(() => expect(result.current.available).toBe(true));
    let ok = false;
    await act(async () => { ok = await result.current.sync(true); });
    expect(ok).toBe(true);
    expect(mockSync).toHaveBeenCalledWith(true);
    expect(result.current.recipes).toEqual(recipes);
  });

  it('keeps a known answer when the status fetch fails', async () => {
    cache({ [MEALIE_AVAILABLE_KEY]: 'true' });
    mockStatus.mockRejectedValue(new Error('boom'));
    const { result } = renderHook(() => useMealie(true, false));
    await waitFor(() => expect(mockStatus).toHaveBeenCalled());
    expect(result.current.available).toBe(true);
  });

  it('sync resolves false when the server fails', async () => {
    mockStatus.mockResolvedValue({ enabled: true, public_url: '' });
    mockSync.mockRejectedValue(new Error('502'));
    const { result } = renderHook(() => useMealie(true, false));
    await waitFor(() => expect(result.current.available).toBe(true));
    let ok = true;
    await act(async () => { ok = await result.current.sync(true); });
    expect(ok).toBe(false);
  });
});

describe('canSuggestRecipes', () => {
  it('needs the setting on and Mealie known to be available', () => {
    expect(canSuggestRecipes(true, true)).toBe(true);
    expect(canSuggestRecipes(false, true)).toBe(false);
    expect(canSuggestRecipes(undefined, true)).toBe(false);
    expect(canSuggestRecipes(true, false)).toBe(false);
    expect(canSuggestRecipes(true, null)).toBe(false);
  });
});
