import { describe, it, expect } from 'vitest';
import { linkHtml, lineRecipeId, unlinkLine } from '../mealieLink';

const recipe = { id: 'abc-123', slug: 'pad-thai', name: 'Pad Thai' };

describe('mealieLink', () => {
  it('builds the recipe anchor', () => {
    expect(linkHtml(recipe, 'https://mealie.example')).toBe(
      '<a href="https://mealie.example/g/home/r/pad-thai" class="mealie-recipe mr-abc-123" target="_blank" rel="noopener">Pad Thai</a>'
    );
  });

  it('escapes markup in the name', () => {
    const html = linkHtml({ ...recipe, name: 'Mac <b> & "Cheese"' }, 'https://m.example');
    expect(html).toContain('>Mac &lt;b&gt; &amp; "Cheese"</a>');
    expect(html).not.toContain('<b>');
  });

  it('round-trips the recipe id', () => {
    expect(lineRecipeId(`dinner: ${linkHtml(recipe, 'https://m.example')}`)).toBe('abc-123');
  });

  it('returns null for plain text and ordinary links', () => {
    expect(lineRecipeId('just pasta')).toBeNull();
    expect(lineRecipeId('<a href="https://x.example">pasta</a>')).toBeNull();
  });

  it('unlinks to the anchor text and keeps other markup', () => {
    const line = `<b>Tonight</b> ${linkHtml({ ...recipe, name: 'A & B' }, 'https://m.example')} yum`;
    expect(unlinkLine(line)).toBe('<b>Tonight</b> A &amp; B yum');
  });

  it('leaves ordinary links alone when unlinking', () => {
    const line = '<a href="https://x.example">pasta</a>';
    expect(unlinkLine(line)).toBe(line);
  });
});
