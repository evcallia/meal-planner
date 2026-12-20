import type { MealieRecipe } from '../api/client';

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function escapeAttr(s: string): string {
  return escapeHtml(s).replace(/"/g, '&quot;');
}

const ANCHOR = /<a\b([^>]*)>([\s\S]*?)<\/a>/g;
const CLASS_ATTR = /(?:^|\s)class="([^"]*)"/;
const MARKER = /(?:^|\s)mealie-recipe(?:\s|$)/;
const ID_TOKEN = /(?:^|\s)mr-([A-Za-z0-9-]+)(?=\s|$)/;
const SAFE_ID = /^[A-Za-z0-9-]+$/;

// Recipe page in Mealie, or '' without a public URL.
export function recipeUrl(r: MealieRecipe, publicUrl: string): string {
  const base = publicUrl.replace(/\/+$/, '');
  return base ? `${base}/g/home/r/${encodeURIComponent(r.slug)}` : '';
}

export function linkHtml(r: MealieRecipe, publicUrl: string): string {
  const url = recipeUrl(r, publicUrl);
  const href = url ? ` href="${escapeAttr(url)}"` : '';
  const idClass = SAFE_ID.test(r.id) ? ` mr-${r.id}` : '';
  const target = url ? ' target="_blank" rel="noopener"' : '';
  return `<a${href} class="mealie-recipe${idClass}"${target}>${escapeHtml(r.name)}</a>`;
}

function recipeClass(attrs: string): string | null {
  const cls = attrs.match(CLASS_ATTR)?.[1];
  return cls !== undefined && MARKER.test(cls) ? cls : null;
}

export function lineRecipeId(lineHtml: string): string | null {
  for (const m of lineHtml.matchAll(ANCHOR)) {
    const cls = recipeClass(m[1]);
    if (cls === null) continue;
    return cls.match(ID_TOKEN)?.[1] ?? null;
  }
  return null;
}

export function unlinkLine(lineHtml: string): string {
  return lineHtml.replace(ANCHOR, (whole, attrs: string, inner: string) =>
    recipeClass(attrs) === null ? whole : inner);
}

// A linked recipe is gone from Mealie when the synced list has entries but not its id.
// An empty list means not synced yet, so links stay as they are.
export function recipeMissing(id: string | null, recipes: MealieRecipe[] | undefined): boolean {
  return id !== null && !!recipes && recipes.length > 0 && !recipes.some(r => r.id === id);
}
