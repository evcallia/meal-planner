import { describe, it, expect } from 'vitest';
import { linkHtml } from '../mealieLink';
import { recipeTarget } from '../recipeSegment';

const URL = 'https://m.example';
const salmon = { id: 's1', slug: 'salmon', name: 'Salmon' };
const rice = { id: 'r2', slug: 'rice-pilaf', name: 'Rice Pilaf' };
const beans = { id: 'b3', slug: 'beans', name: 'Beans' };

function line(html: string): HTMLDivElement {
  const div = document.createElement('div');
  div.innerHTML = html;
  return div;
}

function fragment(html: string): DocumentFragment {
  const tpl = document.createElement('template');
  tpl.innerHTML = html;
  return tpl.content;
}

describe('recipeTarget', () => {
  it('targets the whole line when it has no link', () => {
    const div = line('Salmon <b>tonight</b>');
    const t = recipeTarget(Array.from(div.childNodes), div.firstChild)!;
    expect(t.query).toBe('Salmon tonight');
    expect(t.linkedIds).toEqual([]);
    t.apply(fragment(linkHtml(salmon, URL)));
    expect(div.innerHTML).toBe(linkHtml(salmon, URL));
  });

  it('targets the text after the last link, without its separator', () => {
    const div = line(`${linkHtml(salmon, URL)} + ric`);
    const t = recipeTarget(Array.from(div.childNodes), div.lastChild)!;
    expect(t.query).toBe('ric');
    expect(t.linkedIds).toEqual(['s1']);
    const inserted = t.apply(fragment(linkHtml(rice, URL)));
    expect(div.innerHTML).toBe(`${linkHtml(salmon, URL)} + ${linkHtml(rice, URL)}`);
    expect(inserted).toBe(div.lastChild);
  });

  it('links a third segment and keeps earlier links and separators as they are', () => {
    const div = line(`${linkHtml(salmon, URL)}, ${linkHtml(rice, URL)} and <i>be</i>`);
    const t = recipeTarget(Array.from(div.childNodes), div.lastChild!.firstChild)!;
    expect(t.query).toBe('be');
    expect(t.linkedIds).toEqual(['s1', 'r2']);
    t.apply(fragment(linkHtml(beans, URL)));
    expect(div.innerHTML).toBe(`${linkHtml(salmon, URL)}, ${linkHtml(rice, URL)} and ${linkHtml(beans, URL)}`);
  });

  it('has an empty query when nothing follows the last link', () => {
    const div = line(`${linkHtml(salmon, URL)} with `);
    expect(recipeTarget(Array.from(div.childNodes), div.lastChild)!.query).toBe('');
  });

  it('targets the link holding the caret, leaving the others', () => {
    const div = line(`${linkHtml(salmon, URL)} + ${linkHtml(rice, URL)}`);
    const first = div.querySelector('a')!;
    first.firstChild!.textContent = 'Bea';
    const t = recipeTarget(Array.from(div.childNodes), first.firstChild)!;
    expect(t.query).toBe('Bea');
    t.apply(fragment(linkHtml(beans, URL)));
    expect(div.innerHTML).toBe(`${linkHtml(beans, URL)} + ${linkHtml(rice, URL)}`);
  });

  it('splits text spilled into a link after its name into a new segment', () => {
    const div = line(`${linkHtml(salmon, URL)}`);
    const a = div.querySelector('a')!;
    a.firstChild!.textContent = 'Salmon / ric';
    const names: Record<string, string> = { s1: 'Salmon' };
    const t = recipeTarget(Array.from(div.childNodes), a.firstChild, id => names[id])!;
    expect(t.query).toBe('ric');
    t.apply(fragment(linkHtml(rice, URL)));
    expect(div.innerHTML).toBe(`${linkHtml(salmon, URL)} / ${linkHtml(rice, URL)}`);
  });

  it.each([
    ['renamed in Mealie', 'Grilled Salmon'],
    ['missing from Mealie', undefined],
  ])('splits at the first separator when the recipe is %s', (_case, name) => {
    const div = line(`${linkHtml(salmon, URL)}`);
    const a = div.querySelector('a')!;
    a.firstChild!.textContent = 'Salmon and ric';
    const t = recipeTarget(Array.from(div.childNodes), a.firstChild, () => name)!;
    expect(t.query).toBe('ric');
    t.apply(fragment(linkHtml(rice, URL)));
    expect(div.innerHTML).toBe(`${linkHtml(salmon, URL)} and ${linkHtml(rice, URL)}`);
  });

  const spaghetti = { id: 'g7', slug: 'spaghetti', name: 'Spaghetti and meatballs' };
  const target = (name: string, text: string, linked = spaghetti) => {
    const div = line(linkHtml(linked, URL));
    const a = div.querySelector('a')!;
    a.firstChild!.textContent = text;
    return { div, t: recipeTarget(Array.from(div.childNodes), a.firstChild, () => name)! };
  };

  it('a renamed recipe splits at the separator where the text departs from the name', () => {
    const { div, t } = target('Baked Salmon', 'Salmon + ri', salmon);
    expect(t.query).toBe('ri');
    t.apply(fragment(linkHtml(rice, URL)));
    expect(div.innerHTML).toBe(`${linkHtml(salmon, URL)} + ${linkHtml(rice, URL)}`);
  });

  it('a separator inside the synced name does not split a retyped link', () => {
    const { div, t } = target('Spaghetti and meatballs', 'Spaghetti and meatball');
    expect(t.query).toBe('Spaghetti and meatball');
    t.apply(fragment(linkHtml(rice, URL)));
    expect(div.innerHTML).toBe(linkHtml(rice, URL));
  });

  it('a renamed recipe sharing a prefix with a separator in it splits only past the divergence', () => {
    const { div, t } = target('Spaghetti and meatballs classic', 'Spaghetti and meatballs + ga');
    expect(t.query).toBe('ga');
    t.apply(fragment(linkHtml(rice, URL)));
    expect(div.innerHTML).toBe(`<a href="https://m.example/g/home/r/spaghetti" class="mealie-recipe mr-g7" target="_blank" rel="noopener">Spaghetti and meatballs</a> + ${linkHtml(rice, URL)}`);
  });

  it('without a matching name or a separator, the link is retyped whole', () => {
    const div = line(`${linkHtml(salmon, URL)}`);
    const a = div.querySelector('a')!;
    a.firstChild!.textContent = 'Salmon andouille';
    const t = recipeTarget(Array.from(div.childNodes), a.firstChild)!;
    expect(t.query).toBe('Salmon andouille');
    t.apply(fragment(linkHtml(rice, URL)));
    expect(div.innerHTML).toBe(linkHtml(rice, URL));
  });

  it('a separator at the very start of the link text does not split', () => {
    const div = line(`${linkHtml(salmon, URL)}`);
    const a = div.querySelector('a')!;
    a.firstChild!.textContent = '+ ric';
    expect(recipeTarget(Array.from(div.childNodes), a.firstChild)!.query).toBe('+ ric');
  });

  it('returns null for an empty line', () => {
    expect(recipeTarget([], null)).toBeNull();
  });
});
