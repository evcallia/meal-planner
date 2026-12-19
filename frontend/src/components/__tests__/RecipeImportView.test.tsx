import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { RecipeImportView } from '../RecipeImportView';
import type { RecipeImportJob } from '../../api/client';

const mockUpload = vi.fn();
const mockList = vi.fn();
const mockRetry = vi.fn();
const mockResize = vi.fn();

vi.mock('../../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/client')>();
  return {
    ...actual,
    uploadRecipeImport: (...a: unknown[]) => mockUpload(...a),
    listRecipeImports: () => mockList(),
    retryRecipeImport: (...a: unknown[]) => mockRetry(...a),
  };
});
vi.mock('../../lib/resizeImage', () => ({
  resizeToJpeg: (f: File) => mockResize(f),
}));

import { ApiError } from '../../api/client';

const job = (over: Partial<RecipeImportJob>): RecipeImportJob => ({
  id: 'j1', state: 'queued', book: null, error: null, created_at: '2026-01-01T00:00:00Z', recipe_urls: [], ...over,
});

const files = (...names: string[]) => names.map(n => new File([n], n, { type: 'image/jpeg' }));

function pick(list: File[]) {
  const input = document.querySelector('input[type="file"]') as HTMLInputElement;
  fireEvent.change(input, { target: { files: list } });
}

let urlCounter = 0;
const revoke = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(localStorage.getItem).mockReturnValue(null);
  urlCounter = 0;
  URL.createObjectURL = vi.fn(() => `blob:t${urlCounter++}`);
  URL.revokeObjectURL = revoke;
  mockList.mockResolvedValue([]);
  mockResize.mockImplementation(async (f: File) => new Blob([f.name], { type: 'image/jpeg' }));
  mockUpload.mockResolvedValue({ id: 'new' });
});

afterEach(() => {
  vi.useRealTimers();
});

