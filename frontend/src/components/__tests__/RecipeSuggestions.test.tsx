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
    render(<RecipeSuggestions recipes={recipes.slice(0, 2)} active={1} onPick={onPick} />)
    const options = screen.getAllByRole('option')
    expect(options.map(o => o.textContent)).toEqual(['Chicken Tikka Masala', 'Chickpea Curry'])
    expect(options[1]).toHaveAttribute('aria-selected', 'true')
    const notPrevented = fireEvent.mouseDown(options[0])
    expect(notPrevented).toBe(false)
    expect(onPick).toHaveBeenCalledWith(recipes[0])
  })
})
