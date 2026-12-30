import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'

vi.mock('../../api/client', () => ({
  getMealieStatus: vi.fn(),
  listMealieRecipes: vi.fn(),
  syncMealieRecipes: vi.fn(),
}))
vi.mock('../../hooks/useOnlineStatus', () => ({
  useOnlineStatus: vi.fn(() => true),
}))

import { DayCard } from '../DayCard'
import type { DayData } from '../../types'
import { linkHtml } from '../../utils/mealieLink'
import { installFakeSelection } from '../../test/fakeSelection'

const caret = installFakeSelection()
import { useMealie, canSuggestRecipes, MEALIE_AVAILABLE_KEY, MEALIE_RECIPES_KEY, MEALIE_URL_KEY } from '../../hooks/useMealie'
import { getMealieStatus, listMealieRecipes, syncMealieRecipes } from '../../api/client'

const recipes = [
  { id: 'a1', slug: 'chicken-tikka-masala', name: 'Chicken Tikka Masala' },
  { id: 'd4', slug: 'tacos', name: 'Tacos' },
]
const URL = 'https://mealie.example'

function day(notes: string): DayData {
  return {
    date: '2024-02-15',
    meal_note: { id: 'n1', date: '2024-02-15', notes, items: [] },
    events: [],
  }
}

function typeAtEnd(editor: HTMLElement, node: Text, data: string) {
  node.data = data
  caret.caretAt(node, data.length)
  fireEvent.input(editor)
}

function openEditor(text: string) {
  fireEvent.click(screen.getByText(text))
  return document.querySelector('[contenteditable]') as HTMLElement
}

