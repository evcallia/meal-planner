import { vi } from 'vitest'

// The global setup stubs Range and getSelection with no-ops; this stands in a
// collapsed caret that tracks startContainer/startOffset, which is all the editor reads.
interface FakeRange {
  startContainer: Node
  startOffset: number
  setStart(node: Node, offset: number): void
  setStartAfter(node: Node): void
  selectNodeContents(node: Node): void
  collapse(toStart?: boolean): void
}

function makeRange(): FakeRange {
  return {
    startContainer: document.body,
    startOffset: 0,
    setStart(node, offset) { this.startContainer = node; this.startOffset = offset },
    setStartAfter(node) {
      const parent = node.parentNode!
      this.startContainer = parent
      this.startOffset = Array.prototype.indexOf.call(parent.childNodes, node) + 1
    },
    selectNodeContents(node) { this.startContainer = node; this.startOffset = node.childNodes.length },
    collapse() {},
  }
}

export function installFakeSelection() {
  let current: FakeRange | null = null
  const selection = {
    get rangeCount() { return current ? 1 : 0 },
    getRangeAt: () => current!,
    removeAllRanges: () => { current = null },
    addRange: (r: FakeRange) => { current = r },
    toString: () => '',
  }
  vi.spyOn(window, 'getSelection').mockImplementation(() => selection as unknown as Selection)
  vi.spyOn(document, 'createRange').mockImplementation(() => makeRange() as unknown as Range)
  return {
    caretAt(node: Node, offset: number) {
      const r = makeRange()
      r.setStart(node, offset)
      current = r
    },
    get range() { return current },
  }
}
