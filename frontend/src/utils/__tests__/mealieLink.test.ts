import { describe, it, expect } from 'vitest';
import { linkHtml, lineRecipeId, recipeMissing, unlinkLine } from '../mealieLink';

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

  it('reads the id from the class, not the slug', () => {
    const html = linkHtml({ id: 'abc', slug: 'mr-bean-pasta', name: 'Bean' }, 'https://m.example');
    expect(lineRecipeId(html)).toBe('abc');
  });

  it('only counts the marker as a whole class token', () => {
    expect(lineRecipeId('<a href="x" class="not-mealie-recipe mr-1">x</a>')).toBeNull();
    expect(lineRecipeId('<a href="x" class="mealie-recipe-x mr-1">x</a>')).toBeNull();
    expect(unlinkLine('<a class="not-mealie-recipe">x</a>')).toBe('<a class="not-mealie-recipe">x</a>');
  });

  it('escapes attribute values and drops unsafe ids', () => {
    const html = linkHtml({ id: 'a" onclick="x', slug: 'a"b&c', name: 'N' }, 'https://m.example/');
    expect(html).toBe('<a href="https://m.example/g/home/r/a%22b%26c" class="mealie-recipe" target="_blank" rel="noopener">N</a>');
    expect(linkHtml(recipe, 'https://m.example"x')).toContain('href="https://m.example&quot;x/g/home/r/pad-thai"');
  });

  it('omits href when there is no public url', () => {
    expect(linkHtml(recipe, '')).toBe('<a class="mealie-recipe mr-abc-123">Pad Thai</a>');
  });

  it('a linked id is missing only when the synced list is non-empty and lacks it', () => {
    expect(recipeMissing('abc-123', [recipe])).toBe(false);
    expect(recipeMissing('gone', [recipe])).toBe(true);
    expect(recipeMissing('gone', [])).toBe(false);
    expect(recipeMissing('gone', undefined)).toBe(false);
    expect(recipeMissing(null, [recipe])).toBe(false);
  });
});
