import { describe, it, expect } from 'vitest';
import { appRecipeUrl, linkHtml, recipeSlugFromUrl, lineRecipeIds, lineRecipes, recipeMissing, splitSeparator, unlinkLine } from '../mealieLink';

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
    expect(lineRecipeIds(`dinner: ${linkHtml(recipe, 'https://m.example')}`)).toEqual(['abc-123']);
  });

  it('returns null for plain text and ordinary links', () => {
    expect(lineRecipeIds('just pasta')).toEqual([]);
    expect(lineRecipeIds('<a href="https://x.example">pasta</a>')).toEqual([]);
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
    expect(lineRecipeIds(html)).toEqual(['abc']);
  });

  it('only counts the marker as a whole class token', () => {
    expect(lineRecipeIds('<a href="x" class="not-mealie-recipe mr-1">x</a>')).toEqual([]);
    expect(lineRecipeIds('<a href="x" class="mealie-recipe-x mr-1">x</a>')).toEqual([]);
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

describe('mealieLink with several recipes on a line', () => {
  const salmon = { id: 's1', slug: 'salmon', name: 'Salmon' };
  const rice = { id: 'r2', slug: 'rice-pilaf', name: 'Rice & Pilaf' };
  const line = `${linkHtml(salmon, 'https://m.example')} + ${linkHtml(rice, 'https://m.example')}`;

  it('lists every recipe in order, once per id, with name and href', () => {
    expect(lineRecipeIds(line)).toEqual(['s1', 'r2']);
    expect(lineRecipes(`${line} ${linkHtml(salmon, '')}`)).toEqual([
      { id: 's1', name: 'Salmon', href: 'https://m.example/g/home/r/salmon' },
      { id: 'r2', name: 'Rice & Pilaf', href: 'https://m.example/g/home/r/rice-pilaf' },
    ]);
  });

  it('skips recipe anchors without a usable id', () => {
    expect(lineRecipeIds(`<a class="mealie-recipe">x</a> ${linkHtml(rice, '')}`)).toEqual(['r2']);
  });

  it('unlinks only the given recipe and keeps the separator', () => {
    expect(unlinkLine(line, 's1')).toBe(`Salmon + ${linkHtml(rice, 'https://m.example')}`);
    expect(unlinkLine(line, 'r2')).toBe(`${linkHtml(salmon, 'https://m.example')} + Rice &amp; Pilaf`);
    expect(unlinkLine(line, 'zz')).toBe(line);
    expect(unlinkLine(line)).toBe('Salmon + Rice &amp; Pilaf');
  });

  it.each([
    [' + rice', ' + ', 'rice'],
    [', rice', ', ', 'rice'],
    [' & rice', ' & ', 'rice'],
    [' / rice', ' / ', 'rice'],
    [' and rice', ' and ', 'rice'],
    [' With rice', ' With ', 'rice'],
    ['\u00a0and\u00a0with rice', '\u00a0and\u00a0with ', 'rice'],
    [' andouille', ' ', 'andouille'],
    ['rice', '', 'rice'],
    [' + ', ' + ', ''],
  ])('splits %j into separator and query', (text, separator, query) => {
    expect(splitSeparator(text)).toEqual({ separator, query });
  });
});


describe('appRecipeUrl', () => {
  const r = { id: 'd4', slug: 'tacos-al-pastor', name: 'Tacos' }
  const mealie = 'https://mealie.example/g/home/r/tacos-al-pastor'

  it('fills {slug}', () => {
    expect(appRecipeUrl('meshi://recipe/{slug}', r.slug, mealie)).toBe('meshi://recipe/tacos-al-pastor')
  })

  it('fills {url} percent-encoded', () => {
    expect(appRecipeUrl('meshi://recipe?url={url}', r.slug, mealie))
      .toBe('meshi://recipe?url=https%3A%2F%2Fmealie.example%2Fg%2Fhome%2Fr%2Ftacos-al-pastor')
  })

  it('appends the slug to a template with no placeholder', () => {
    expect(appRecipeUrl(' meshi://recipe/ ', r.slug, mealie)).toBe('meshi://recipe/tacos-al-pastor')
  })

  it('returns empty for a blank or script template, or {url} without a Mealie URL', () => {
    expect(appRecipeUrl('  ', r.slug, mealie)).toBe('')
    expect(appRecipeUrl('javascript:alert(1)//{slug}', r.slug, mealie)).toBe('')
    expect(appRecipeUrl('meshi://recipe?url={url}', r.slug, '')).toBe('')
  })
})

describe('recipeSlugFromUrl', () => {
  it('reads the slug from a Mealie recipe URL', () => {
    expect(recipeSlugFromUrl('https://mealie.example/g/home/r/tacos-al-pastor')).toBe('tacos-al-pastor')
    expect(recipeSlugFromUrl('https://mealie.example/g/home/r/caf%C3%A9-au-lait/?x=1')).toBe('café-au-lait')
  })

  it('returns empty for other URLs', () => {
    expect(recipeSlugFromUrl('https://mealie.example/g/home')).toBe('')
    expect(recipeSlugFromUrl('')).toBe('')
  })
})
