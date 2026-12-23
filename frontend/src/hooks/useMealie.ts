import { useCallback, useEffect, useRef, useState } from 'react';
import { getMealieStatus, listMealieRecipes, syncMealieRecipes, type MealieRecipe } from '../api/client';
import { useOnlineStatus } from './useOnlineStatus';

export const MEALIE_AVAILABLE_KEY = 'meal-planner-mealie-available';
export const MEALIE_URL_KEY = 'meal-planner-mealie-url';
export const MEALIE_RECIPES_KEY = 'meal-planner-mealie-recipes';

function readItem(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeItem(key: string, value: string) {
  try { localStorage.setItem(key, value); } catch { /* ignore */ }
}

function readAvailable(): boolean | null {
  const v = readItem(MEALIE_AVAILABLE_KEY);
  return v === 'true' ? true : v === 'false' ? false : null;
}

function readRecipes(): MealieRecipe[] {
  try {
    const parsed = JSON.parse(readItem(MEALIE_RECIPES_KEY) ?? '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

// Recipe suggestions while typing: the user's setting is on and Mealie is known to be available.
export function canSuggestRecipes(settingOn: boolean | undefined, available: boolean | null): boolean {
  return settingOn === true && available === true;
}

/**
 * Mealie linking state. available is null until known (cached answer first;
 * a failed fetch keeps a known answer and settles an unknown one on false).
 * With `enabled` (the user setting) on and Mealie available, the recipe list
 * is synced once and reloaded; the cached list is served meanwhile.
 */
export function useMealie(signedIn: boolean, enabled: boolean = false) {
  const [available, setAvailable] = useState<boolean | null>(readAvailable);
  const [publicUrl, setPublicUrl] = useState<string>(() => readItem(MEALIE_URL_KEY) ?? '');
  const [recipes, setRecipes] = useState<MealieRecipe[]>(readRecipes);
  const isOnline = useOnlineStatus();
  const [checks, setChecks] = useState(0);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  // Re-check when the app returns to the foreground: server config can change.
  useEffect(() => {
    const onVisible = () => { if (document.visibilityState === 'visible') setChecks(n => n + 1); };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, []);

  useEffect(() => {
    if (!signedIn) return;
    if (!isOnline) {
      setAvailable(prev => prev ?? false);
      return;
    }
    let cancelled = false;
    getMealieStatus()
      .then(({ enabled: on, public_url }) => {
        if (cancelled) return;
        setAvailable(on);
        setPublicUrl(public_url ?? '');
        writeItem(MEALIE_AVAILABLE_KEY, String(on));
        writeItem(MEALIE_URL_KEY, public_url ?? '');
      })
      .catch(() => {
        if (!cancelled) setAvailable(prev => prev ?? false);
      });
    return () => { cancelled = true; };
  }, [signedIn, isOnline, checks]);

  // Syncs (the server skips it when fresh unless forced), then reloads the list.
  // Resolves false on failure.
  const sync = useCallback(async (force: boolean = false): Promise<boolean> => {
    try {
      await syncMealieRecipes(force);
      const list = await listMealieRecipes();
      if (mounted.current) {
        setRecipes(list);
        writeItem(MEALIE_RECIPES_KEY, JSON.stringify(list));
      }
      return true;
    } catch {
      // Keep the cached list.
      return false;
    }
  }, []);

  useEffect(() => {
    if (!signedIn || !isOnline || !enabled || available !== true) return;
    void sync(false);
  }, [signedIn, isOnline, enabled, available, sync]);

  return { available, publicUrl, recipes, sync };
}
