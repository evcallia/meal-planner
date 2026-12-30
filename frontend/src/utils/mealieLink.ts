import type { MealieRecipe } from '../api/client';
import { decodeHtmlEntities } from './html';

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
const HREF_ATTR = /(?:^|\s)href="([^"]*)"/;
const LEADING_SEPARATOR = /^(?:[\s+,&/]+|(?:and|with)(?![\p{L}\p{N}]))*/iu;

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

// One recipe anchor on a line: name is its visible text, href its stored link.
export interface LineRecipe {
  id: string;
  name: string;
  href: string | null;
}

// Recipe anchors on a line in order, one per id; anchors without a usable id are skipped.
export function lineRecipes(lineHtml: string): LineRecipe[] {
  const out: LineRecipe[] = [];
  for (const m of lineHtml.matchAll(ANCHOR)) {
    const id = recipeClass(m[1])?.match(ID_TOKEN)?.[1];
    if (!id || out.some(r => r.id === id)) continue;
    const href = m[1].match(HREF_ATTR)?.[1];
    out.push({
      id,
      name: decodeHtmlEntities(m[2].replace(/<[^>]*>/g, '')).trim(),
      href: href === undefined ? null : decodeHtmlEntities(href),
    });
  }
  return out;
}

export function lineRecipeIds(lineHtml: string): string[] {
  return lineRecipes(lineHtml).map(r => r.id);
}

// Replaces recipe anchors with their text: every one, or only those linking to id.
export function unlinkLine(lineHtml: string, id?: string): string {
  return lineHtml.replace(ANCHOR, (whole, attrs: string, inner: string) => {
    const cls = recipeClass(attrs);
    if (cls === null) return whole;
    if (id !== undefined && cls.match(ID_TOKEN)?.[1] !== id) return whole;
    return inner;
  });
}

// Splits text typed after a link into its leading separator ("+", ",", "&", "/",
// "and", "with", whitespace) and the rest, which is the suggestion query.
export function splitSeparator(text: string): { separator: string; query: string } {
  const separator = text.match(LEADING_SEPARATOR)?.[0] ?? '';
  return { separator, query: text.slice(separator.length) };
}

// A linked recipe is gone from Mealie when the synced list has entries but not its id.
// An empty list means not synced yet, so links stay as they are.
export function recipeMissing(id: string | null, recipes: MealieRecipe[] | undefined): boolean {
  return id !== null && !!recipes && recipes.length > 0 && !recipes.some(r => r.id === id);
}

const UNSAFE_SCHEME = /^\s*(?:javascript|data|vbscript):/i;

// Recipe link in another app from a user template: {slug} and {url} (the Mealie
// recipe URL) are filled in percent-encoded; a template with neither gets the slug appended.
export function appRecipeUrl(template: string, recipeSlug: string, mealieUrl: string): string {
  const t = template.trim();
  if (!t || !recipeSlug || UNSAFE_SCHEME.test(t)) return '';
  const slug = encodeURIComponent(recipeSlug);
  if (!t.includes('{slug}') && !t.includes('{url}')) return t + slug;
  if (t.includes('{url}') && !mealieUrl) return '';
  return t.split('{slug}').join(slug).split('{url}').join(encodeURIComponent(mealieUrl));
}

// Slug of a Mealie recipe page URL (…/r/<slug>), or '' when it is not one.
export function recipeSlugFromUrl(url: string): string {
  const m = url.match(/\/r\/([^/?#]+)\/?(?:[?#]|$)/);
  if (!m) return '';
  try {
    return decodeURIComponent(m[1]);
  } catch {
    return '';
  }
}
