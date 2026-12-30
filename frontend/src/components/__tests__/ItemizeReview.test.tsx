import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'

const mockIngredients = vi.fn()
const mockItemize = vi.fn()
let online = true

vi.mock('../../api/client', async (orig) => ({
  ApiError: (await orig<typeof import('../../api/client')>()).ApiError,
  getMealieIngredients: (...a: unknown[]) => mockIngredients(...a),
  itemizeGroceries: (...a: unknown[]) => mockItemize(...a),
}))
vi.mock('../../hooks/useOnlineStatus', () => ({
  useOnlineStatus: () => online,
}))
const mockScroll = vi.fn()
vi.mock('../../hooks/useScrollIntoViewOnEdit', () => ({
  useScrollIntoViewOnEdit: (ref: { current: HTMLElement | null }, active: boolean) => mockScroll(ref.current, active),
}))

import { ItemizeReview, type ItemizeSelection } from '../ItemizeReview'
import { ApiError } from '../../api/client'

const tacosMon: ItemizeSelection = { key: 'k1', recipeId: 'd4', name: 'Tacos', meal: { date: '2026-12-21', line_index: 0 } }
const tacosWed: ItemizeSelection = { key: 'k2', recipeId: 'd4', name: 'Tacos', meal: { date: '2026-12-23', line_index: 2 } }
const curry: ItemizeSelection = { key: 'k3', recipeId: 'a1', name: 'Curry' }
// A sent line, attributed to the recipe it was reviewed under.
const tacos = (name: string) => ({ name, recipe_id: 'd4', recipe_name: 'Tacos' })

const LINES: Record<string, string[]> = {
  d4: ['1 lb ground beef', 'Red pepper', 'Tortillas'],
  a1: ['Rice', 'use Dizzy Cook dressing'],
}

function renderReview(selections: ItemizeSelection[], onDone = vi.fn()) {
  render(<ItemizeReview selections={selections} onBack={vi.fn()} onDone={onDone} />)
  return { onDone }
}

function sentBody() {
  expect(mockItemize).toHaveBeenCalledTimes(1)
  return mockItemize.mock.calls[0][0] as { items: { name: string }[]; meals: { date: string; line_index: number }[] }
}

beforeEach(() => {
  vi.clearAllMocks()
  online = true
  mockIngredients.mockImplementation(async (id: string) => ({ lines: LINES[id] }))
  mockItemize.mockResolvedValue({ sections: [], marked: [] })
})