describe.each([false, true])('DayCard Mealie linking (compact=%s)', (compactView) => {
  beforeEach(() => { vi.clearAllMocks() })

  it('Unlink keeps the text and saves through onNotesChange', () => {
    const onNotesChange = vi.fn()
    render(
      <DayCard
        day={day(`Pizza<div>${linkHtml(recipes[1], URL)} night</div>`)}
        isToday={false}
        onNotesChange={onNotesChange}
        onToggleItemized={vi.fn()}
        compactView={compactView}
        mealie={{ suggest: false, recipes: [], publicUrl: '' }}
      />
    )
    fireEvent.click(screen.getByRole('button', { name: 'Recipe link' }))
    fireEvent.click(screen.getByRole('menuitem', { name: /^Unlink / }))
    expect(onNotesChange).toHaveBeenCalledWith('Pizza<div>Tacos night</div>')
    expect(screen.queryByRole('button', { name: 'Recipe link' })).toBeNull()
    expect(document.querySelector('[contenteditable]')).toBeNull()
  })

  it('Unlink keeps escaped text escaped and leaves other lines as stored', () => {
    const onNotesChange = vi.fn()
    const odd = { id: 'e5', slug: 'a-b', name: 'A <b>' }
    render(
      <DayCard
        day={day(`x &lt;i&gt; y<div>${linkHtml(odd, URL)}</div>`)}
        isToday={false}
        onNotesChange={onNotesChange}
        onToggleItemized={vi.fn()}
        compactView={compactView}
        mealie={{ suggest: false, recipes: [], publicUrl: '' }}
      />
    )
    fireEvent.click(screen.getByRole('button', { name: 'Recipe link' }))
    fireEvent.click(screen.getByRole('menuitem', { name: /^Unlink / }))
    expect(onNotesChange).toHaveBeenCalledWith('x &lt;i&gt; y<div>A &lt;b&gt;</div>')
  })

  it('a line linked to a recipe missing from the synced list shows as not in Mealie', () => {
    const onNotesChange = vi.fn()
    const gone = { id: 'z9', slug: 'gone', name: 'Gone' }
    render(
      <DayCard
        day={day(`${linkHtml(recipes[1], URL)}<div>${linkHtml(gone, URL)}</div>`)}
        isToday={false}
        onNotesChange={onNotesChange}
        onToggleItemized={vi.fn()}
        compactView={compactView}
        mealie={{ suggest: true, recipes, publicUrl: URL }}
      />
    )
    expect(screen.getAllByRole('button', { name: 'Recipe link' })).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: 'Recipe not in Mealie' }))
    fireEvent.click(screen.getByRole('menuitem', { name: /^Unlink / }))
    expect(onNotesChange).toHaveBeenCalledWith(`${linkHtml(recipes[1], URL)}<div>Gone</div>`)
  })

  it('an empty recipe list leaves links as they are', () => {
    render(
      <DayCard
        day={day(linkHtml(recipes[1], URL))}
        isToday={false}
        onNotesChange={vi.fn()}
        onToggleItemized={vi.fn()}
        compactView={compactView}
        mealie={{ suggest: false, recipes: [], publicUrl: URL }}
      />
    )
    expect(screen.getByRole('button', { name: 'Recipe link' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Recipe not in Mealie' })).toBeNull()
  })

  it('hides links and the recipe button when the feature is off, and keeps the link on save', () => {
    const onNotesChange = vi.fn()
    const { container } = render(
      <DayCard
        day={day(`${linkHtml(recipes[1], URL)} night`)}
        isToday={false}
        onNotesChange={onNotesChange}
        onToggleItemized={vi.fn()}
        compactView={compactView}
        mealie={{ suggest: false, showLinks: false, recipes, publicUrl: URL }}
      />
    )
    expect(screen.queryByRole('button', { name: 'Recipe link' })).toBeNull()
    expect(container.querySelector('.mealie-recipe')).toBeNull()
    const editor = openEditor('Tacos night')
    expect(editor.querySelector('a.mealie-recipe')).not.toBeNull()
  })

  it('never renders suggestions when the setting is off', () => {
    render(
      <DayCard
        day={day('Pizza')}
        isToday={false}
        onNotesChange={vi.fn()}
        onToggleItemized={vi.fn()}
        compactView={compactView}
        mealie={{ suggest: false, recipes, publicUrl: URL }}
      />
    )
    const editor = openEditor('Pizza')
    typeAtEnd(editor, editor.firstChild as Text, 'chick')
    expect(screen.queryByRole('listbox')).toBeNull()
  })

  it('links a picked suggestion with the public URL', async () => {
    const onNotesChange = vi.fn()
    render(
      <DayCard
        day={day('Pizza')}
        isToday={false}
        onNotesChange={onNotesChange}
        onToggleItemized={vi.fn()}
        compactView={compactView}
        mealie={{ suggest: true, recipes, publicUrl: URL }}
      />
    )
    const editor = openEditor('Pizza')
    typeAtEnd(editor, editor.firstChild as Text, 'chick')
    fireEvent.mouseDown(screen.getByRole('option', { name: 'Chicken Tikka Masala' }))
    fireEvent.blur(editor)
    expect(onNotesChange).toHaveBeenCalledWith(linkHtml(recipes[0], URL))
  })
})

describe.each([false, true])('DayCard with several recipes on a line (compact=%s)', (compactView) => {
  const salmon = { id: 's1', slug: 'salmon', name: 'Salmon' }
  const all = [...recipes, salmon]
  beforeEach(() => { vi.clearAllMocks() })

  it('links a second recipe typed after the first and keeps the first', () => {
    const onNotesChange = vi.fn()
    render(
      <DayCard
        day={day(`${linkHtml(salmon, URL)} + t`)}
        isToday={false}
        onNotesChange={onNotesChange}
        onToggleItemized={vi.fn()}
        compactView={compactView}
        mealie={{ suggest: true, recipes: all, publicUrl: URL }}
      />
    )
    const editor = openEditor('Salmon')
    typeAtEnd(editor, editor.lastChild as Text, ' + tac')
    fireEvent.mouseDown(screen.getByRole('option', { name: 'Tacos' }))
    fireEvent.blur(editor)
    expect(onNotesChange).toHaveBeenLastCalledWith(`${linkHtml(salmon, URL)} + ${linkHtml(recipes[1], URL)}`)
  })

  it('text typed into the end of the first link is linked as a second recipe', () => {
    const onNotesChange = vi.fn()
    render(
      <DayCard
        day={day(linkHtml(salmon, URL))}
        isToday={false}
        onNotesChange={onNotesChange}
        onToggleItemized={vi.fn()}
        compactView={compactView}
        mealie={{ suggest: true, recipes: all, publicUrl: URL }}
      />
    )
    const editor = openEditor('Salmon')
    typeAtEnd(editor, editor.querySelector('a')!.firstChild as Text, 'Salmon + tac')
    fireEvent.mouseDown(screen.getByRole('option', { name: 'Tacos' }))
    fireEvent.blur(editor)
    expect(onNotesChange).toHaveBeenLastCalledWith(`${linkHtml(salmon, URL)} + ${linkHtml(recipes[1], URL)}`)
  })

  it('Unlink of one of two recipes keeps the other link and the text', () => {
    const onNotesChange = vi.fn()
    render(
      <DayCard
        day={day(`Pizza<div>${linkHtml(salmon, URL)} &amp; ${linkHtml(recipes[1], URL)}</div>`)}
        isToday={false}
        onNotesChange={onNotesChange}
        onToggleItemized={vi.fn()}
        compactView={compactView}
        mealie={{ suggest: false, recipes: all, publicUrl: URL }}
      />
    )
    fireEvent.click(screen.getByRole('button', { name: 'Recipe links' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Unlink Salmon' }))
    expect(onNotesChange).toHaveBeenCalledWith(`Pizza<div>Salmon &amp; ${linkHtml(recipes[1], URL)}</div>`)
    expect(screen.getByRole('button', { name: 'Recipe link' })).toBeInTheDocument()
  })

  it('a missing recipe on a two-recipe line is flagged in the menu only for that recipe', () => {
    render(
      <DayCard
        day={day(`${linkHtml(salmon, URL)} + ${linkHtml(recipes[1], URL)}`)}
        isToday={false}
        onNotesChange={vi.fn()}
        onToggleItemized={vi.fn()}
        compactView={compactView}
        mealie={{ suggest: false, recipes, publicUrl: URL }}
      />
    )
    fireEvent.click(screen.getByRole('button', { name: 'Recipe links' }))
    expect(screen.getByRole('group', { name: 'Salmon' })).toHaveTextContent('Not in Mealie')
    expect(screen.getByRole('group', { name: 'Tacos' })).not.toHaveTextContent('Not in Mealie')
  })
})

describe('DayCard suggestions from the cached recipe list', () => {
  function Harness() {
    const m = useMealie(true, true)
    return (
      <DayCard
        day={day('Pizza')}
        isToday={false}
        onNotesChange={vi.fn()}
        onToggleItemized={vi.fn()}
        mealie={{ suggest: canSuggestRecipes(true, m.available), recipes: m.recipes, publicUrl: m.publicUrl }}
      />
    )
  }

  it('renders suggestions with the network failing, without fetching while typing', async () => {
    const store: Record<string, string> = {
      [MEALIE_AVAILABLE_KEY]: 'true',
      [MEALIE_URL_KEY]: URL,
      [MEALIE_RECIPES_KEY]: JSON.stringify(recipes),
    }
    vi.mocked(localStorage.getItem).mockImplementation((k: string) => store[k] ?? null)
    vi.mocked(getMealieStatus).mockRejectedValue(new Error('offline'))
    vi.mocked(syncMealieRecipes).mockRejectedValue(new Error('offline'))
    vi.mocked(listMealieRecipes).mockRejectedValue(new Error('offline'))

    render(<Harness />)
    await waitFor(() => expect(syncMealieRecipes).toHaveBeenCalled())
    const calls = [getMealieStatus, syncMealieRecipes, listMealieRecipes].map(f => vi.mocked(f).mock.calls.length)

    const editor = openEditor('Pizza')
    typeAtEnd(editor, editor.firstChild as Text, 'tac')
    expect(screen.getByRole('option', { name: 'Tacos' })).toBeInTheDocument()
    expect([getMealieStatus, syncMealieRecipes, listMealieRecipes].map(f => vi.mocked(f).mock.calls.length)).toEqual(calls)
  })
})
