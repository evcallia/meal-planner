import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, within } from '@testing-library/react'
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

  it('shows a linked line as plain text with no indicator when recipes are hidden', () => {
    const { container } = render(<MealItem {...props} html={`${linkHtml(tacos, 'https://mealie.example')} night`} showRecipes={false} />)
    expect(screen.queryByRole('button', { name: 'Recipe link' })).toBeNull()
    expect(container.querySelector('.mealie-recipe')).toBeNull()
    expect(container.textContent).toContain('Tacos night')
  })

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

    const open = screen.getByRole('menuitem', { name: /^Open .+ in Mealie$/ })
    expect(open).toHaveAttribute('href', 'https://mealie.example/g/home/r/tacos')
    expect(open).toHaveAttribute('target', '_blank')

    fireEvent.click(screen.getByRole('menuitem', { name: /^Unlink / }))
    expect(onUnlinkRecipe).toHaveBeenCalledTimes(1)
    expect(onUnlinkRecipe).toHaveBeenCalledWith('d4')
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('a recipe no longer in Mealie shows as unlinked text with only Unlink', () => {
    const onUnlinkRecipe = vi.fn()
    render(<MealItem {...props} html={linkHtml(tacos, 'https://mealie.example')} missingRecipeIds={['d4']} onUnlinkRecipe={onUnlinkRecipe} />)
    expect(screen.queryByRole('button', { name: 'Recipe link' })).toBeNull()
    expect(screen.getByText('Tacos').closest('a')).toBeNull()
    fireEvent.click(screen.getByText('Tacos'))
    expect(props.onTextClick).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getByRole('button', { name: 'Recipe not in Mealie' }))
    expect(screen.queryByRole('menuitem', { name: /^Open .+ in Mealie$/ })).toBeNull()
    expect(screen.getByRole('menu')).toHaveTextContent('Not in Mealie')
    fireEvent.click(screen.getByRole('menuitem', { name: /^Unlink / }))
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
    render(<MealItem {...props} html={linkHtml(tacos, '')} recipeUrls={{ d4: 'https://m.example/g/home/r/tacos' }} />)
    fireEvent.click(screen.getByRole('button', { name: 'Recipe link' }))
    expect(screen.getByRole('menuitem', { name: /^Open .+ in Mealie$/ })).toHaveAttribute('href', 'https://m.example/g/home/r/tacos')
  })

  it('omits Open in Mealie when there is no URL', () => {
    render(<MealItem {...props} html={linkHtml(tacos, '')} onUnlinkRecipe={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: 'Recipe link' }))
    expect(screen.queryByRole('menuitem', { name: /^Open .+ in Mealie$/ })).toBeNull()
    expect(screen.getByRole('menuitem', { name: /^Unlink / })).toBeInTheDocument()
  })

  it('renders the recipe name as plain text that edits on tap', () => {
    const { container } = render(<MealItem {...props} html={linkHtml(tacos, 'https://mealie.example')} />)
    expect(container.querySelector('a.mealie-recipe')).toBeNull()
    expect(container.querySelector('a[href]')).toBeNull()
    fireEvent.click(screen.getByText('Tacos'))
    expect(props.onTextClick).toHaveBeenCalledTimes(1)
  })

  it('clicking recipe text with no URL edits the line', () => {
    render(<MealItem {...props} html={linkHtml(tacos, '')} />)
    fireEvent.click(screen.getByText('Tacos'))
    expect(props.onTextClick).toHaveBeenCalledTimes(1)
  })

  it('menu still opens the recipe from the stored anchor href', () => {
    render(<MealItem {...props} html={linkHtml(tacos, 'https://mealie.example')} />)
    fireEvent.click(screen.getByRole('button', { name: 'Recipe link' }))
    expect(screen.getByRole('menuitem', { name: /^Open .+ in Mealie$/ })).toHaveAttribute('href', 'https://mealie.example/g/home/r/tacos')
  })

  it.each([
    ['left edge', 0, '8px'],
    ['right edge', 414, `${430 - 200 - 8}px`],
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
      expect(screen.getByRole('menu').style.left).toBe(`${390 - 200 - 8}px`)
    } finally {
      Object.defineProperty(window, 'visualViewport', { configurable: true, value: undefined })
    }
  })

  describe('with two recipes on the line', () => {
    const salmon = { id: 's1', slug: 'salmon', name: 'Salmon' }
    const line = `${linkHtml(salmon, 'https://mealie.example')} + ${linkHtml(tacos, 'https://mealie.example')}`

    it('shows one indicator whose menu opens and unlinks each recipe', () => {
      const onUnlinkRecipe = vi.fn()
      render(<MealItem {...props} html={line} onUnlinkRecipe={onUnlinkRecipe} />)
      expect(screen.getAllByRole('button', { name: /^Recipe/ })).toHaveLength(1)
      fireEvent.click(screen.getByRole('button', { name: 'Recipe links' }))

      const first = screen.getByRole('group', { name: 'Salmon' })
      const second = screen.getByRole('group', { name: 'Tacos' })
      expect(within(first).getByRole('menuitem', { name: 'Open Salmon in Mealie' }))
        .toHaveAttribute('href', 'https://mealie.example/g/home/r/salmon')
      expect(within(second).getByRole('menuitem', { name: 'Open Tacos in Mealie' }))
        .toHaveAttribute('href', 'https://mealie.example/g/home/r/tacos')

      fireEvent.click(within(second).getByRole('menuitem', { name: 'Unlink Tacos' }))
      expect(onUnlinkRecipe).toHaveBeenCalledWith('d4')
      expect(screen.queryByRole('menu')).toBeNull()

      fireEvent.click(screen.getByRole('button', { name: 'Recipe links' }))
      fireEvent.click(screen.getByRole('menuitem', { name: 'Unlink Salmon' }))
      expect(onUnlinkRecipe).toHaveBeenLastCalledWith('s1')
      expect(props.onTextClick).not.toHaveBeenCalled()
    })

    it('marks only the missing recipe as not in Mealie and keeps its Unlink', () => {
      const onUnlinkRecipe = vi.fn()
      const { container } = render(
        <MealItem {...props} html={line} missingRecipeIds={['s1']} onUnlinkRecipe={onUnlinkRecipe}
          recipeUrls={{ d4: 'https://m.example/g/home/r/tacos' }} />
      )
      expect(container.querySelectorAll('.mealie-recipe')).toHaveLength(1)
      expect(container.querySelector('.mealie-recipe')).toHaveTextContent('Tacos')
      const button = screen.getByRole('button', { name: 'Recipe links' })
      expect(button.className).not.toContain('opacity-40')
      fireEvent.click(button)

      const gone = screen.getByRole('group', { name: 'Salmon' })
      expect(gone).toHaveTextContent('Not in Mealie')
      expect(within(gone).queryByRole('menuitem', { name: /Open/ })).toBeNull()
      const kept = screen.getByRole('group', { name: 'Tacos' })
      expect(kept).not.toHaveTextContent('Not in Mealie')
      expect(within(kept).getByRole('menuitem', { name: 'Open Tacos in Mealie' }))
        .toHaveAttribute('href', 'https://m.example/g/home/r/tacos')

      fireEvent.click(within(gone).getByRole('menuitem', { name: 'Unlink Salmon' }))
      expect(onUnlinkRecipe).toHaveBeenCalledWith('s1')
    })

    it('renders both recipe names as spans, not links', () => {
      const { container } = render(<MealItem {...props} html={line} />)
      expect(container.querySelector('a[href]')).toBeNull()
      expect(Array.from(container.querySelectorAll('span.mealie-recipe')).map(s => s.textContent)).toEqual(['Salmon', 'Tacos'])
    })
  })

  it('touchcancel mid-swipe resets the offset', () => {
    const { container } = render(<MealItem {...props} onDelete={vi.fn()} html="Tacos" />)
    const row = container.querySelector('.group') as HTMLElement
    fireEvent.touchStart(row, { touches: [{ clientX: 200, clientY: 10 }] })
    fireEvent.touchMove(row, { touches: [{ clientX: 120, clientY: 10 }] })
    expect(row.style.transform).toContain('translateX')
    fireEvent.touchCancel(row)
    expect(row.style.transform).toBe('')
  })
})