describe('ItemizeReview', () => {
  it('shows one section per selection, even for the same recipe twice', async () => {
    renderReview([tacosMon, tacosWed, curry])
    await waitFor(() => expect(screen.getAllByRole('button', { name: 'Edit Tortillas' })).toHaveLength(2))
    await screen.findByRole('button', { name: 'Edit Rice' })
    expect(screen.getAllByRole('region')).toHaveLength(3)
    expect(mockIngredients).toHaveBeenCalledTimes(3)
    expect(screen.getByRole('button', { name: 'Add 8 items' })).toBeEnabled()
  })

  it('a failed section shows Retry and Add sends only the loaded lines', async () => {
    mockIngredients.mockImplementation(async (id: string) => {
      if (id === 'a1') throw new Error('502')
      return { lines: LINES[id] }
    })
    const { onDone } = renderReview([tacosMon, curry])
    const retry = await screen.findByRole('button', { name: 'Retry' })
    await screen.findByRole('button', { name: 'Edit Tortillas' })

    fireEvent.click(screen.getByRole('button', { name: 'Add 3 items' }))
    await waitFor(() => expect(onDone).toHaveBeenCalled())
    const body = sentBody()
    expect(body.items).toEqual([tacos('1 lb ground beef'), tacos('Red pepper'), tacos('Tortillas')])
    expect(body.meals).toEqual([{ date: '2026-12-21', line_index: 0 }])
    expect(retry).toBeInTheDocument()
  })

  it('a recipe gone from Mealie says so, without Retry', async () => {
    mockIngredients.mockImplementation(async (id: string) => {
      if (id === 'a1') throw new ApiError(404, 'Recipe not found')
      return { lines: LINES[id] }
    })
    renderReview([tacosMon, curry])
    expect(await screen.findByText('No longer in Mealie')).toBeInTheDocument()
    await screen.findByRole('button', { name: 'Edit Tortillas' })
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Add 3 items' })).toBeEnabled()
  })

  it('Retry reloads a failed section', async () => {
    mockIngredients.mockRejectedValueOnce(new Error('502'))
    renderReview([curry])
    fireEvent.click(await screen.findByRole('button', { name: 'Retry' }))
    expect(await screen.findByRole('button', { name: 'Edit Rice' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument()
  })

  it('sends the edited text', async () => {
    renderReview([tacosMon])
    fireEvent.click(await screen.findByRole('button', { name: 'Edit Red pepper' }))
    fireEvent.change(screen.getByRole('textbox', { name: 'Ingredient' }), { target: { value: 'Green pepper' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add 3 items' }))
    await waitFor(() => expect(mockItemize).toHaveBeenCalled())
    expect(sentBody().items).toContainEqual(tacos('Green pepper'))
    expect(sentBody().items).not.toContainEqual(tacos('Red pepper'))
  })

  it("sends each line's Mealie label as its category, kept through an edit", async () => {
    mockIngredients.mockResolvedValue({ lines: ['1 onion', '2 eggs', 'Salt'], labels: ['Produce', '', ''] })
    renderReview([tacosMon])
    fireEvent.click(await screen.findByRole('button', { name: 'Edit 1 onion' }))
    fireEvent.change(screen.getByRole('textbox', { name: 'Ingredient' }), { target: { value: 'Red onion' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add 3 items' }))
    await waitFor(() => expect(mockItemize).toHaveBeenCalled())
    expect(sentBody().items).toEqual([{ ...tacos('Red onion'), category: 'Produce' }, tacos('2 eggs'), tacos('Salt')])
  })

  it('shows the measured text under a parsed line and sends only the name', async () => {
    mockIngredients.mockResolvedValue({ lines: ['Flour', 'Salt'], details: ['2 cups flour, sifted', ''] })
    renderReview([tacosMon])
    const flour = await screen.findByRole('button', { name: 'Edit Flour' })
    expect(within(flour.closest('li')!).getByText('2 cups flour, sifted')).toBeInTheDocument()
    expect(within(screen.getByRole('button', { name: 'Edit Salt' }).closest('li')!).queryByText(/./, { selector: 'p' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Add 2 items' }))
    await waitFor(() => expect(mockItemize).toHaveBeenCalled())
    expect(sentBody().items).toEqual([tacos('Flour'), tacos('Salt')])
  })

  it('shows recipe section headers above their lines, without sending them', async () => {
    mockIngredients.mockResolvedValue({
      lines: ['Flour', 'Sugar'], headers: ['CRUMB TOPPING', ''],
      subrecipes: [{ id: 'd1', name: 'Dressing', lines: ['Oil'], headers: ['Sauce'] }],
    })
    renderReview([tacosMon])
    const flour = await screen.findByRole('button', { name: 'Edit Flour' })
    expect(within(flour.closest('li')!).getByText('CRUMB TOPPING')).toBeInTheDocument()
    expect(within(screen.getByRole('group', { name: 'Dressing' })).getByText('Sauce')).toBeInTheDocument()
    expect(screen.getAllByText(/CRUMB TOPPING|Sauce/)).toHaveLength(2)
    fireEvent.click(screen.getByRole('button', { name: 'Add 3 items' }))
    await waitFor(() => expect(mockItemize).toHaveBeenCalled())
    expect(sentBody().items.map(i => i.name)).toEqual(['Flour', 'Sugar', 'Oil'])
  })

  it('Unselect all clears one recipe only, then Select all ticks it again', async () => {
    mockIngredients.mockResolvedValue({
      lines: ['Flour', 'Sugar'],
      subrecipes: [{ id: 'd1', name: 'Dressing', lines: ['Oil'] }],
    })
    renderReview([tacosMon])
    await screen.findByRole('button', { name: 'Edit Flour' })
    fireEvent.click(screen.getByRole('button', { name: 'Unselect all in Tacos' }))
    expect(screen.getByRole('button', { name: 'Add 1 item' })).toBeEnabled()
    fireEvent.click(within(screen.getByRole('button', { name: 'Edit Sugar' }).closest('li')!).getByRole('checkbox', { name: 'Include' }))
    fireEvent.click(screen.getByRole('button', { name: 'Add 2 items' }))
    await waitFor(() => expect(mockItemize).toHaveBeenCalled())
    expect(sentBody().items.map(i => i.name)).toEqual(['Sugar', 'Oil'])
    fireEvent.click(screen.getByRole('button', { name: 'Unselect all in Tacos' }))
    fireEvent.click(screen.getByRole('button', { name: 'Select all in Tacos' }))
    expect(screen.getByRole('button', { name: 'Add 3 items' })).toBeInTheDocument()
  })

  describe('counts', () => {
    const edit = (name: string) => fireEvent.click(screen.getByRole('button', { name: `Edit ${name}` }))
    const plus = () => fireEvent.click(screen.getByRole('button', { name: 'Increase quantity' }))
    const minus = () => fireEvent.click(screen.getByRole('button', { name: 'Decrease quantity' }))
    const done = () => fireEvent.keyDown(screen.getByRole('textbox', { name: 'Ingredient' }), { key: 'Enter' })

    it('shows a count above one before the name, and no number boxes', async () => {
      mockIngredients.mockResolvedValue({ lines: ['Apples', 'Flour'], quantities: [2, 0] })
      renderReview([tacosMon])
      expect(await screen.findByRole('button', { name: 'Edit Apples' })).toHaveTextContent('(2) Apples')
      expect(screen.getByRole('button', { name: 'Edit Flour' })).toHaveTextContent(/^Flour$/)
      expect(screen.queryByRole('textbox', { name: 'Quantity' })).toBeNull()
    })

    it('tapping a line edits its name and count; + and − set what is sent, never below 1', async () => {
      mockIngredients.mockResolvedValue({ lines: ['Avocado', 'Tomatoes', 'Onion'], quantities: [0, 2, 1], labels: ['Produce', '', ''] })
      renderReview([tacosMon])
      await screen.findByRole('button', { name: 'Edit Avocado' })
      edit('Avocado')
      plus(); plus()
      expect(screen.getByLabelText('Quantity')).toHaveTextContent('3')
      fireEvent.change(screen.getByRole('textbox', { name: 'Ingredient' }), { target: { value: 'Hass avocado' } })
      done()
      expect(screen.getByRole('button', { name: 'Edit Hass avocado' })).toHaveTextContent('(3) Hass avocado')
      edit('Tomatoes')
      minus(); minus()
      expect(screen.getByLabelText('Quantity')).toHaveTextContent('1')
      done()
      fireEvent.click(screen.getByRole('button', { name: 'Add 3 items' }))
      await waitFor(() => expect(mockItemize).toHaveBeenCalled())
      expect(sentBody().items).toEqual([
        { ...tacos('Hass avocado'), category: 'Produce', quantity: 3 }, tacos('Tomatoes'), tacos('Onion'),
      ])
    })

    it('keeps the row being edited in view above the keyboard', async () => {
      mockIngredients.mockResolvedValue({ lines: ['Apples'], quantities: [2] })
      renderReview([tacosMon])
      await screen.findByRole('button', { name: 'Edit Apples' })
      expect(mockScroll).toHaveBeenLastCalledWith(null, false)
      edit('Apples')
      fireEvent.click(screen.getByRole('button', { name: 'Increase quantity' }))
      const row = screen.getByRole('textbox', { name: 'Ingredient' }).parentElement
      expect(mockScroll).toHaveBeenLastCalledWith(row, true)
    })

    it('the ✕ button cancels the edit and puts the line back', async () => {
      mockIngredients.mockResolvedValue({ lines: ['Apples'], quantities: [2] })
      renderReview([tacosMon])
      await screen.findByRole('button', { name: 'Edit Apples' })
      edit('Apples')
      plus()
      fireEvent.change(screen.getByRole('textbox', { name: 'Ingredient' }), { target: { value: 'Pears' } })
      fireEvent.click(screen.getByRole('button', { name: 'Cancel edit' }))
      expect(screen.queryByRole('textbox', { name: 'Ingredient' })).toBeNull()
      expect(screen.getByRole('button', { name: 'Edit Apples' })).toHaveTextContent('(2) Apples')
    })

    it('Escape puts the line back as it was', async () => {
      mockIngredients.mockResolvedValue({ lines: ['Apples'], quantities: [2] })
      renderReview([tacosMon])
      await screen.findByRole('button', { name: 'Edit Apples' })
      edit('Apples')
      plus()
      fireEvent.change(screen.getByRole('textbox', { name: 'Ingredient' }), { target: { value: 'Pears' } })
      fireEvent.keyDown(screen.getByRole('textbox', { name: 'Ingredient' }), { key: 'Escape' })
      expect(screen.getByRole('button', { name: 'Edit Apples' })).toHaveTextContent('(2) Apples')
    })

    it('shows the plural name for a count above one, but sends the food name', async () => {
      mockIngredients.mockResolvedValue({ lines: ['Shallot', 'Avocado'], quantities: [2, 0], plurals: ['Shallots', 'Avocados'] })
      renderReview([tacosMon])
      expect(await screen.findByRole('button', { name: 'Edit Shallot' })).toHaveTextContent('(2) Shallots')
      expect(screen.getByRole('button', { name: 'Edit Avocado' })).toHaveTextContent(/^Avocado$/)
      fireEvent.click(screen.getByRole('button', { name: 'Add 2 items' }))
      await waitFor(() => expect(mockItemize).toHaveBeenCalled())
      expect(sentBody().items).toEqual([{ ...tacos('Shallot'), quantity: 2 }, tacos('Avocado')])
    })

    it('stops using the plural once the name is edited', async () => {
      mockIngredients.mockResolvedValue({ lines: ['Shallot'], quantities: [2], plurals: ['Shallots'] })
      renderReview([tacosMon])
      await screen.findByRole('button', { name: 'Edit Shallot' })
      edit('Shallot')
      fireEvent.change(screen.getByRole('textbox', { name: 'Ingredient' }), { target: { value: 'Red onion' } })
      done()
      expect(screen.getByRole('button', { name: 'Edit Red onion' })).toHaveTextContent('(2) Red onion')
    })

    it('clamps a Mealie count past the limit', async () => {
      mockIngredients.mockResolvedValue({ lines: ['Apples'], quantities: [5000] })
      renderReview([tacosMon])
      await screen.findByRole('button', { name: 'Edit Apples' })
      fireEvent.click(screen.getByRole('button', { name: 'Add 1 item' }))
      await waitFor(() => expect(mockItemize).toHaveBeenCalled())
      expect(sentBody().items).toEqual([{ ...tacos('Apples'), quantity: 999 }])
    })
  })

  describe('request size', () => {
    const many = (n: number) => Array.from({ length: n }, (_, i) => `Item ${i}`)

    it('over 500 lines says so and blocks Add until some are unticked', async () => {
      mockIngredients.mockResolvedValue({ lines: many(501) })
      renderReview([tacosMon])
      await screen.findByRole('button', { name: 'Edit Item 500' })
      expect(screen.getByRole('alert')).toHaveTextContent('Too many items — untick some, max 500')
      expect(screen.getByRole('button', { name: 'Add 501 items' })).toBeDisabled()
      fireEvent.click(screen.getAllByRole('checkbox')[0])
      expect(screen.queryByRole('alert')).toBeNull()
      expect(screen.getByRole('button', { name: 'Add 500 items' })).toBeEnabled()
    })

    it('over 500 meal lines says so', async () => {
      mockIngredients.mockResolvedValue({ lines: [] })
      const sels: ItemizeSelection[] = Array.from({ length: 501 }, (_, i) => ({
        key: `m${i}`, recipeId: 'd4', name: 'Tacos', meal: { date: '2026-12-21', line_index: i },
      }))
      renderReview(sels)
      await waitFor(() => expect(screen.getAllByText('No ingredients.')).toHaveLength(501))
      expect(screen.getByRole('alert')).toHaveTextContent('Too many items — untick some, max 500')
      expect(screen.getByRole('button', { name: /^Add/ })).toBeDisabled()
    })
  })

  describe('sub-recipe counts', () => {
    it('carries sub-recipe counts', async () => {
      mockIngredients.mockResolvedValue({
        lines: ['Lettuce'], quantities: [0],
        subrecipes: [{ id: 'dz', name: 'Dressing', lines: ['Garlic', 'Olive oil'], quantities: [3, 0] }],
      })
      renderReview([tacosMon])
      const group = await screen.findByRole('group', { name: 'Dressing' })
      expect(within(group).getByRole('button', { name: 'Edit Garlic' })).toHaveTextContent('(3) Garlic')
      fireEvent.click(screen.getByRole('button', { name: 'Add 3 items' }))
      await waitFor(() => expect(mockItemize).toHaveBeenCalled())
      expect(sentBody().items).toContainEqual({ name: 'Garlic', recipe_id: 'dz', recipe_name: 'Dressing', quantity: 3 })
    })
  })

  it('sends no category when the server returns no labels', async () => {
    renderReview([tacosMon])
    fireEvent.click(await screen.findByRole('button', { name: 'Add 3 items' }))
    await waitFor(() => expect(mockItemize).toHaveBeenCalled())
    expect(sentBody().items.every(i => !('category' in i))).toBe(true)
  })

  it('does not send unticked or emptied lines', async () => {
    renderReview([tacosMon])
    const section = screen.getByRole('region')
    await within(section).findByRole('button', { name: 'Edit Tortillas' })
    fireEvent.click(within(section).getAllByRole('checkbox')[0])
    fireEvent.click(within(section).getByRole('button', { name: 'Edit Tortillas' }))
    fireEvent.change(within(section).getByRole('textbox', { name: 'Ingredient' }), { target: { value: '  ' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add 1 item' }))
    await waitFor(() => expect(mockItemize).toHaveBeenCalled())
    expect(sentBody().items).toEqual([tacos('Red pepper')])
  })

  it('sends every selected meal line with its date and line index', async () => {
    const onDone = vi.fn()
    const sections = [{ id: 's1', name: 'Produce', position: 0, items: [] }]
    const result = { sections, created: [], bumped: [], marked: [{ date: '2026-12-21', line_index: 0, was_itemized: false }] }
    mockItemize.mockResolvedValue(result)
    renderReview([tacosMon, tacosWed, curry], onDone)
    await waitFor(() => expect(screen.getAllByRole('button', { name: 'Edit Tortillas' })).toHaveLength(2))
    await screen.findByRole('button', { name: 'Edit Rice' })
    fireEvent.click(screen.getByRole('button', { name: 'Add 8 items' }))
    await waitFor(() => expect(onDone).toHaveBeenCalled())
    expect(sentBody().meals).toEqual([
      { date: '2026-12-21', line_index: 0 },
      { date: '2026-12-23', line_index: 2 },
    ])
    // A searched recipe's lines are attributed to it too.
    expect(sentBody().items).toContainEqual({ name: 'Rice', recipe_id: 'a1', recipe_name: 'Curry' })
    // onDone gets the server's answer (what changed, for undo) and the count sent.
    expect(onDone).toHaveBeenCalledWith(result, 8)
  })

  it('keeps the review open with an error when adding fails', async () => {
    mockItemize.mockRejectedValue(new Error('502'))
    const { onDone } = renderReview([curry])
    await screen.findByRole('button', { name: 'Edit Rice' })
    fireEvent.click(screen.getByRole('button', { name: 'Add 2 items' }))
    expect(await screen.findByRole('alert')).toBeInTheDocument()
    expect(onDone).not.toHaveBeenCalled()
  })

  it('offline: says itemizing needs a connection and disables Add', async () => {
    online = false
    renderReview([curry])
    expect(screen.getByText(/needs a connection/i)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^Add/ })).toBeDisabled()
  })

  describe('referenced recipes', () => {
    const salad: ItemizeSelection = { key: 'k4', recipeId: 's1', name: 'Salad' }
    const dressing = { id: 'dz', name: 'Dizzy Cook dressing', lines: ['Olive oil', 'Lemon'], labels: ['Pantry', ''] }

    it('lists them under a subheading in the parent section and attributes them to the sub-recipe', async () => {
      mockIngredients.mockResolvedValue({ lines: ['Lettuce'], labels: [''], subrecipes: [dressing] })
      renderReview([salad])
      const group = await screen.findByRole('group', { name: 'Dizzy Cook dressing' })
      expect(within(screen.getByRole('region')).getByRole('heading', { name: 'Dizzy Cook dressing' })).toBeInTheDocument()
      expect(within(group).getByRole('button', { name: 'Edit Olive oil' })).toBeInTheDocument()
      fireEvent.click(within(group).getAllByRole('checkbox')[1])
      fireEvent.click(screen.getByRole('button', { name: 'Add 2 items' }))
      await waitFor(() => expect(mockItemize).toHaveBeenCalled())
      expect(sentBody().items).toEqual([
        { name: 'Lettuce', recipe_id: 's1', recipe_name: 'Salad' },
        { name: 'Olive oil', recipe_id: 'dz', recipe_name: 'Dizzy Cook dressing', category: 'Pantry' },
      ])
    })

    it('a sub-recipe that failed shows a marker; Retry refetches just it and keeps edits', async () => {
      mockIngredients.mockResolvedValueOnce({
        lines: ['Lettuce'],
        subrecipes: [{ id: 'dz', name: 'Dizzy Cook dressing', lines: [], labels: [], error: 'failed' }],
      })
      mockIngredients.mockResolvedValueOnce({
        lines: ['Olive oil'],
        subrecipes: [
          { id: 's1', name: 'Salad', lines: ['Loop'], path: [] },
          { id: 'ho', name: 'Herb oil', lines: ['Basil'], path: [] },
        ],
      })
      renderReview([salad])
      const group = await screen.findByRole('group', { name: 'Dizzy Cook dressing' })
      expect(within(group).getByText(/Couldn't load/)).toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Add 1 item' })).toBeEnabled()
      fireEvent.click(screen.getByRole('button', { name: 'Edit Lettuce' }))
      fireEvent.change(screen.getByRole('textbox', { name: 'Ingredient' }), { target: { value: 'Romaine' } })
      fireEvent.keyDown(screen.getByRole('textbox', { name: 'Ingredient' }), { key: 'Enter' })
      fireEvent.click(within(group).getByRole('button', { name: 'Retry' }))
      expect(await screen.findByRole('button', { name: 'Edit Olive oil' })).toBeInTheDocument()
      expect(mockIngredients).toHaveBeenLastCalledWith('dz', { ref: true })
      expect(screen.getByRole('button', { name: 'Edit Romaine' })).toBeInTheDocument()
      // A sub-recipe that leads back to the selection is dropped.
      expect(screen.queryByRole('button', { name: 'Edit Loop' })).toBeNull()
      const nested = screen.getByRole('group', { name: 'Dizzy Cook dressing › Herb oil' })
      expect(within(nested).getByRole('button', { name: 'Edit Basil' })).toBeInTheDocument()
    })

    it('a Retry that finds the sub-recipe gone says so', async () => {
      mockIngredients.mockResolvedValueOnce({
        lines: ['Lettuce'],
        subrecipes: [{ id: 'dz', name: 'Dizzy Cook dressing', lines: [], labels: [], error: 'failed' }],
      })
      mockIngredients.mockRejectedValueOnce(new ApiError(404, 'Recipe not found'))
      renderReview([salad])
      fireEvent.click(await screen.findByRole('button', { name: 'Retry' }))
      expect(await screen.findByText('No longer in Mealie')).toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Edit Lettuce' })).toBeInTheDocument()
    })

    it('shows the referencing line as a hint, nested sub-recipes by path, and empty ones as No ingredients', async () => {
      mockIngredients.mockResolvedValue({
        lines: ['Lettuce'],
        subrecipes: [
          { id: 'dz', name: 'Dressing', hint: '1/4 cup dressing', lines: [], path: [] },
          { id: 'ho', name: 'Herb oil', lines: ['Basil'], path: ['Dressing'] },
          { id: 'cr', name: 'Croutons', lines: [], path: [] },
        ],
      })
      renderReview([salad])
      const dressing = await screen.findByRole('group', { name: 'Dressing' })
      expect(within(dressing).getByText('1/4 cup dressing')).toBeInTheDocument()
      expect(within(dressing).queryByText('No ingredients.')).toBeNull()
      const herb = screen.getByRole('group', { name: 'Dressing › Herb oil' })
      expect(within(herb).getByRole('heading', { name: 'Dressing › Herb oil' })).toBeInTheDocument()
      expect(within(screen.getByRole('group', { name: 'Croutons' })).getByText('No ingredients.')).toBeInTheDocument()
      fireEvent.click(screen.getByRole('button', { name: 'Add 2 items' }))
      await waitFor(() => expect(mockItemize).toHaveBeenCalled())
      expect(sentBody().items).toContainEqual({ name: 'Basil', recipe_id: 'ho', recipe_name: 'Herb oil' })
      // The hint is not an item.
      expect(sentBody().items.map(i => i.name)).not.toContain('1/4 cup dressing')
    })

    it('a sub-recipe gone from Mealie says so without Retry', async () => {
      mockIngredients.mockResolvedValue({
        lines: ['Lettuce'],
        subrecipes: [{ id: 'dz', name: 'Dizzy Cook dressing', lines: [], labels: [], error: 'not_found' }],
      })
      renderReview([salad])
      const group = await screen.findByRole('group', { name: 'Dizzy Cook dressing' })
      expect(within(group).getByText('No longer in Mealie')).toBeInTheDocument()
      expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull()
    })

    it('a recipe without references shows no subheading', async () => {
      renderReview([curry])
      await screen.findByRole('button', { name: 'Edit Rice' })
      expect(screen.queryByRole('group')).toBeNull()
      expect(screen.queryAllByRole('heading')).toHaveLength(2)
    })
  })

  it('adds room below the list while editing so the last row can scroll above the keyboard', async () => {
    renderReview([curry])
    fireEvent.click(await screen.findByRole('button', { name: 'Edit Rice' }))
    expect(screen.getByTestId('keyboard-spacer')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel edit' }))
    expect(screen.queryByTestId('keyboard-spacer')).toBeNull()
  })

  describe('recipe links', () => {
    const recipes = [{ id: 'd4', slug: 'beef-tacos', name: 'Tacos' }]

    it('links each recipe to Mealie and the app beside its name', async () => {
      render(<ItemizeReview selections={[tacosMon]} recipes={recipes} publicUrl="https://m.example/" app={{ name: 'Paprika', link: 'paprika://open?url={url}' }} onBack={vi.fn()} onDone={vi.fn()} />)
      const mealie = await screen.findByRole('link', { name: 'Open Tacos in Mealie' })
      expect(mealie).toHaveAttribute('href', 'https://m.example/g/home/r/beef-tacos')
      expect(mealie).toHaveAttribute('target', '_blank')
      const app = screen.getByRole('link', { name: 'Open Tacos in Paprika' })
      expect(app).toHaveAttribute('href', 'paprika://open?url=' + encodeURIComponent('https://m.example/g/home/r/beef-tacos'))
      expect(app).not.toHaveAttribute('target')
    })

    it('links nested recipes too', async () => {
      mockIngredients.mockResolvedValueOnce({ lines: ['Tortillas'], subrecipes: [{ id: 's1', name: 'Salsa', lines: ['Tomato'] }] })
      render(<ItemizeReview selections={[tacosMon]} recipes={[...recipes, { id: 's1', slug: 'salsa', name: 'Salsa' }]} publicUrl="https://m.example" onBack={vi.fn()} onDone={vi.fn()} />)
      const link = await screen.findByRole('link', { name: 'Open Salsa in Mealie' })
      expect(link).toHaveAttribute('href', 'https://m.example/g/home/r/salsa')
      expect(within(screen.getByRole('group', { name: 'Salsa' })).getByRole('link')).toBe(link)
    })

    it('shows no links without the recipe, a public URL or an app', async () => {
      render(<ItemizeReview selections={[tacosMon, curry]} recipes={recipes} onBack={vi.fn()} onDone={vi.fn()} />)
      await screen.findByRole('button', { name: 'Edit Rice' })
      expect(screen.queryAllByRole('link')).toHaveLength(0)
    })
  })
})
