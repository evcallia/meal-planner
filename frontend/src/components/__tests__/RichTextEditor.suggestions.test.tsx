import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { RichTextEditor } from '../RichTextEditor'
import { matchRecipes } from '../RecipeSuggestions'
import { linkHtml } from '../../utils/mealieLink'
import { installFakeSelection } from '../../test/fakeSelection'

const caret = installFakeSelection()

const recipes = [
  { id: 'a1', slug: 'chicken-tikka-masala', name: 'Chicken Tikka Masala' },
  { id: 'b2', slug: 'chickpea-curry', name: 'Chickpea Curry' },
  { id: 'd4', slug: 'tacos', name: 'Tacos' },
]
const URL = 'https://mealie.example'
const suggest = (text: string) => matchRecipes(text, recipes)
const linkRecipe = (r: typeof recipes[number]) => linkHtml(r, URL)

function getEditor() {
  return document.querySelector('[contenteditable]') as HTMLElement
}

// Puts the caret at the end of `node` (a text node) and fires input, as typing would.
function typeInto(editor: HTMLElement, node: Text, data: string) {
  node.data = data
  caret.caretAt(node, data.length)
  fireEvent.input(editor)
}

function setup(value: string, extra: Partial<React.ComponentProps<typeof RichTextEditor>> = {}) {
  const onChange = vi.fn()
  render(
    <RichTextEditor value={value} onChange={onChange} onBlur={vi.fn()} suggest={suggest} linkRecipe={linkRecipe} {...extra} />
  )
  const editor = getEditor()
  editor.focus()
  return { editor, onChange }
}