describe('MealItem recipe app link', () => {
  const props = { itemized: false, onToggle: vi.fn(), onTextClick: vi.fn(), showHeader: false, showItemizedColumn: false }

  it('adds Open in <app> beside Open in Mealie, in the same tab', () => {
    render(<MealItem {...props} html={linkHtml(tacos, 'https://m.example')} appName="Meshi" appUrls={{ d4: 'meshi://recipe/tacos' }} />)
    fireEvent.click(screen.getByRole('button', { name: 'Recipe link' }))
    expect(screen.getByRole('menuitem', { name: /^Open .+ in Mealie$/ })).toBeInTheDocument()
    const app = screen.getByRole('menuitem', { name: /^Open .+ in Meshi$/ })
    expect(app).toHaveAttribute('href', 'meshi://recipe/tacos')
    expect(app).not.toHaveAttribute('target')
  })

  it('omits the app link without a name, a URL, or for a missing recipe', () => {
    const { rerender } = render(<MealItem {...props} html={linkHtml(tacos, '')} appUrls={{ d4: 'meshi://recipe/tacos' }} />)
    fireEvent.click(screen.getByRole('button', { name: 'Recipe link' }))
    expect(screen.queryByRole('menuitem', { name: /Open in (?!Mealie)/ })).toBeNull()
    rerender(<MealItem {...props} html={linkHtml(tacos, '')} appName="Meshi" appUrls={{}} />)
    expect(screen.queryByRole('menuitem', { name: /^Open .+ in Meshi$/ })).toBeNull()
    rerender(<MealItem {...props} html={linkHtml(tacos, '')} appName="Meshi" appUrls={{ d4: 'meshi://recipe/tacos' }} missingRecipeIds={['d4']} />)
    expect(screen.queryByRole('menuitem', { name: /^Open .+ in Meshi$/ })).toBeNull()
  })
})

describe('MealItem recipe menu layout', () => {
  const props = { itemized: false, onToggle: vi.fn(), onTextClick: vi.fn(), showHeader: false, showItemizedColumn: false }

  it('shows a single recipe as its name and one row of short buttons', () => {
    render(<MealItem {...props} html={linkHtml(tacos, 'https://m.example')} appName="Meshi" appUrls={{ d4: 'meshi://recipe/tacos' }} onUnlinkRecipe={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: 'Recipe link' }))
    const group = screen.getByRole('group', { name: 'Tacos' })
    expect(group).toHaveTextContent('Tacos')
    expect(within(group).getByRole('menuitem', { name: 'Open Tacos in Mealie' })).toHaveTextContent(/^Mealie$/)
    expect(within(group).getByRole('menuitem', { name: 'Open Tacos in Meshi' })).toHaveTextContent(/^Meshi$/)
    expect(within(group).getByRole('menuitem', { name: 'Unlink Tacos' })).toHaveTextContent('')
  })
})
