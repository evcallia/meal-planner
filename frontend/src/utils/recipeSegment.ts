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

// No lookbehind: older iOS Safari rejects it when the module loads.
const SEPARATOR_TOKEN = /([+,&/])|(^|[^\p{L}\p{N}])(?:and|with)(?![\p{L}\p{N}])/giu;

// Index of the first separator starting at or after from, or -1.
function separatorFrom(text: string, from: number): number {
  const re = new RegExp(SEPARATOR_TOKEN);
  re.lastIndex = Math.max(0, from - 1);
  for (let m = re.exec(text); m; m = re.exec(text)) {
    const at = m[1] ? m.index : m.index + m[2].length;
    if (at >= from) return at;
    if (re.lastIndex === m.index) re.lastIndex++;
  }
  return -1;
}

function divergence(text: string, name: string): number {
  const a = text.toLowerCase();
  const b = name.toLowerCase();
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  return i;
}

function spillAt(text: string, keep: number): { keep: number; separator: string; query: string } | null {
  if (keep <= 0) return null;
  const { separator, query } = splitSeparator(text.slice(keep));
  if (!separator.trim() || !query) return null;
  return { keep, separator, query };
}

// Text typed into a link past a separator ("Salmon + ri"): kept length plus
// separator/query. Spaces alone don't split ("Tacos al pastor"). The separator must
// be at or past where the text departs from the synced name (no name: the first).
function spill(text: string, name: string | undefined) {
  if (name && text.toLowerCase().startsWith(name.toLowerCase())) return spillAt(text, name.length);
  const at = separatorFrom(text, name ? divergence(text, name) : 0);
  return at < 0 ? null : spillAt(text, text.slice(0, at).trimEnd().length);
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
  const anchor = caretLinkEnd(editor);
  if (!anchor) return;
  const sel = window.getSelection()!;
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

// beforeinput/composition handler for moveCaretOutOfLinkEnd. Skips deletions,
// undo/redo and composition updates, and an insert right after a deletion in the
// same link, so "Salmon" -> "Salmo" -> "Salmon" stays one link. A composition keeps
// that exemption until it ends.
export function linkEndGuard(editor: HTMLElement): (e: Event) => void {
  let deletedIn: Node | null = null;
  return (e: Event) => {
    if (e.type === 'compositionend') {
      deletedIn = null;
      return;
    }
    const type = (e as InputEvent).inputType ?? '';
    if (type.startsWith('delete')) {
      deletedIn = caretAnchor([], caretNode(editor));
      return;
    }
    if (type === 'insertCompositionText') return;
    if (e.type === 'compositionstart') {
      if (deletedIn && caretAnchor([], caretNode(editor)) === deletedIn) return;
      moveCaretOutOfLinkEnd(editor);
      return;
    }
    const afterDelete = deletedIn;
    deletedIn = null;
    if (type === 'historyUndo' || type === 'historyRedo') return;
    if (afterDelete && caretAnchor([], caretNode(editor)) === afterDelete) return;
    moveCaretOutOfLinkEnd(editor);
  };
}

export function caretNode(editor: HTMLElement): Node | null {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) return null;
  const node = sel.getRangeAt(0).startContainer;
  return editor.contains(node) ? node : null;
}

// The recipe anchor whose end the collapsed caret is at, if any.
function caretLinkEnd(editor: HTMLElement): Node | null {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) return null;
  const range = sel.getRangeAt(0);
  if (range.collapsed === false) return null;
  const { startContainer: container, startOffset: offset } = range;
  if (!editor.contains(container)) return null;
  let anchor: Node | null = container;
  while (anchor && anchor !== editor && !isRecipeAnchor(anchor)) anchor = anchor.parentNode;
  if (!anchor || anchor === editor) return null;

  const after = container.nodeType === Node.TEXT_NODE
    ? (container as Text).data.slice(offset)
    : Array.from(container.childNodes).slice(offset).map(n => n.textContent ?? '').join('');
  if (after) return null;
  for (let n: Node = container; n !== anchor; n = n.parentNode!) {
    for (let sib = n.nextSibling; sib; sib = sib.nextSibling) if (sib.textContent) return null;
  }

  return anchor;
}