describe('RichTextEditor recipe suggestions', () => {
  beforeEach(() => { vi.clearAllMocks() })

  it('renders the list outside the editor container', () => {
    const { editor } = setup('x')
    typeInto(editor, editor.firstChild as Text, 'chick')
    expect(editor.parentElement!.contains(screen.getByRole('listbox'))).toBe(false)
  })

  it('suggests from the caret line only', () => {
    const { editor } = setup('Pizza<div>x</div>')
    typeInto(editor, editor.querySelector('div')!.firstChild as Text, 'chick tik')
    expect(screen.getAllByRole('option').map(o => o.textContent)).toEqual(['Chicken Tikka Masala'])
  })

  it('picking writes the link into the current line only', () => {
    const { editor, onChange } = setup('Pizza<div>x</div><div>Salad</div>')
    typeInto(editor, editor.querySelectorAll('div')[0].firstChild as Text, 'chick')
    fireEvent.mouseDown(screen.getByRole('option', { name: 'Chicken Tikka Masala' }))
    const html = onChange.mock.calls.at(-1)![0] as string
    expect(html).toBe(`Pizza<div>${linkHtml(recipes[0], URL)}</div><div>Salad</div>`)
    expect(screen.queryByRole('listbox')).toBeNull()
    // Caret lands after the link, not inside it.
    expect(caret.range!.startContainer).toBe(editor.querySelector('div'))
    expect(caret.range!.startOffset).toBe(1)
  })

  it('picking on a top-level line stops at the next <br> or block', () => {
    const { editor, onChange } = setup('ta<br>Soup<div>Salad</div>')
    typeInto(editor, editor.firstChild as Text, 'taco')
    fireEvent.mouseDown(screen.getByRole('option', { name: 'Tacos' }))
    expect(onChange.mock.calls.at(-1)![0]).toBe(`${linkHtml(recipes[2], URL)}<br>Soup<div>Salad</div>`)
  })

  it('picking on an already-linked line replaces its link', () => {
    const { editor, onChange } = setup(`Pizza<div>${linkHtml(recipes[2], URL)}</div>`)
    typeInto(editor, editor.querySelector('a')!.firstChild as Text, 'Chickp')
    fireEvent.mouseDown(screen.getByRole('option', { name: 'Chickpea Curry' }))
    const html = onChange.mock.calls.at(-1)![0] as string
    expect(html).toBe(`Pizza<div>${linkHtml(recipes[1], URL)}</div>`)
    expect(html).not.toContain('mr-d4')
  })

  it('does not suggest the recipe the line already links to', () => {
    const { editor } = setup(`${linkHtml(recipes[0], URL)}`)
    typeInto(editor, editor.querySelector('a')!.firstChild as Text, 'Chicken Tikka Masala')
    expect(screen.queryByRole('listbox')).toBeNull()
  })

  it('typing inside a linked line keeps the anchor', () => {
    const { editor, onChange } = setup(`Pizza<div>${linkHtml(recipes[2], URL)}</div>`)
    typeInto(editor, editor.querySelector('a')!.firstChild as Text, 'Tacos al pastor')
    const html = onChange.mock.calls.at(-1)![0] as string
    expect(html).toContain('class="mealie-recipe mr-d4"')
    expect(html).toContain('>Tacos al pastor</a>')
  })

  describe('after a link on the line', () => {
    const salmon = { id: 's1', slug: 'salmon', name: 'Salmon' }
    const rice = { id: 'r2', slug: 'rice-pilaf', name: 'Rice Pilaf' }
    const pastor = { id: 'p5', slug: 'tacos-al-pastor', name: 'Tacos al Pastor' }
    const all = [...recipes, salmon, rice, pastor]
    const multi = {
      suggest: (t: string) => matchRecipes(t, all),
      linkRecipe: (r: typeof all[number]) => linkHtml(r, URL),
      recipeName: (id: string) => all.find(r => r.id === id)?.name,
    }

    it('suggests from the text after the last link and links only that segment', () => {
      const { editor, onChange } = setup(`Pizza<div>${linkHtml(salmon, URL)} + r</div>`, multi)
      const div = editor.querySelector('div')!
      typeInto(editor, div.lastChild as Text, ' + ric')
      expect(screen.getAllByRole('option').map(o => o.textContent)).toEqual(['Rice Pilaf'])
      fireEvent.mouseDown(screen.getByRole('option', { name: 'Rice Pilaf' }))
      expect(onChange.mock.calls.at(-1)![0]).toBe(`Pizza<div>${linkHtml(salmon, URL)} + ${linkHtml(rice, URL)}</div>`)
      expect(caret.range!.startContainer).toBe(div)
      expect(caret.range!.startOffset).toBe(div.childNodes.length)
    })

    it.each([' and tac', ', tac', ' with tac', ' & tac', ' / tac'])('ignores the separator in %j', (typed) => {
      const { editor, onChange } = setup(`${linkHtml(salmon, URL)} x`, multi)
      typeInto(editor, editor.lastChild as Text, typed)
      fireEvent.mouseDown(screen.getByRole('option', { name: 'Tacos' }))
      const sep = typed.slice(0, -3).replace('&', '&amp;')
      expect(onChange.mock.calls.at(-1)![0]).toBe(`${linkHtml(salmon, URL)}${sep}${linkHtml(recipes[2], URL)}`)
    })

    it('does not suggest recipes already linked on the line', () => {
      const { editor } = setup(`${linkHtml(salmon, URL)} x`, multi)
      typeInto(editor, editor.lastChild as Text, ' + salm')
      expect(screen.queryByRole('listbox')).toBeNull()
    })

    it('shows nothing while only a separator follows the link', () => {
      const { editor } = setup(`${linkHtml(salmon, URL)} x`, multi)
      typeInto(editor, editor.lastChild as Text, ' and ')
      expect(screen.queryByRole('listbox')).toBeNull()
    })

    it('retyping inside the first of two links relinks only that one', () => {
      const { editor, onChange } = setup(`${linkHtml(salmon, URL)} + ${linkHtml(rice, URL)}`, multi)
      typeInto(editor, editor.querySelector('a')!.firstChild as Text, 'Tac')
      fireEvent.mouseDown(screen.getByRole('option', { name: 'Tacos' }))
      expect(onChange.mock.calls.at(-1)![0]).toBe(`${linkHtml(recipes[2], URL)} + ${linkHtml(rice, URL)}`)
    })

    it.each(['beforeinput', 'compositionstart'])('%s at the end of a link moves the caret after it', (type) => {
      const { editor, onChange } = setup(`Pizza<div>${linkHtml(salmon, URL)}</div>`, multi)
      const div = editor.querySelector('div')!
      const inLink = editor.querySelector('a')!.firstChild as Text
      caret.caretAt(inLink, inLink.data.length)
      fireEvent(editor, new Event(type))
      const after = caret.range!.startContainer
      expect(after.nodeType).toBe(Node.TEXT_NODE)
      expect(after.previousSibling).toBe(editor.querySelector('a'))
      expect(caret.range!.startOffset).toBe(0)

      typeInto(editor, after as Text, ' + ric')
      fireEvent.mouseDown(screen.getByRole('option', { name: 'Rice Pilaf' }))
      expect(onChange.mock.calls.at(-1)![0]).toBe(`Pizza<div>${linkHtml(salmon, URL)} + ${linkHtml(rice, URL)}</div>`)
      expect(div.querySelectorAll('a.mealie-recipe')).toHaveLength(2)
    })

    it('beforeinput mid-link leaves the caret where it is', () => {
      const { editor } = setup(linkHtml(salmon, URL), multi)
      const inLink = editor.querySelector('a')!.firstChild as Text
      caret.caretAt(inLink, 3)
      fireEvent(editor, new Event('beforeinput'))
      expect(caret.range!.startContainer).toBe(inLink)
      expect(caret.range!.startOffset).toBe(3)
    })

    it('beforeinput at the end of a link reuses the text node after it', () => {
      const { editor } = setup(`${linkHtml(salmon, URL)} tonight`, multi)
      const inLink = editor.querySelector('a')!.firstChild as Text
      caret.caretAt(inLink, inLink.data.length)
      fireEvent(editor, new Event('beforeinput'))
      expect(caret.range!.startContainer).toBe(editor.lastChild)
      expect(editor.childNodes).toHaveLength(2)
    })

    it.each([' + ric', ' and ric', ', ric'])('text %j that landed inside the link is split out and linked, keeping the first link', (typed) => {
      const { editor, onChange } = setup(`Pizza<div>${linkHtml(salmon, URL)}</div>`, multi)
      typeInto(editor, editor.querySelector('a')!.firstChild as Text, `Salmon${typed}`)
      expect(screen.getAllByRole('option').map(o => o.textContent)).toEqual(['Rice Pilaf'])
      fireEvent.mouseDown(screen.getByRole('option', { name: 'Rice Pilaf' }))
      const sep = typed.slice(0, -3)
      expect(onChange.mock.calls.at(-1)![0]).toBe(`Pizza<div>${linkHtml(salmon, URL)}${sep}${linkHtml(rice, URL)}</div>`)
    })

    it.each([
      ['renamed in Mealie', { recipeName: () => 'Wild Salmon' }],
      ['missing from Mealie', { recipeName: () => undefined }],
    ])('spilled text in a link whose recipe is %s still keeps both links', (_case, over) => {
      const { editor, onChange } = setup(`Pizza<div>${linkHtml(salmon, URL)}</div>`, { ...multi, ...over })
      typeInto(editor, editor.querySelector('a')!.firstChild as Text, 'Salmon + ric')
      fireEvent.mouseDown(screen.getByRole('option', { name: 'Rice Pilaf' }))
      expect(onChange.mock.calls.at(-1)![0]).toBe(`Pizza<div>${linkHtml(salmon, URL)} + ${linkHtml(rice, URL)}</div>`)
    })

    it('deleting the last letter of a link whose name has "and" in it retypes the whole link', () => {
      const spaghetti = { id: 'g7', slug: 'spaghetti', name: 'Spaghetti and meatballs' }
      const meatball = { id: 'm8', slug: 'meatball-sub', name: 'Spaghetti and Meatball Bake' }
      const list = [spaghetti, meatball]
      const { editor, onChange } = setup(linkHtml(spaghetti, URL), {
        suggest: (t: string) => matchRecipes(t, list),
        linkRecipe: (r: typeof list[number]) => linkHtml(r, URL),
        recipeName: (id: string) => list.find(r => r.id === id)?.name,
      })
      typeInto(editor, editor.querySelector('a')!.firstChild as Text, 'Spaghetti and meatball')
      fireEvent.mouseDown(screen.getByRole('option', { name: 'Spaghetti and Meatball Bake' }))
      expect(onChange.mock.calls.at(-1)![0]).toBe(linkHtml(meatball, URL))
    })

    describe('keeping the caret out of a link end', () => {
      const input = (editor: HTMLElement, inputType: string) => {
        const e = new Event('beforeinput', { bubbles: true, cancelable: true })
        Object.defineProperty(e, 'inputType', { value: inputType })
        fireEvent(editor, e)
      }
      const atLinkEnd = (editor: HTMLElement) => {
        const t = editor.querySelector('a')!.firstChild as Text
        caret.caretAt(t, t.data.length)
        return t
      }

      it.each(['deleteContentBackward', 'deleteWordBackward', 'historyUndo', 'historyRedo'])('%s leaves the caret in the link', (type) => {
        const { editor } = setup(linkHtml(salmon, URL), multi)
        const t = atLinkEnd(editor)
        input(editor, type)
        expect(caret.range!.startContainer).toBe(t)
        expect(editor.childNodes).toHaveLength(1)
      })

      it('typing right after a backspace in the link stays in the link', () => {
        const { editor, onChange } = setup(linkHtml(salmon, URL), multi)
        let t = atLinkEnd(editor)
        input(editor, 'deleteContentBackward')
        t.data = 'Salmo'
        caret.caretAt(t, 5)
        fireEvent.input(editor)
        t = atLinkEnd(editor)
        input(editor, 'insertText')
        expect(caret.range!.startContainer).toBe(t)
        t.data = 'Salmon'
        fireEvent.input(editor)
        expect(onChange.mock.calls.at(-1)![0]).toBe(linkHtml(salmon, URL))
      })

      it('an IME composition right after a backspace stays in the link until it ends', () => {
        const { editor } = setup(linkHtml(salmon, URL), multi)
        const t = atLinkEnd(editor)
        input(editor, 'deleteContentBackward')
        fireEvent.compositionStart(editor)
        expect(caret.range!.startContainer).toBe(t)
        input(editor, 'insertCompositionText')
        expect(caret.range!.startContainer).toBe(t)
        fireEvent.compositionEnd(editor)
        atLinkEnd(editor)
        input(editor, 'insertText')
        expect(caret.range!.startContainer.previousSibling).toBe(editor.querySelector('a'))
      })

      it('a composition without a backspace first still escapes the link end', () => {
        const { editor } = setup(linkHtml(salmon, URL), multi)
        atLinkEnd(editor)
        fireEvent.compositionStart(editor)
        expect(caret.range!.startContainer.previousSibling).toBe(editor.querySelector('a'))
      })

      it('the next insert after that one escapes the link again', () => {
        const { editor } = setup(linkHtml(salmon, URL), multi)
        atLinkEnd(editor)
        input(editor, 'deleteContentBackward')
        input(editor, 'insertText')
        const t = atLinkEnd(editor)
        input(editor, 'insertText')
        expect(caret.range!.startContainer).not.toBe(t)
        expect(caret.range!.startContainer.previousSibling).toBe(editor.querySelector('a'))
      })

      it('a backspace in a different link does not keep the caret in this one', () => {
        const { editor } = setup(`${linkHtml(salmon, URL)} + ${linkHtml(rice, URL)}`, multi)
        const [first, second] = Array.from(editor.querySelectorAll('a'))
        caret.caretAt(first.firstChild!, 6)
        input(editor, 'deleteContentBackward')
        caret.caretAt(second.firstChild!, (second.firstChild as Text).data.length)
        input(editor, 'insertText')
        expect(caret.range!.startContainer.previousSibling).toBe(second)
      })
    })

    it('retyping a link with only spaces after its name still relinks it', () => {
      const { editor, onChange } = setup(linkHtml(recipes[2], URL), multi)
      typeInto(editor, editor.querySelector('a')!.firstChild as Text, 'Tacos al past')
      fireEvent.mouseDown(screen.getByRole('option', { name: 'Tacos al Pastor' }))
      expect(onChange.mock.calls.at(-1)![0]).toBe(linkHtml(pastor, URL))
    })

    it('typing inside one of two links keeps both anchors', () => {
      const { editor, onChange } = setup(`${linkHtml(salmon, URL)} + ${linkHtml(rice, URL)}`, multi)
      typeInto(editor, editor.querySelectorAll('a')[1].firstChild as Text, 'Rice Pilaf deluxe')
      const html = onChange.mock.calls.at(-1)![0] as string
      expect(html).toContain('class="mealie-recipe mr-s1"')
      expect(html).toContain('class="mealie-recipe mr-r2"')
      expect(html).toContain('>Rice Pilaf deluxe</a>')
    })
  })

  it('arrow keys highlight and Enter picks', () => {
    const { editor, onChange } = setup('x')
    typeInto(editor, editor.firstChild as Text, 'chick')
    expect(fireEvent.keyDown(editor, { key: 'ArrowDown' })).toBe(false)
    expect(fireEvent.keyDown(editor, { key: 'ArrowDown' })).toBe(false)
    expect(screen.getByRole('option', { name: 'Chickpea Curry' })).toHaveAttribute('aria-selected', 'true')
    fireEvent.keyDown(editor, { key: 'ArrowUp' })
    expect(fireEvent.keyDown(editor, { key: 'Enter' })).toBe(false)
    expect(onChange.mock.calls.at(-1)![0]).toBe(linkHtml(recipes[0], URL))
  })

  it('ArrowUp with nothing highlighted moves the caret and closes the list', () => {
    const { editor } = setup('x')
    typeInto(editor, editor.firstChild as Text, 'chick')
    expect(fireEvent.keyDown(editor, { key: 'ArrowUp' })).toBe(true)
    expect(screen.queryByRole('listbox')).toBeNull()
  })

  it('ArrowUp from the first highlighted suggestion returns to none', () => {
    const { editor } = setup('x')
    typeInto(editor, editor.firstChild as Text, 'chick')
    fireEvent.keyDown(editor, { key: 'ArrowDown' })
    expect(fireEvent.keyDown(editor, { key: 'ArrowUp' })).toBe(false)
    expect(screen.getAllByRole('option').every(o => o.getAttribute('aria-selected') === 'false')).toBe(true)
  })

  it('ignores Enter that confirms an IME composition (keyCode 229)', () => {
    const { editor, onChange } = setup('x')
    typeInto(editor, editor.firstChild as Text, 'chick')
    fireEvent.keyDown(editor, { key: 'ArrowDown' })
    onChange.mockClear()
    expect(fireEvent.keyDown(editor, { key: 'Enter', keyCode: 229 })).toBe(true)
    expect(onChange).not.toHaveBeenCalled()
  })

  it('ignores keys while the composition ref is set', () => {
    const { editor, onChange } = setup('x')
    typeInto(editor, editor.firstChild as Text, 'chick')
    fireEvent.keyDown(editor, { key: 'ArrowDown' })
    fireEvent.compositionStart(editor)
    onChange.mockClear()
    expect(fireEvent.keyDown(editor, { key: 'Enter' })).toBe(true)
    expect(onChange).not.toHaveBeenCalled()
  })

  it('Enter without a highlighted suggestion keeps the normal newline', () => {
    const { editor, onChange } = setup('x')
    typeInto(editor, editor.firstChild as Text, 'chick')
    onChange.mockClear()
    expect(fireEvent.keyDown(editor, { key: 'Enter' })).toBe(true)
    expect(onChange).not.toHaveBeenCalled()
  })

  it('Escape closes the suggestions', () => {
    const { editor } = setup('x')
    typeInto(editor, editor.firstChild as Text, 'chick')
    fireEvent.keyDown(editor, { key: 'Escape' })
    expect(screen.queryByRole('listbox')).toBeNull()
  })

  it('shows nothing during IME composition', () => {
    const { editor } = setup('x')
    fireEvent.compositionStart(editor)
    typeInto(editor, editor.firstChild as Text, 'chick')
    expect(screen.queryByRole('listbox')).toBeNull()
    fireEvent.compositionEnd(editor)
    expect(screen.getAllByRole('option')).toHaveLength(2)
  })

  it('shows nothing without a suggest prop', () => {
    const { editor } = setup('x', { suggest: undefined })
    typeInto(editor, editor.firstChild as Text, 'chick')
    expect(screen.queryByRole('listbox')).toBeNull()
  })
})
