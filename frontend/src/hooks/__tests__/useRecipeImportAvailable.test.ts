import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';

vi.mock('../../api/client', () => ({
  getRecipeImportStatus: vi.fn(),
}));
vi.mock('../useOnlineStatus', () => ({
  useOnlineStatus: vi.fn(() => true),
}));

import { useRecipeImportAvailable, RECIPE_IMPORT_AVAILABLE_KEY } from '../useRecipeImportAvailable';
import { getRecipeImportStatus } from '../../api/client';
import { useOnlineStatus } from '../useOnlineStatus';

const mockGetStatus = vi.mocked(getRecipeImportStatus);
const mockOnline = vi.mocked(useOnlineStatus);

describe('useRecipeImportAvailable', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockOnline.mockReturnValue(true);
    vi.mocked(localStorage.getItem).mockReturnValue(null);
  });

  it('is unknown until the server answers, then reports and caches it', async () => {
    let resolve!: (v: { enabled: boolean }) => void;
    mockGetStatus.mockReturnValue(new Promise(r => { resolve = r; }));
    const { result } = renderHook(() => useRecipeImportAvailable(true));
    expect(result.current).toBeNull();
    resolve({ enabled: true });
    await waitFor(() => expect(result.current).toBe(true));
    expect(localStorage.setItem).toHaveBeenCalledWith(RECIPE_IMPORT_AVAILABLE_KEY, 'true');
  });

  it('reports false when the server says disabled', async () => {
    mockGetStatus.mockResolvedValue({ enabled: false });
    const { result } = renderHook(() => useRecipeImportAvailable(true));
    await waitFor(() => expect(result.current).toBe(false));
  });

  it('starts from the cached answer', () => {
    vi.mocked(localStorage.getItem).mockReturnValue('true');
    mockGetStatus.mockReturnValue(new Promise(() => {}));
    const { result } = renderHook(() => useRecipeImportAvailable(true));
    expect(result.current).toBe(true);
  });

  it('keeps a known answer when the fetch fails', async () => {
    vi.mocked(localStorage.getItem).mockReturnValue('true');
    mockGetStatus.mockRejectedValue(new Error('down'));
    const { result } = renderHook(() => useRecipeImportAvailable(true));
    await waitFor(() => expect(mockGetStatus).toHaveBeenCalled());
    await Promise.resolve();
    expect(result.current).toBe(true);
  });

  it('settles on false when the fetch fails with nothing cached', async () => {
    mockGetStatus.mockRejectedValue(new Error('down'));
    const { result } = renderHook(() => useRecipeImportAvailable(true));
    await waitFor(() => expect(result.current).toBe(false));
  });

  it('settles on false while offline with nothing cached', () => {
    mockOnline.mockReturnValue(false);
    const { result } = renderHook(() => useRecipeImportAvailable(true));
    expect(result.current).toBe(false);
    expect(mockGetStatus).not.toHaveBeenCalled();
  });

  it('does not fetch while signed out', () => {
    renderHook(() => useRecipeImportAvailable(false));
    expect(mockGetStatus).not.toHaveBeenCalled();
  });

  it('refetches on reconnect', async () => {
    mockGetStatus.mockResolvedValue({ enabled: true });
    mockOnline.mockReturnValue(false);
    const { result, rerender } = renderHook(() => useRecipeImportAvailable(true));
    mockOnline.mockReturnValue(true);
    rerender();
    await waitFor(() => expect(result.current).toBe(true));
    expect(mockGetStatus).toHaveBeenCalledTimes(1);
  });

  it('re-checks when the app returns to the foreground', async () => {
    mockGetStatus.mockResolvedValueOnce({ enabled: true }).mockResolvedValueOnce({ enabled: false });
    const { result } = renderHook(() => useRecipeImportAvailable(true));
    await waitFor(() => expect(result.current).toBe(true));
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    await waitFor(() => expect(result.current).toBe(false));
    expect(mockGetStatus).toHaveBeenCalledTimes(2);
  });
});
