import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'

const mockGetDays = vi.fn()
const mockIngredients = vi.fn()
const mockItemize = vi.fn()
let online = true

vi.mock('../../api/client', () => ({
  getDays: (...a: unknown[]) => mockGetDays(...a),
  getMealieIngredients: (...a: unknown[]) => mockIngredients(...a),
  itemizeGroceries: (...a: unknown[]) => mockItemize(...a),
}))
vi.mock('../../hooks/useOnlineStatus', () => ({
  useOnlineStatus: () => online,
}))

import { ItemizeFromMeals } from '../ItemizeFromMeals'
import { linkHtml } from '../../utils/mealieLink'
import type { DayData } from '../../types'

const recipes = [
  { id: 'a1', slug: 'chicken-curry', name: 'Chicken Curry' },
  { id: 'd4', slug: 'tacos', name: 'Tacos' },
]
const link = (i: number) => linkHtml(recipes[i], 'https://mealie.example')

function dateStr(base: Date, offset: number): string {
  const d = new Date(base)
  d.setDate(d.getDate() + offset)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

const TODAY = new Date(2026, 11, 19, 12)
const notes: Record<string, { notes: string; items: { line_index: number; itemized: boolean }[] }> = {
  [dateStr(TODAY, 0)]: { notes: `Leftovers<div>${link(1)}</div>`, items: [] },
  [dateStr(TODAY, 2)]: { notes: `${link(0)}<div>${link(1)}</div>`, items: [{ line_index: 0, itemized: true }] },
  [dateStr(TODAY, 4)]: { notes: `Soup<div>${link(0)} + ${link(1)}</div>`, items: [{ line_index: 1, itemized: true }] },
}

function daysBetween(start: string, end: string): DayData[] {
  const out: DayData[] = []
  for (let i = 0; i < 60; i++) {
    const date = dateStr(TODAY, i)
    if (date < start) continue
    if (date > end) break
    const n = notes[date]
    out.push({ date, events: [], meal_note: n ? { id: date, date, notes: n.notes, items: n.items, updated_at: '' } : null })
  }
  return out
}

function renderPicker(over: Partial<Parameters<typeof ItemizeFromMeals>[0]> = {}) {
  const props = {
    recipes,
    sync: vi.fn().mockResolvedValue(true),
    onClose: vi.fn(),
    onAdded: vi.fn(),
    ...over,
  }
  render(<ItemizeFromMeals {...props} />)
  return props
}

function dayGroup(offset: number) {
  return screen.getAllByTestId('itemize-day').find(el => el.getAttribute('data-date') === dateStr(TODAY, offset))!
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(TODAY)
  online = true
  mockGetDays.mockImplementation(async (s: string, e: string) => daysBetween(s, e))
  mockIngredients.mockImplementation(async (id: string) => ({ lines: id === 'd4' ? ['Tortillas', 'Red pepper'] : ['Rice'] }))
  mockItemize.mockResolvedValue({ sections: [], marked: [] })
})
afterEach(() => { vi.useRealTimers() })

