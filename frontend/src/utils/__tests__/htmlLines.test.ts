import { describe, it, expect } from 'vitest'
import { splitHtmlLines, joinHtmlLines } from '../htmlLines'

describe('splitHtmlLines', () => {
  it('splits on block breaks and drops blank lines', () => {
    expect(splitHtmlLines('Tacos<div>Soup</div><div><br></div><p>Salad</p>')).toEqual(['Tacos', 'Soup', 'Salad'])
  })

  it('treats \\r\\n and \\r as line breaks', () => {
    expect(splitHtmlLines('Tacos\r\nSoup\rSalad')).toEqual(['Tacos', 'Soup', 'Salad'])
  })
})

describe('joinHtmlLines', () => {
  it('keeps the first line bare and wraps the rest', () => {
    expect(joinHtmlLines(['A', 'B'])).toBe('A<div>B</div>')
    expect(joinHtmlLines([])).toBe('')
  })
})
