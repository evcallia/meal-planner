import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { MealItem } from '../MealItem'
import { linkHtml } from '../../utils/mealieLink'

const tacos = { id: 'd4', slug: 'tacos', name: 'Tacos' }

describe('MealItem recipe link', () => {
  const props = {
    itemized: false,
    onToggle: vi.fn(),
    onTextClick: vi.fn(),
    showHeader: false,
    showItemizedColumn: false,
  }

  beforeEach(() => { vi.clearAllMocks() })

  it('shows no indicator on a plain line', () => {
    render(<MealItem {...props} html="Tacos" />)
    expect(screen.queryByRole('button', { name: 'Recipe link' })).toBeNull()
  })

  it('opens a menu with Open in Mealie and Unlink without editing the line', () => {
    const parentClick = vi.fn()
    const onUnlinkRecipe = vi.fn()
    render(
      <div onClick={parentClick}>
        <MealItem {...props} html={linkHtml(tacos, 'https://mealie.example')} onUnlinkRecipe={onUnlinkRecipe} />
      </div>
    )
    fireEvent.click(screen.getByRole('button', { name: 'Recipe link' }))
    expect(props.onTextClick).not.toHaveBeenCalled()
    expect(parentClick).not.toHaveBeenCalled()

    const open = screen.getByRole('menuitem', { name: 'Open in Mealie' })
    expect(open).toHaveAttribute('href', 'https://mealie.example/g/home/r/tacos')
    expect(open).toHaveAttribute('target', '_blank')

    fireEvent.click(screen.getByRole('menuitem', { name: 'Unlink' }))
    expect(onUnlinkRecipe).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('a recipe no longer in Mealie shows as unlinked text with only Unlink', () => {
    const onUnlinkRecipe = vi.fn()
    render(<MealItem {...props} html={linkHtml(tacos, 'https://mealie.example')} recipeMissing onUnlinkRecipe={onUnlinkRecipe} />)
    expect(screen.queryByRole('button', { name: 'Recipe link' })).toBeNull()
    expect(screen.getByText('Tacos').closest('a')).toBeNull()
    fireEvent.click(screen.getByText('Tacos'))
    expect(props.onTextClick).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getByRole('button', { name: 'Recipe not in Mealie' }))
    expect(screen.queryByRole('menuitem', { name: 'Open in Mealie' })).toBeNull()
    expect(screen.getByRole('menu')).toHaveTextContent('Not in Mealie')
    fireEvent.click(screen.getByRole('menuitem', { name: 'Unlink' }))
    expect(onUnlinkRecipe).toHaveBeenCalledTimes(1)
  })

  it('places the indicator before the line text, so hover-only controls after it cannot shift it', () => {
    render(<MealItem {...props} html={linkHtml(tacos, 'https://mealie.example')} onDelete={vi.fn()} />)
    const button = screen.getByRole('button', { name: 'Recipe link' })
    const text = screen.getByText('Tacos')
    const remove = screen.getByRole('button', { name: 'Delete meal' })
    expect(button.compareDocumentPosition(text) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(button.compareDocumentPosition(remove) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('reports whether its menu is expanded', () => {
    render(<MealItem {...props} html={linkHtml(tacos, 'https://mealie.example')} onUnlinkRecipe={vi.fn()} />)
    const button = screen.getByRole('button', { name: 'Recipe link' })
    expect(button).toHaveAttribute('aria-haspopup', 'menu')
    expect(button).toHaveAttribute('aria-expanded', 'false')
    fireEvent.click(button)
    expect(button).toHaveAttribute('aria-expanded', 'true')
  })

  it('a second tap on the indicator closes its menu', () => {
    render(<MealItem {...props} html={linkHtml(tacos, 'https://mealie.example')} onUnlinkRecipe={vi.fn()} />)
    const button = screen.getByRole('button', { name: 'Recipe link' })
    fireEvent.pointerDown(button)
    fireEvent.click(button)
    expect(screen.getByRole('menu')).toBeInTheDocument()
    fireEvent.pointerDown(button)
    fireEvent.click(button)
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('a tap elsewhere closes the menu', () => {
    render(<MealItem {...props} html={linkHtml(tacos, 'https://mealie.example')} onUnlinkRecipe={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: 'Recipe link' }))
    fireEvent.pointerDown(document.body)
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('prefers the given recipe URL for Open in Mealie', () => {
    render(<MealItem {...props} html={linkHtml(tacos, '')} recipeUrl="https://m.example/g/home/r/tacos" />)
    fireEvent.click(screen.getByRole('button', { name: 'Recipe link' }))
    expect(screen.getByRole('menuitem', { name: 'Open in Mealie' })).toHaveAttribute('href', 'https://m.example/g/home/r/tacos')
  })

  it('omits Open in Mealie when there is no URL', () => {
    render(<MealItem {...props} html={linkHtml(tacos, '')} onUnlinkRecipe={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: 'Recipe link' }))
    expect(screen.queryByRole('menuitem', { name: 'Open in Mealie' })).toBeNull()
    expect(screen.getByRole('menuitem', { name: 'Unlink' })).toBeInTheDocument()
  })

  it('clicking the linked text with a URL behaves as a link, not an edit', () => {
    render(<MealItem {...props} html={linkHtml(tacos, 'https://mealie.example')} />)
    // Stops the test DOM from actually navigating.
    const block = (e: Event) => e.preventDefault()
    document.addEventListener('click', block)
    fireEvent.click(screen.getByText('Tacos'))
    document.removeEventListener('click', block)
    expect(props.onTextClick).not.toHaveBeenCalled()
  })

  it('clicking linked text with no URL edits the line', () => {
    render(<MealItem {...props} html={linkHtml(tacos, '')} />)
    fireEvent.click(screen.getByText('Tacos'))
    expect(props.onTextClick).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['left edge', 0, '8px'],
    ['right edge', 414, `${430 - 160 - 8}px`],
  ])('keeps the menu inside the viewport at the %s', (_edge, left, expected) => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 430 })
    render(<MealItem {...props} html={linkHtml(tacos, 'https://mealie.example')} onUnlinkRecipe={vi.fn()} />)
    const button = screen.getByRole('button', { name: 'Recipe link' })
    button.getBoundingClientRect = () => ({ left, right: left + 16, top: 100, bottom: 116, width: 16, height: 16, x: left, y: 100, toJSON: () => ({}) })
    fireEvent.click(button)
    expect(screen.getByRole('menu').style.left).toBe(expected)
  })

  it.each(['resize', 'orientationchange'])('closes the menu on %s', (type) => {
    render(<MealItem {...props} html={linkHtml(tacos, 'https://mealie.example')} onUnlinkRecipe={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: 'Recipe link' }))
    fireEvent(window, new Event(type))
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('clamps to the visual viewport when it is narrower than the window', () => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 430 })
    Object.defineProperty(window, 'visualViewport', { configurable: true, value: { width: 390, height: 700 } })
    try {
      render(<MealItem {...props} html={linkHtml(tacos, 'https://mealie.example')} onUnlinkRecipe={vi.fn()} />)
      const button = screen.getByRole('button', { name: 'Recipe link' })
      button.getBoundingClientRect = () => ({ left: 414, right: 430, top: 100, bottom: 116, width: 16, height: 16, x: 414, y: 100, toJSON: () => ({}) })
      fireEvent.click(button)
      expect(screen.getByRole('menu').style.left).toBe(`${390 - 160 - 8}px`)
    } finally {
      Object.defineProperty(window, 'visualViewport', { configurable: true, value: undefined })
    }
  })
})
