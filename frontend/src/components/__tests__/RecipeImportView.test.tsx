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
  thumbnailDataUrl: async (f: File) => `data:t-${f.name}`,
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


beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(localStorage.getItem).mockReturnValue(null);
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
    await waitFor(() => expect(screen.getAllByRole('img')).toHaveLength(3));
    let thumbs = screen.getAllByRole('img');
    expect(thumbs.map(t => t.getAttribute('src'))).toEqual(['data:t-a', 'data:t-b', 'data:t-c']);
    fireEvent.click(screen.getByRole('button', { name: 'Remove page 2' }));
    thumbs = screen.getAllByRole('img');
    expect(thumbs.map(t => t.getAttribute('src'))).toEqual(['data:t-a', 'data:t-c']);
  });

  it('disables Submit with no pages and caps at 8 with a hint', async () => {
    render(<RecipeImportView />);
    await waitFor(() => expect(mockList).toHaveBeenCalled());
    expect(screen.getByRole('button', { name: 'Submit' })).toBeDisabled();
    pick(files(...'abcdefghij'.split('')));
    await waitFor(() => expect(screen.getAllByRole('img')).toHaveLength(8));
    expect(screen.getByText(/maximum of 8 pages/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Submit' })).toBeEnabled();
  });

  it('shows a placeholder until the preview is ready', async () => {
    render(<RecipeImportView />);
    await waitFor(() => expect(mockList).toHaveBeenCalled());
    pick(files('a'));
    expect(screen.getByText('Page 1')).toBeInTheDocument();
    expect(await screen.findByRole('img', { name: 'Page 1' })).toHaveAttribute('src', 'data:t-a');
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

describe('RecipeImportView unreadable photo', () => {
  it('says a photo could not be read when resizing fails', async () => {
    mockResize.mockRejectedValueOnce(new Error('decode failed'));
    render(<RecipeImportView />);
    await waitFor(() => expect(mockList).toHaveBeenCalled());
    pick(files('a.heic'));
    fireEvent.click(screen.getByRole('button', { name: 'Submit' }));
    expect(await screen.findByText("Couldn't read one of the photos. Try a JPEG.")).toBeInTheDocument();
    expect(mockUpload).not.toHaveBeenCalled();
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

  it('shows recipe titles once parsed, with the book underneath', async () => {
    mockList.mockResolvedValue([job({ state: 'done', book: 'Thrive', titles: ['Soup', 'Bread'], recipe_urls: ['https://m/r/1'] })]);
    render(<RecipeImportView />);
    expect(await screen.findByText('Soup, Bread')).toBeInTheDocument();
    expect(screen.getByText('Thrive')).toBeInTheDocument();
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

  it('sends one retry for two rapid Retry taps', async () => {
    mockList.mockResolvedValue([job({ state: 'failed', error: 'boom' })]);
    let release: () => void = () => {};
    mockRetry.mockImplementation(() => new Promise<void>(r => { release = r; }));
    render(<RecipeImportView />);
    const btn = await screen.findByRole('button', { name: 'Retry' });
    fireEvent.click(btn);
    fireEvent.click(btn);
    await waitFor(() => expect(mockRetry).toHaveBeenCalledTimes(1));
    expect(screen.getByRole('button', { name: 'Retry' })).toBeDisabled();
    mockList.mockResolvedValue([job({ state: 'queued' })]);
    await act(async () => { release(); });
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument());
    expect(mockRetry).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('That import is no longer failed.')).not.toBeInTheDocument();
  });

  it('shows a message when retry fails', async () => {
    mockList.mockResolvedValue([job({ state: 'failed', error: 'boom' })]);
    mockRetry.mockRejectedValue(new ApiError(409, null));
    render(<RecipeImportView />);
    fireEvent.click(await screen.findByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('That import is no longer failed.')).toBeInTheDocument();
  });

  it('adds the recipe app link beside Open in Mealie when set', async () => {
    mockList.mockResolvedValue([job({ state: 'done', recipe_urls: ['https://m.example/g/home/r/falafel-bowl'] })]);
    render(<RecipeImportView recipeApp={{ name: 'Meshi', link: 'meshi://recipe/{slug}' }} />);
    const app = await screen.findByRole('link', { name: 'Open in Meshi' });
    expect(app).toHaveAttribute('href', 'meshi://recipe/falafel-bowl');
    expect(app).not.toHaveAttribute('target');
    expect(screen.getByRole('link', { name: 'Open in Mealie' })).toHaveAttribute('href', 'https://m.example/g/home/r/falafel-bowl');
  });

  it('shows only Open in Mealie without a recipe app', async () => {
    mockList.mockResolvedValue([job({ state: 'done', recipe_urls: ['https://m.example/g/home/r/falafel-bowl'] })]);
    render(<RecipeImportView />);
    await screen.findByRole('link', { name: 'Open in Mealie' });
    expect(screen.queryByRole('link', { name: /Meshi/ })).toBeNull();
  });
});
