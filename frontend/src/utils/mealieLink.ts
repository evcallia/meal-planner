import type { MealieRecipe } from '../api/client';

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

// Matches only anchors carrying the mealie-recipe marker class; ordinary links never match.
const RECIPE_ANCHOR = /<a\b[^>]*\bclass="[^"]*\bmealie-recipe\b[^"]*"[^>]*>([\s\S]*?)<\/a>/;
const RECIPE_ID = /\bmr-([A-Za-z0-9-]+)/;

export function linkHtml(r: MealieRecipe, publicUrl: string): string {
  return `<a href="${publicUrl}/g/home/r/${r.slug}" class="mealie-recipe mr-${r.id}" target="_blank" rel="noopener">${escapeHtml(r.name)}</a>`;
}

export function lineRecipeId(lineHtml: string): string | null {
  const anchor = lineHtml.match(RECIPE_ANCHOR);
  if (!anchor) return null;
  return anchor[0].match(RECIPE_ID)?.[1] ?? null;
}

export function unlinkLine(lineHtml: string): string {
  return lineHtml.replace(new RegExp(RECIPE_ANCHOR.source, 'g'), '$1');
}
