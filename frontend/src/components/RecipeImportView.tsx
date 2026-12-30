import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ApiError,
  listRecipeImports,
  retryRecipeImport,
  uploadRecipeImport,
  type RecipeImportJob,
  type RecipeImportState,
} from '../api/client';
import { resizeToJpeg, thumbnailDataUrl } from '../lib/resizeImage';
import { appRecipeUrl, recipeSlugFromUrl } from '../utils/mealieLink';

const MAX_PAGES = 8;
const POLL_MS = 3000;
const BOOK_KEY = 'recipeImport.book';
const ACTIVE_STATES: RecipeImportState[] = ['queued', 'reading', 'creating'];

const STATE_LABELS: Record<Exclude<RecipeImportState, 'failed'>, string> = {
  queued: 'Waiting',
  reading: 'Reading pages',
  creating: 'Adding to Mealie',
  done: 'Added',
};

interface Page {
  id: number;
  file: File;
  url: string | null;
}

function readSavedBook(): string {
  try {
    return localStorage.getItem(BOOK_KEY) ?? '';
  } catch {
    return '';
  }
}

// recipeApp adds an Open in <name> link beside each Open in Mealie.
export function RecipeImportView({ recipeApp }: { recipeApp?: { name: string; link: string } } = {}) {
  const [pages, setPages] = useState<Page[]>([]);
  const [book, setBook] = useState(readSavedBook);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [jobs, setJobs] = useState<RecipeImportJob[]>([]);
  const [disabled, setDisabled] = useState(false);
  const nextId = useRef(0);
  const mounted = useRef(true);
  const polling = useRef(false);
  const submittingRef = useRef(false);
  const [retryError, setRetryError] = useState<string | null>(null);
  const [retrying, setRetrying] = useState<ReadonlySet<string>>(new Set());
  const retryingRef = useRef(new Set<string>());

  const refresh = useCallback(async () => {
    try {
      const list = await listRecipeImports();
      if (!mounted.current) return;
      setJobs(list);
      setDisabled(false);
    } catch (e) {
      if (!mounted.current) return;
      if (e instanceof ApiError && e.status === 404) setDisabled(true);
    }
  }, []);

  useEffect(() => {
    mounted.current = true;
    refresh();
    return () => {
      mounted.current = false;
    };
  }, [refresh]);

  const hasActive = jobs.some(j => ACTIVE_STATES.includes(j.state));
  useEffect(() => {
    if (!hasActive || disabled) return;
    const timer = setInterval(async () => {
      if (polling.current) return;
      polling.current = true;
      try {
        await refresh();
      } finally {
        polling.current = false;
      }
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [hasActive, disabled, refresh]);

  const handlePick = (e: React.ChangeEvent<HTMLInputElement>) => {
    const picked = Array.from(e.target.files ?? []);
    e.target.value = '';
    if (picked.length === 0) return;
    const added: Page[] = picked
      .slice(0, Math.max(0, MAX_PAGES - pages.length))
      .map(file => ({ id: nextId.current++, file, url: null }));
    setPages(prev => [...prev, ...added].slice(0, MAX_PAGES));
    for (const page of added) {
      thumbnailDataUrl(page.file)
        .then(url => {
          if (mounted.current) setPages(prev => prev.map(p => (p.id === page.id ? { ...p, url } : p)));
        })
        .catch(() => { /* preview only; the upload decodes the file again */ });
    }
  };

  const removePage = (id: number) => {
    setPages(prev => prev.filter(p => p.id !== id));
  };

  const handleSubmit = async () => {
    if (pages.length === 0 || submittingRef.current) return;
    submittingRef.current = true;
    setSubmitting(true);
    setError(null);
    const trimmedBook = book.trim();
    try {
      localStorage.setItem(BOOK_KEY, trimmedBook);
    } catch { /* storage unavailable */ }
    try {
      const blobs: Blob[] = [];
      try {
        for (const page of pages) {
          blobs.push(await resizeToJpeg(page.file));
        }
      } catch {
        if (mounted.current) setError("Couldn't read one of the photos. Try a JPEG.");
        return;
      }
      await uploadRecipeImport(blobs, trimmedBook);
      if (!mounted.current) return;
      setPages([]);
      refresh();
    } catch (e) {
      if (!mounted.current) return;
      if (e instanceof ApiError && e.status === 404) {
        setDisabled(true);
      } else if (e instanceof ApiError && e.detail) {
        setError(e.detail);
      } else if (e instanceof ApiError && e.status === 413) {
        setError('Upload too large');
      } else {
        setError('Upload failed. Check your connection and try again.');
      }
    } finally {
      submittingRef.current = false;
      if (mounted.current) setSubmitting(false);
    }
  };

  // The guard holds until the list is refreshed, so the job no longer shows as failed.
  const handleRetry = async (id: string) => {
    if (retryingRef.current.has(id)) return;
    retryingRef.current.add(id);
    setRetrying(new Set(retryingRef.current));
    setRetryError(null);
    try {
      await retryRecipeImport(id);
    } catch (e) {
      if (mounted.current) {
        if (e instanceof ApiError && e.status === 409) setRetryError('That import is no longer failed.');
        else if (e instanceof ApiError && e.status === 404) setRetryError('That import no longer exists.');
        else setRetryError('Retry failed. Check your connection and try again.');
      }
    }
    try {
      await refresh();
    } finally {
      retryingRef.current.delete(id);
      if (mounted.current) setRetrying(new Set(retryingRef.current));
    }
  };

  if (disabled) {
    return (
      <p className="py-8 text-center text-gray-500 dark:text-gray-400">
        Recipe import isn't enabled on this server
      </p>
    );
  }

  return (
    <div className="space-y-6 py-4">
      <section className="rounded-lg bg-white dark:bg-gray-800 shadow p-4 space-y-3">
        <label className="block text-sm font-medium text-gray-700 dark:text-gray-300" htmlFor="recipe-import-book">
          Cookbook name
        </label>
        <input
          id="recipe-import-book"
          type="text"
          maxLength={100}
          value={book}
          onChange={e => setBook(e.target.value)}
          placeholder="Optional, e.g. Salt Fat Acid Heat"
          className="w-full rounded-md border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 px-3 py-2 text-base text-gray-900 dark:text-gray-100"
        />
        <p className="text-xs text-gray-500 dark:text-gray-400">Saved as the recipe source, with the page number.</p>

        <label className="block">
          <span className="sr-only">Choose photos</span>
          <input
            type="file"
            accept="image/*"
            multiple
            onChange={handlePick}
            disabled={submitting || pages.length >= MAX_PAGES}
            className="peer sr-only"
          />
          <span
            aria-hidden="true"
            className="flex w-full cursor-pointer items-center justify-center rounded-md border-2 border-dashed border-gray-300 dark:border-gray-600 px-4 py-6 text-sm font-medium text-gray-700 dark:text-gray-300 peer-disabled:cursor-not-allowed peer-disabled:opacity-50 peer-focus-visible:ring-2 peer-focus-visible:ring-blue-500"
          >
            {pages.length === 0 ? 'Take or choose photos' : 'Add more pages'}
          </span>
        </label>

        {pages.length > 0 && (
          <ul className="grid grid-cols-4 gap-2">
            {pages.map((page, i) => (
              <li key={page.id} className="relative">
                {page.url ? (
                  <img
                    src={page.url}
                    alt={`Page ${i + 1}`}
                    className="w-full aspect-[3/4] object-cover rounded-md"
                  />
                ) : (
                  <div className="w-full aspect-[3/4] rounded-md bg-gray-200 dark:bg-gray-700 flex items-center justify-center text-xs text-gray-500 dark:text-gray-400">
                    Page {i + 1}
                  </div>
                )}
                <button
                  type="button"
                  aria-label={`Remove page ${i + 1}`}
                  onClick={() => removePage(page.id)}
                  disabled={submitting}
                  className="absolute top-1 right-1 h-6 w-6 rounded-full bg-black/60 text-white text-sm leading-6"
                >
                  ×
                </button>
              </li>
            ))}
          </ul>
        )}

        {pages.length >= MAX_PAGES && (
          <p className="text-sm text-gray-500 dark:text-gray-400">Maximum of {MAX_PAGES} pages per import</p>
        )}
        {error && <p className="text-sm text-red-500" role="alert">{error}</p>}

        <button
          type="button"
          onClick={handleSubmit}
          disabled={pages.length === 0 || submitting}
          className="w-full rounded-md bg-blue-600 px-4 py-2 font-medium text-white disabled:opacity-50"
        >
          {submitting ? 'Uploading…' : 'Submit'}
        </button>
      </section>

      {jobs.length > 0 && (
        <section className="space-y-2">
          <h2 className="text-sm font-semibold text-gray-700 dark:text-gray-300">Imports</h2>
          {retryError && <p className="text-sm text-red-500" role="alert">{retryError}</p>}
          <ul className="space-y-2">
            {jobs.map(job => (
              <li key={job.id} className="rounded-lg bg-white dark:bg-gray-800 shadow p-3 flex items-center justify-between gap-3">
                <div className="min-w-0">
                  {job.titles && job.titles.length > 0 ? (
                    <>
                      <div className="text-sm font-medium text-gray-900 dark:text-gray-100 break-words">{job.titles.join(', ')}</div>
                      {job.book && <div className="truncate text-xs text-gray-500 dark:text-gray-400">{job.book}</div>}
                    </>
                  ) : (
                    job.book && <div className="truncate text-sm font-medium text-gray-900 dark:text-gray-100">{job.book}</div>
                  )}
                  <div className="text-sm text-gray-600 dark:text-gray-400 break-words">
                    {job.state === 'failed' ? `Failed: ${job.error ?? 'Unknown error'}` : STATE_LABELS[job.state]}
                  </div>
                </div>
                {job.state === 'failed' && (
                  <button
                    type="button"
                    onClick={() => handleRetry(job.id)}
                    disabled={retrying.has(job.id)}
                    className="shrink-0 rounded-md border border-gray-300 dark:border-gray-600 px-3 py-1 text-sm disabled:opacity-50"
                  >
                    Retry
                  </button>
                )}
                {job.state === 'done' && (
                  <div className="shrink-0 flex flex-col items-end gap-1">
                    {job.recipe_urls.map(url => {
                      const appUrl = recipeApp ? appRecipeUrl(recipeApp.link, recipeSlugFromUrl(url), url) : '';
                      return (
                        <div key={url} className="flex flex-col items-end gap-1">
                          <a
                            href={url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="text-sm text-blue-600 dark:text-blue-400 underline"
                          >
                            Open in Mealie
                          </a>
                          {appUrl && (
                            // No target: a new tab for an app scheme is left blank in a standalone PWA.
                            <a href={appUrl} className="text-sm text-blue-600 dark:text-blue-400 underline">
                              Open in {recipeApp!.name}
                            </a>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