describe('RecipeImportView picking', () => {
  it('shows thumbnails in pick order and removes one', async () => {
    render(<RecipeImportView />);
    await waitFor(() => expect(mockList).toHaveBeenCalled());
    pick(files('a', 'b', 'c'));
    let thumbs = screen.getAllByRole('img');
    expect(thumbs.map(t => t.getAttribute('src'))).toEqual(['blob:t0', 'blob:t1', 'blob:t2']);
    fireEvent.click(screen.getByRole('button', { name: 'Remove page 2' }));
    thumbs = screen.getAllByRole('img');
    expect(thumbs.map(t => t.getAttribute('src'))).toEqual(['blob:t0', 'blob:t2']);
    expect(revoke).toHaveBeenCalledWith('blob:t1');
  });

  it('disables Submit with no pages and caps at 8 with a hint', async () => {
    render(<RecipeImportView />);
    await waitFor(() => expect(mockList).toHaveBeenCalled());
    expect(screen.getByRole('button', { name: 'Submit' })).toBeDisabled();
    pick(files(...'abcdefghij'.split('')));
    expect(screen.getAllByRole('img')).toHaveLength(8);
    expect(screen.getByText(/maximum of 8 pages/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Submit' })).toBeEnabled();
  });

  it('revokes thumbnail URLs on unmount', async () => {
    const { unmount } = render(<RecipeImportView />);
    await waitFor(() => expect(mockList).toHaveBeenCalled());
    pick(files('a', 'b'));
    unmount();
    expect(revoke).toHaveBeenCalledWith('blob:t0');
    expect(revoke).toHaveBeenCalledWith('blob:t1');
  });
});

describe('RecipeImportView submit', () => {
  it('uploads resized images in thumbnail order with the book and saves the book', async () => {
    render(<RecipeImportView />);
    await waitFor(() => expect(mockList).toHaveBeenCalled());
    pick(files('a', 'b', 'c'));
    fireEvent.click(screen.getByRole('button', { name: 'Remove page 2' }));
    fireEvent.change(screen.getByLabelText('Cookbook name'), { target: { value: 'Salt Fat Acid Heat' } });
    fireEvent.click(screen.getByRole('button', { name: 'Submit' }));
    await waitFor(() => expect(mockUpload).toHaveBeenCalled());
    const [blobs, book] = mockUpload.mock.calls[0];
    expect(await Promise.all(blobs.map((b: Blob) => b.text()))).toEqual(['a', 'c']);
    expect(book).toBe('Salt Fat Acid Heat');
    expect(localStorage.setItem).toHaveBeenCalledWith('recipeImport.book', 'Salt Fat Acid Heat');
    await waitFor(() => expect(screen.queryAllByRole('img')).toHaveLength(0));
  });

  it('resizes files sequentially', async () => {
    let active = 0;
    let maxActive = 0;
    mockResize.mockImplementation(async (f: File) => {
      active++;
      maxActive = Math.max(maxActive, active);
      await Promise.resolve();
      active--;
      return new Blob([f.name], { type: 'image/jpeg' });
    });
    render(<RecipeImportView />);
    await waitFor(() => expect(mockList).toHaveBeenCalled());
    pick(files('a', 'b', 'c'));
    fireEvent.click(screen.getByRole('button', { name: 'Submit' }));
    await waitFor(() => expect(mockUpload).toHaveBeenCalled());
    expect(maxActive).toBe(1);
  });

  it('prefills the book from localStorage', async () => {
    vi.mocked(localStorage.getItem).mockImplementation((k: string) => (k === 'recipeImport.book' ? 'Old Book' : null));
    render(<RecipeImportView />);
    await waitFor(() => expect(mockList).toHaveBeenCalled());
    expect(screen.getByLabelText('Cookbook name')).toHaveValue('Old Book');
    expect(screen.getByLabelText('Cookbook name')).toHaveAttribute('maxLength', '100');
  });

  it('shows the server error detail and keeps the pages', async () => {
    mockUpload.mockRejectedValueOnce(new ApiError(400, 'Image too large'));
    render(<RecipeImportView />);
    await waitFor(() => expect(mockList).toHaveBeenCalled());
    pick(files('a'));
    fireEvent.click(screen.getByRole('button', { name: 'Submit' }));
    expect(await screen.findByText('Image too large')).toBeInTheDocument();
    expect(screen.getAllByRole('img')).toHaveLength(1);
  });
});

describe('RecipeImportView double submit', () => {
  it('creates only one job for two rapid Submit taps', async () => {
    render(<RecipeImportView />);
    await waitFor(() => expect(mockList).toHaveBeenCalled());
    pick(files('a'));
    const btn = screen.getByRole('button', { name: 'Submit' });
    fireEvent.click(btn);
    fireEvent.click(btn);
    await waitFor(() => expect(mockUpload).toHaveBeenCalled());
    expect(mockUpload).toHaveBeenCalledTimes(1);
  });
});

describe('RecipeImportView status list', () => {
  it('shows the disabled message on 404', async () => {
    mockList.mockRejectedValue(new ApiError(404, null));
    render(<RecipeImportView />);
    expect(await screen.findByText("Recipe import isn't enabled on this server")).toBeInTheDocument();
  });

  it('polls every 3s while a job is active and stops when none are', async () => {
    vi.useFakeTimers();
    mockList
      .mockResolvedValueOnce([job({ state: 'queued' })])
      .mockResolvedValueOnce([job({ state: 'reading' })])
      .mockResolvedValue([job({ state: 'done', recipe_urls: ['https://m/r/1'] })]);
    render(<RecipeImportView />);
    await act(async () => {});
    expect(mockList).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Waiting')).toBeInTheDocument();
    await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
    expect(mockList).toHaveBeenCalledTimes(2);
    expect(screen.getByText('Reading pages')).toBeInTheDocument();
    await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
    expect(mockList).toHaveBeenCalledTimes(3);
    expect(screen.getByText('Added')).toBeInTheDocument();
    await act(async () => { await vi.advanceTimersByTimeAsync(10000); });
    expect(mockList).toHaveBeenCalledTimes(3);
  });

  it('stops polling on unmount', async () => {
    vi.useFakeTimers();
    mockList.mockResolvedValue([job({ state: 'creating' })]);
    const { unmount } = render(<RecipeImportView />);
    await act(async () => {});
    expect(screen.getByText('Adding to Mealie')).toBeInTheDocument();
    unmount();
    await act(async () => { await vi.advanceTimersByTimeAsync(9000); });
    expect(mockList).toHaveBeenCalledTimes(1);
  });

  it('shows a failed job with its error and retries it', async () => {
    mockList.mockResolvedValue([job({ state: 'failed', error: 'boom' })]);
    mockRetry.mockResolvedValue(undefined);
    render(<RecipeImportView />);
    expect(await screen.findByText('Failed: boom')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(mockRetry).toHaveBeenCalledWith('j1'));
    await waitFor(() => expect(mockList).toHaveBeenCalledTimes(2));
  });

  it('links each recipe of a done job to Mealie', async () => {
    mockList.mockResolvedValue([job({ state: 'done', recipe_urls: ['https://m/r/1', 'https://m/r/2'] })]);
    render(<RecipeImportView />);
    const links = await screen.findAllByRole('link', { name: 'Open in Mealie' });
    expect(links.map(l => l.getAttribute('href'))).toEqual(['https://m/r/1', 'https://m/r/2']);
    links.forEach(l => {
      expect(l).toHaveAttribute('target', '_blank');
      expect(l).toHaveAttribute('rel', expect.stringContaining('noopener'));
    });
  });

  it('skips a poll tick while a GET is still pending', async () => {
    vi.useFakeTimers();
    let release: (v: RecipeImportJob[]) => void = () => {};
    mockList.mockResolvedValueOnce([job({ state: 'queued' })]);
    mockList.mockImplementationOnce(() => new Promise<RecipeImportJob[]>(r => { release = r; }));
    render(<RecipeImportView />);
    await act(async () => {});
    await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
    expect(mockList).toHaveBeenCalledTimes(2);
    await act(async () => { await vi.advanceTimersByTimeAsync(9000); });
    expect(mockList).toHaveBeenCalledTimes(2);
    await act(async () => { release([job({ state: 'done' })]); });
  });

  it('shows a message when retry fails', async () => {
    mockList.mockResolvedValue([job({ state: 'failed', error: 'boom' })]);
    mockRetry.mockRejectedValue(new ApiError(409, null));
    render(<RecipeImportView />);
    fireEvent.click(await screen.findByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('That import is no longer failed.')).toBeInTheDocument();
  });
});