describe('ItemizeFromMeals', () => {
  it('shows today and the next 7 days, and Show more goes further', async () => {
    const { sync } = renderPicker()
    await waitFor(() => expect(screen.getAllByTestId('itemize-day')).toHaveLength(8))
    expect(mockGetDays).toHaveBeenCalledWith(dateStr(TODAY, 0), dateStr(TODAY, 7))
    expect(sync).toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'Show more' }))
    await waitFor(() => expect(screen.getAllByTestId('itemize-day')).toHaveLength(15))
    expect(mockGetDays).toHaveBeenLastCalledWith(dateStr(TODAY, 8), dateStr(TODAY, 14))
  })

  it('nothing is ticked at first and plain lines cannot be ticked', async () => {
    renderPicker()
    await waitFor(() => expect(screen.getAllByTestId('itemize-day')).toHaveLength(8))
    const today = within(dayGroup(0))
    expect(today.getByRole('checkbox', { name: 'Leftovers' })).toBeDisabled()
    expect(today.getByRole('checkbox', { name: 'Tacos' })).toBeEnabled()
    for (const box of screen.getAllByRole('checkbox')) expect(box).not.toBeChecked()
    expect(screen.getByRole('button', { name: 'Next' })).toBeDisabled()
  })

  it('a line linked to a recipe no longer in Mealie cannot be ticked', async () => {
    renderPicker({ recipes: [recipes[0]] })
    await waitFor(() => expect(screen.getAllByTestId('itemize-day')).toHaveLength(8))
    expect(within(dayGroup(0)).getByRole('checkbox', { name: 'Tacos' })).toBeDisabled()
    expect(within(dayGroup(2)).getByRole('checkbox', { name: 'Chicken Curry' })).toBeEnabled()
  })

  it('a pickable line not yet itemized shows Not itemized; a plain line shows neither', async () => {
    renderPicker()
    await waitFor(() => expect(screen.getAllByTestId('itemize-day')).toHaveLength(8))
    const today = within(dayGroup(0))
    expect(today.getAllByText('Not itemized')).toHaveLength(1)
    expect(within(today.getByRole('checkbox', { name: 'Tacos' }).closest('li')!).getByText('Not itemized')).toBeInTheDocument()
    expect(within(today.getByRole('checkbox', { name: 'Leftovers' }).closest('li')!).queryByText(/itemized/i)).toBeNull()
    const day2 = within(dayGroup(2))
    expect(day2.getAllByText('Itemized')).toHaveLength(1)
    expect(day2.getAllByText('Not itemized')).toHaveLength(1)
  })

  it('an itemized line shows the indicator and stays selectable', async () => {
    renderPicker()
    await waitFor(() => expect(screen.getAllByTestId('itemize-day')).toHaveLength(8))
    const day = within(dayGroup(2))
    expect(day.getByText('Itemized')).toBeInTheDocument()
    const box = day.getByRole('checkbox', { name: 'Chicken Curry' })
    fireEvent.click(box)
    expect(box).toBeChecked()
    expect(screen.getByText('1 selected')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Next' })).toBeEnabled()
  })

  it('search adds a recipe to the selection', async () => {
    renderPicker()
    await waitFor(() => expect(screen.getAllByTestId('itemize-day')).toHaveLength(8))
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'chick' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add Chicken Curry' }))
    expect(screen.getByText('1 selected')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Next' }))
    expect(await screen.findByRole('button', { name: 'Edit Rice' })).toBeInTheDocument()
    expect(mockIngredients).toHaveBeenCalledWith('a1')
  })

  it('the same recipe on two days reviews twice and sends both meal lines', async () => {
    const { onAdded } = renderPicker()
    await waitFor(() => expect(screen.getAllByTestId('itemize-day')).toHaveLength(8))
    fireEvent.click(within(dayGroup(0)).getByRole('checkbox', { name: 'Tacos' }))
    fireEvent.click(within(dayGroup(2)).getByRole('checkbox', { name: 'Tacos' }))
    fireEvent.click(screen.getByRole('button', { name: 'Next' }))

    await waitFor(() => expect(screen.getAllByRole('button', { name: 'Edit Tortillas' })).toHaveLength(2))
    expect(screen.getAllByRole('region')).toHaveLength(2)
    fireEvent.click(screen.getByRole('button', { name: 'Add 4 items' }))
    await waitFor(() => expect(onAdded).toHaveBeenCalled())
    expect(mockItemize.mock.calls[0][0].meals).toEqual([
      { date: dateStr(TODAY, 0), line_index: 1 },
      { date: dateStr(TODAY, 2), line_index: 1 },
    ])
  })

  it('lists searched recipes under Added recipes, once each, and removes them', async () => {
    renderPicker()
    await waitFor(() => expect(screen.getAllByTestId('itemize-day')).toHaveLength(8))
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'chick' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add Chicken Curry' }))
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'chick' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add Chicken Curry' }))

    const group = screen.getByRole('group', { name: 'Added recipes' })
    expect(within(group).getAllByRole('listitem')).toHaveLength(1)
    expect(within(group).getByText('Chicken Curry')).toBeInTheDocument()
    expect(screen.getByText('1 selected')).toBeInTheDocument()

    fireEvent.click(within(group).getByRole('button', { name: 'Remove Chicken Curry' }))
    expect(screen.queryByRole('group', { name: 'Added recipes' })).not.toBeInTheDocument()
    expect(screen.getByText('0 selected')).toBeInTheDocument()
  })

  it('Show more after midnight continues from the original range', async () => {
    renderPicker()
    await waitFor(() => expect(screen.getAllByTestId('itemize-day')).toHaveLength(8))
    vi.setSystemTime(new Date(2026, 11, 20, 0, 30))
    fireEvent.click(screen.getByRole('button', { name: 'Show more' }))
    await waitFor(() => expect(screen.getAllByTestId('itemize-day')).toHaveLength(15))
    expect(mockGetDays).toHaveBeenLastCalledWith(dateStr(TODAY, 8), dateStr(TODAY, 14))
  })

  it('Retry for failed days is disabled while offline', async () => {
    mockGetDays.mockRejectedValueOnce(new Error('down'))
    const props = { recipes, sync: vi.fn().mockResolvedValue(true), onClose: vi.fn(), onAdded: vi.fn() }
    const { rerender } = render(<ItemizeFromMeals {...props} />)
    expect(await screen.findByRole('button', { name: 'Retry' })).toBeEnabled()
    online = false
    rerender(<ItemizeFromMeals {...props} />)
    expect(screen.getByRole('button', { name: 'Retry' })).toBeDisabled()
  })

  it('offline: says itemizing needs a connection and Next is disabled', async () => {
    online = false
    renderPicker()
    expect(screen.getByText(/needs a connection/i)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Next' })).toBeDisabled()
  })

  describe('a line with two recipes', () => {
    const line = () => within(within(dayGroup(4)).getByRole('group', { name: 'Chicken Curry + Tacos' }))

    it('lists each recipe as its own checkbox under the line, each with the itemized indicator', async () => {
      renderPicker()
      await waitFor(() => expect(screen.getAllByTestId('itemize-day')).toHaveLength(8))
      expect(line().getByText('Chicken Curry + Tacos')).toBeInTheDocument()
      const curry = line().getByRole('checkbox', { name: 'Chicken Curry' })
      const tacos = line().getByRole('checkbox', { name: 'Tacos' })
      expect(curry).toBeEnabled()
      expect(tacos).toBeEnabled()
      expect(line().getAllByText('Itemized')).toHaveLength(2)

      fireEvent.click(tacos)
      expect(tacos).toBeChecked()
      expect(curry).not.toBeChecked()
      expect(screen.getByText('1 selected')).toBeInTheDocument()
    })

    it('disables only the recipe no longer in Mealie', async () => {
      renderPicker({ recipes: [recipes[0]] })
      await waitFor(() => expect(screen.getAllByTestId('itemize-day')).toHaveLength(8))
      expect(line().getByRole('checkbox', { name: 'Chicken Curry' })).toBeEnabled()
      expect(line().getByRole('checkbox', { name: 'Tacos' })).toBeDisabled()
    })

    it('itemizing both sends each recipe and marks the line once', async () => {
      const { onAdded } = renderPicker()
      await waitFor(() => expect(screen.getAllByTestId('itemize-day')).toHaveLength(8))
      fireEvent.click(line().getByRole('checkbox', { name: 'Chicken Curry' }))
      fireEvent.click(line().getByRole('checkbox', { name: 'Tacos' }))
      expect(screen.getByText('2 selected')).toBeInTheDocument()
      fireEvent.click(screen.getByRole('button', { name: 'Next' }))

      await waitFor(() => expect(screen.getAllByRole('region')).toHaveLength(2))
      await screen.findByRole('button', { name: 'Edit Tortillas' })
      await screen.findByRole('button', { name: 'Edit Rice' })
      fireEvent.click(screen.getByRole('button', { name: 'Add 3 items' }))
      await waitFor(() => expect(onAdded).toHaveBeenCalled())
      const sent = mockItemize.mock.calls[0][0]
      expect(sent.meals).toEqual([{ date: dateStr(TODAY, 4), line_index: 1 }])
      expect(new Set(sent.items.map((i: { recipe_id: string }) => i.recipe_id))).toEqual(new Set(['a1', 'd4']))
    })
  })
})
