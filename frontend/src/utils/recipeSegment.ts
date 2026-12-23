import { lineRecipeIds, splitSeparator } from './mealieLink';

// The part of an editor line a picked suggestion replaces, and the text it is matched on.
export interface RecipeTarget {
  query: string;
  // Recipes already linked on the line.
  linkedIds: string[];
  // Puts the link fragment in place; returns the node the caret should follow.
  apply: (fragment: DocumentFragment) => Node | null;
}

const isRecipeAnchor = (n: Node): n is Element =>
  n.nodeName === 'A' && (n as Element).classList.contains('mealie-recipe');

function hasRecipeAnchor(n: Node): boolean {
  if (n.nodeType !== Node.ELEMENT_NODE) return false;
  return isRecipeAnchor(n) || (n as Element).querySelector('a.mealie-recipe') !== null;
}

export function nodesHtml(nodes: Node[]): string {
  const holder = document.createElement('div');
  nodes.forEach(n => holder.appendChild(n.cloneNode(true)));
  return holder.innerHTML;
}

const textOf = (nodes: Node[]) => nodes.map(n => n.textContent ?? '').join('');

// The recipe anchor holding the caret, if it is on this line.
function caretAnchor(nodes: Node[], caret: Node | null): Element | null {
  for (let n = caret; n; n = n.parentNode) {
    if (isRecipeAnchor(n)) return n;
    if (nodes.includes(n)) return null;
  }
  return null;
}

function replaceNodes(old: Node[], fragment: DocumentFragment): Node | null {
  const last = fragment.lastChild;
  old[0].parentNode!.insertBefore(fragment, old[0]);
  old.forEach(n => n.parentNode?.removeChild(n));
  return last;
}

function insertAfter(node: Node, separator: string, fragment: DocumentFragment): Node | null {
  if (separator) fragment.prepend(document.createTextNode(separator));
  const last = fragment.lastChild;
  node.parentNode!.insertBefore(fragment, node.nextSibling);
  return last;
}

// Text typed into a link past its recipe's name and a separator ("Salmon + ri"):
// the length of the name part and the spilled separator/query. Whitespace alone
// is not a separator here, so "Tacos al pastor" is a retyped link.
function spill(text: string, name: string | undefined): { keep: number; separator: string; query: string } | null {
  if (!name || !text.toLowerCase().startsWith(name.toLowerCase())) return null;
  const { separator, query } = splitSeparator(text.slice(name.length));
  if (!separator.trim() || !query) return null;
  return { keep: name.length, separator, query };
}

// nodes are the caret's line (siblings). Caret in a link: that link is the target,
// unless text spilled into it (see spill). Otherwise the text after the line's last
// link, minus a leading separator; a line without links is targeted whole. Text
// inside a node that also holds a link is not part of the trailing segment.
export function recipeTarget(
  nodes: Node[], caret: Node | null, recipeName?: (id: string) => string | undefined,
): RecipeTarget | null {
  if (nodes.length === 0) return null;
  const linkedIds = lineRecipeIds(nodesHtml(nodes));
  const anchor = caretAnchor(nodes, caret);
  if (anchor) {
    const text = anchor.textContent ?? '';
    const id = lineRecipeIds(anchor.outerHTML)[0];
    const spilled = spill(text, id ? recipeName?.(id) : undefined);
    if (spilled) {
      return {
        query: spilled.query,
        linkedIds,
        apply: f => {
          anchor.textContent = text.slice(0, spilled.keep);
          return insertAfter(anchor, spilled.separator, f);
        },
      };
    }
    return { query: text, linkedIds, apply: f => replaceNodes([anchor], f) };
  }
  let last = -1;
  nodes.forEach((n, i) => { if (hasRecipeAnchor(n)) last = i; });
  if (last < 0) {
    return { query: textOf(nodes), linkedIds, apply: f => replaceNodes(nodes, f) };
  }
  const rest = nodes.slice(last + 1);
  const { separator, query } = splitSeparator(textOf(rest));
  return {
    query,
    linkedIds,
    apply: f => {
      if (!rest.length) return insertAfter(nodes[last], separator, f);
      if (separator) f.prepend(document.createTextNode(separator));
      return replaceNodes(rest, f);
    },
  };
}

// Collapsed caret at the end of a recipe link moves to just after it (into a new
// text node if needed), so typed text does not extend the link.
export function moveCaretOutOfLinkEnd(editor: HTMLElement): void {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) return;
  const range = sel.getRangeAt(0);
  if (range.collapsed === false) return;
  const { startContainer: container, startOffset: offset } = range;
  if (!editor.contains(container)) return;
  let anchor: Node | null = container;
  while (anchor && anchor !== editor && !isRecipeAnchor(anchor)) anchor = anchor.parentNode;
  if (!anchor || anchor === editor) return;

  const after = container.nodeType === Node.TEXT_NODE
    ? (container as Text).data.slice(offset)
    : Array.from(container.childNodes).slice(offset).map(n => n.textContent ?? '').join('');
  if (after) return;
  for (let n: Node = container; n !== anchor; n = n.parentNode!) {
    for (let sib = n.nextSibling; sib; sib = sib.nextSibling) if (sib.textContent) return;
  }

  let next = anchor.nextSibling;
  if (!next || next.nodeType !== Node.TEXT_NODE) {
    next = document.createTextNode('');
    anchor.parentNode!.insertBefore(next, anchor.nextSibling);
  }
  const moved = document.createRange();
  moved.setStart(next, 0);
  moved.collapse(true);
  sel.removeAllRanges();
  sel.addRange(moved);
}
