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
    await waitFor(() => expect(screen.getAllByDisplayValue('Tortillas')).toHaveLength(2))
    await screen.findByDisplayValue('Rice')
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
    await screen.findByDisplayValue('Tortillas')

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
    await screen.findByDisplayValue('Tortillas')
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Add 3 items' })).toBeEnabled()
  })

  it('Retry reloads a failed section', async () => {
    mockIngredients.mockRejectedValueOnce(new Error('502'))
    renderReview([curry])
    fireEvent.click(await screen.findByRole('button', { name: 'Retry' }))
    expect(await screen.findByDisplayValue('Rice')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument()
  })

  it('sends the edited text', async () => {
    renderReview([tacosMon])
    fireEvent.change(await screen.findByDisplayValue('Red pepper'), { target: { value: 'Green pepper' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add 3 items' }))
    await waitFor(() => expect(mockItemize).toHaveBeenCalled())
    expect(sentBody().items).toContainEqual(tacos('Green pepper'))
    expect(sentBody().items).not.toContainEqual(tacos('Red pepper'))
  })

  it("sends each line's Mealie label as its category, kept through an edit", async () => {
    mockIngredients.mockResolvedValue({ lines: ['1 onion', '2 eggs', 'Salt'], labels: ['Produce', '', ''] })
    renderReview([tacosMon])
    fireEvent.change(await screen.findByDisplayValue('1 onion'), { target: { value: 'Red onion' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add 3 items' }))
    await waitFor(() => expect(mockItemize).toHaveBeenCalled())
    expect(sentBody().items).toEqual([{ ...tacos('Red onion'), category: 'Produce' }, tacos('2 eggs'), tacos('Salt')])
  })

  it('shows the measured text under a parsed line and sends only the name', async () => {
    mockIngredients.mockResolvedValue({ lines: ['Flour', 'Salt'], details: ['2 cups flour, sifted', ''] })
    renderReview([tacosMon])
    const flour = await screen.findByDisplayValue('Flour')
    expect(within(flour.closest('li')!).getByText('2 cups flour, sifted')).toBeInTheDocument()
    expect(within(screen.getByDisplayValue('Salt').closest('li')!).queryByText(/./, { selector: 'p' })).toBeNull()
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
    const flour = await screen.findByDisplayValue('Flour')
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
    await screen.findByDisplayValue('Flour')
    fireEvent.click(screen.getByRole('button', { name: 'Unselect all in Tacos' }))
    expect(screen.getByRole('button', { name: 'Add 1 item' })).toBeEnabled()
    fireEvent.click(within(screen.getByDisplayValue('Sugar').closest('li')!).getByRole('checkbox', { name: 'Include' }))
    fireEvent.click(screen.getByRole('button', { name: 'Add 2 items' }))
    await waitFor(() => expect(mockItemize).toHaveBeenCalled())
    expect(sentBody().items.map(i => i.name)).toEqual(['Sugar', 'Oil'])
    fireEvent.click(screen.getByRole('button', { name: 'Unselect all in Tacos' }))
    fireEvent.click(screen.getByRole('button', { name: 'Select all in Tacos' }))
    expect(screen.getByRole('button', { name: 'Add 3 items' })).toBeInTheDocument()
  })

  describe('counts from parsed lines', () => {
    it('shows an editable quantity only on lines Mealie gave a count', async () => {
      mockIngredients.mockResolvedValue({ lines: ['Apples', 'Flour', '2 lbs beef'], quantities: [2, 0, 0] })
      renderReview([tacosMon])
      await screen.findByDisplayValue('Apples')
      const qtys = screen.getAllByRole('textbox', { name: 'Quantity' })
      expect(qtys).toHaveLength(1)
      expect(qtys[0]).toHaveValue('2')
      expect(within(qtys[0].closest('li')!).getByDisplayValue('Apples')).toBeInTheDocument()
    })

    it('sends the count, edited or not, and omits it for one', async () => {
      mockIngredients.mockResolvedValue({
        lines: ['Apples', 'Onion', 'Tomatoes', 'Flour'], quantities: [2, 1, 2, 0], labels: ['Produce', '', '', ''],
      })
      renderReview([tacosMon])
      await screen.findByDisplayValue('Apples')
      const [, , tomatoes] = screen.getAllByRole('textbox', { name: 'Quantity' })
      fireEvent.change(tomatoes, { target: { value: '5' } })
      fireEvent.change(screen.getByDisplayValue('Apples'), { target: { value: 'Green apples' } })
      fireEvent.click(screen.getByRole('button', { name: 'Add 4 items' }))
      await waitFor(() => expect(mockItemize).toHaveBeenCalled())
      expect(sentBody().items).toEqual([
        { ...tacos('Green apples'), category: 'Produce', quantity: 2 },
        tacos('Onion'),
        { ...tacos('Tomatoes'), quantity: 5 },
        tacos('Flour'),
      ])
    })

    it('keeps digits only and clamps past the limit in the box', async () => {
      mockIngredients.mockResolvedValue({ lines: ['Apples', 'Pears'], quantities: [2, 2] })
      renderReview([tacosMon])
      await screen.findByDisplayValue('Apples')
      const [apples, pears] = screen.getAllByRole('textbox', { name: 'Quantity' })
      fireEvent.change(apples, { target: { value: '5000' } })
      fireEvent.change(pears, { target: { value: '3x' } })
      expect(apples).toHaveValue('999')
      expect(pears).toHaveValue('3')
      fireEvent.click(screen.getByRole('button', { name: 'Add 2 items' }))
      await waitFor(() => expect(mockItemize).toHaveBeenCalled())
      expect(sentBody().items).toEqual([{ ...tacos('Apples'), quantity: 999 }, { ...tacos('Pears'), quantity: 3 }])
    })

    it('a blank or 0 count marks the box invalid and blocks Add until fixed or unticked', async () => {
      mockIngredients.mockResolvedValue({ lines: ['Apples', 'Pears'], quantities: [2, 2] })
      renderReview([tacosMon])
      await screen.findByDisplayValue('Apples')
      const [apples, pears] = screen.getAllByRole('textbox', { name: 'Quantity' })
      const add = () => screen.getByRole('button', { name: /^Add/ })
      fireEvent.change(apples, { target: { value: '' } })
      fireEvent.change(pears, { target: { value: '0' } })
      expect(apples).toHaveAttribute('aria-invalid', 'true')
      expect(pears).toHaveAttribute('aria-invalid', 'true')
      expect(apples.className).toContain('border-red-500')
      expect(add()).toBeDisabled()

      fireEvent.change(apples, { target: { value: '4' } })
      expect(apples).toHaveAttribute('aria-invalid', 'false')
      expect(add()).toBeDisabled()
      fireEvent.click(screen.getAllByRole('checkbox')[1])
      expect(pears).toHaveAttribute('aria-invalid', 'false')
      expect(add()).toBeEnabled()
      fireEvent.click(add())
      await waitFor(() => expect(mockItemize).toHaveBeenCalled())
      expect(sentBody().items).toEqual([{ ...tacos('Apples'), quantity: 4 }])
    })
  })

  describe('request size', () => {
    const many = (n: number) => Array.from({ length: n }, (_, i) => `Item ${i}`)

    it('over 500 lines says so and blocks Add until some are unticked', async () => {
      mockIngredients.mockResolvedValue({ lines: many(501) })
      renderReview([tacosMon])
      await screen.findByDisplayValue('Item 500')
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
      expect(within(group).getByRole('textbox', { name: 'Quantity' })).toHaveValue('3')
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
    await within(section).findByDisplayValue('Tortillas')
    fireEvent.click(within(section).getAllByRole('checkbox')[0])
    fireEvent.change(within(section).getByDisplayValue('Tortillas'), { target: { value: '  ' } })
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
    await waitFor(() => expect(screen.getAllByDisplayValue('Tortillas')).toHaveLength(2))
    await screen.findByDisplayValue('Rice')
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
    await screen.findByDisplayValue('Rice')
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
      expect(within(group).getByDisplayValue('Olive oil')).toBeInTheDocument()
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
      fireEvent.change(screen.getByDisplayValue('Lettuce'), { target: { value: 'Romaine' } })
      fireEvent.click(within(group).getByRole('button', { name: 'Retry' }))
      expect(await screen.findByDisplayValue('Olive oil')).toBeInTheDocument()
      expect(mockIngredients).toHaveBeenLastCalledWith('dz', { ref: true })
      expect(screen.getByDisplayValue('Romaine')).toBeInTheDocument()
      // A sub-recipe that leads back to the selection is dropped.
      expect(screen.queryByDisplayValue('Loop')).toBeNull()
      const nested = screen.getByRole('group', { name: 'Dizzy Cook dressing › Herb oil' })
      expect(within(nested).getByDisplayValue('Basil')).toBeInTheDocument()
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
      expect(screen.getByDisplayValue('Lettuce')).toBeInTheDocument()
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
      await screen.findByDisplayValue('Rice')
      expect(screen.queryByRole('group')).toBeNull()
      expect(screen.queryAllByRole('heading')).toHaveLength(2)
    })
  })
})
