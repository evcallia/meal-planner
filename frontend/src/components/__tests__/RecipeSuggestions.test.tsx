import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { matchRecipes, RecipeSuggestions } from '../RecipeSuggestions'

const recipes = [
  { id: 'a1', slug: 'chicken-tikka-masala', name: 'Chicken Tikka Masala' },
  { id: 'b2', slug: 'chickpea-curry', name: 'Chickpea Curry' },
  { id: 'c3', slug: 'mac-cheese', name: 'Mac & Cheese' },
  { id: 'd4', slug: 'tacos', name: 'Tacos' },
]

describe('matchRecipes', () => {
  it('matches every query word as a word prefix, case-insensitively', () => {
    expect(matchRecipes('chick tik', recipes).map(r => r.name)).toEqual(['Chicken Tikka Masala'])
    expect(matchRecipes('CHICK', recipes).map(r => r.name)).toEqual(['Chicken Tikka Masala', 'Chickpea Curry'])
    expect(matchRecipes('masala chick', recipes).map(r => r.name)).toEqual(['Chicken Tikka Masala'])
  })

  it('does not match inside a word', () => {
    expect(matchRecipes('ikka', recipes)).toEqual([])
  })

  it('needs at least two characters', () => {
    expect(matchRecipes('c', recipes)).toEqual([])
    expect(matchRecipes('  t ', recipes)).toEqual([])
    expect(matchRecipes('ta', recipes).map(r => r.name)).toEqual(['Tacos'])
  })

  it('ignores punctuation between words', () => {
    expect(matchRecipes('mac chee', recipes).map(r => r.name)).toEqual(['Mac & Cheese'])
  })

  it('caps the result count', () => {
    const many = Array.from({ length: 10 }, (_, i) => ({ id: `x${i}`, slug: `s${i}`, name: `Soup ${i}` }))
    expect(matchRecipes('soup', many)).toHaveLength(6)
    expect(matchRecipes('soup', many, 3)).toHaveLength(3)
  })
})

describe('RecipeSuggestions', () => {
  it('renders options and picks on press without taking focus', () => {
    const onPick = vi.fn()
    const anchor = document.createElement('div')
    document.body.appendChild(anchor)
    render(<RecipeSuggestions recipes={recipes.slice(0, 2)} active={1} onPick={onPick} anchor={anchor} />)
    const options = screen.getAllByRole('option')
    expect(options.map(o => o.textContent)).toEqual(['Chicken Tikka Masala', 'Chickpea Curry'])
    expect(options[1]).toHaveAttribute('aria-selected', 'true')
    const notPrevented = fireEvent.mouseDown(options[0])
    expect(notPrevented).toBe(false)
    expect(onPick).toHaveBeenCalledWith(recipes[0])
  })

  it('floats outside the card, under the anchor, above the floating buttons', () => {
    const card = document.createElement('div')
    const anchor = document.createElement('div')
    card.appendChild(anchor)
    document.body.appendChild(card)
    anchor.getBoundingClientRect = () => ({ top: 100, bottom: 140, left: 20, right: 320, width: 300, height: 40, x: 20, y: 100, toJSON() {} })
    render(<RecipeSuggestions recipes={recipes.slice(0, 2)} active={-1} onPick={vi.fn()} anchor={anchor} />, { container: card })
    const list = screen.getByRole('listbox')
    expect(card.contains(list)).toBe(false)
    expect(list.style.position).toBe('fixed')
    expect(list.style.top).toBe('144px')
    expect(list.style.left).toBe('20px')
    expect(list.style.width).toBe('300px')
    // The Today button is z-20 and the bottom nav z-30.
    expect(list.className).toMatch(/\bz-40\b/)
  })

  it('above the anchor, measures against the visual viewport only', () => {
    vi.stubGlobal('visualViewport', Object.assign(new EventTarget(), { offsetTop: 50, height: 400 }))
    vi.stubGlobal('innerHeight', 900)
    try {
      const anchor = document.createElement('div')
      document.body.appendChild(anchor)
      anchor.getBoundingClientRect = () => ({ top: 300, bottom: 340, left: 20, right: 320, width: 300, height: 40, x: 20, y: 300, toJSON() {} })
      render(<RecipeSuggestions recipes={recipes.slice(0, 2)} active={-1} onPick={vi.fn()} anchor={anchor} />)
      const list = screen.getByRole('listbox')
      expect(list.style.bottom).toBe('')
      expect(list.style.top).toBe('296px')
      expect(list.style.transform).toBe('translateY(-100%)')
      expect(list.style.maxHeight).toBe('242px')
    } finally {
      vi.unstubAllGlobals()
    }
  })
})
