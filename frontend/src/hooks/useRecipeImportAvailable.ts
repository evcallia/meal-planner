import { useEffect, useState } from 'react';
import { getRecipeImportStatus } from '../api/client';
import { useOnlineStatus } from './useOnlineStatus';

export const RECIPE_IMPORT_AVAILABLE_KEY = 'meal-planner-recipe-import-available';

function readCached(): boolean | null {
  try {
    const v = localStorage.getItem(RECIPE_IMPORT_AVAILABLE_KEY);
    return v === 'true' ? true : v === 'false' ? false : null;
  } catch {
    return null;
  }
}

/**
 * Whether the server is configured for photo recipe import. null = not known
 * yet. Starts from the last answer cached in localStorage; a failed fetch or
 * being offline keeps a known answer and settles an unknown one on false.
 */
export function useRecipeImportAvailable(signedIn: boolean): boolean | null {
  const [available, setAvailable] = useState<boolean | null>(readCached);
  const isOnline = useOnlineStatus();

  useEffect(() => {
    if (!signedIn) return;
    if (!isOnline) {
      setAvailable(prev => prev ?? false);
      return;
    }
    let cancelled = false;
    getRecipeImportStatus()
      .then(({ enabled }) => {
        if (cancelled) return;
        setAvailable(enabled);
        try { localStorage.setItem(RECIPE_IMPORT_AVAILABLE_KEY, String(enabled)); } catch { /* ignore */ }
      })
      .catch(() => {
        if (!cancelled) setAvailable(prev => prev ?? false);
      });
    return () => { cancelled = true; };
  }, [signedIn, isOnline]);

  return available;
}
