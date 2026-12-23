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

// nodes are the caret's line (siblings). Caret in a link: that link is the target.
// Otherwise the text after the line's last link, minus a leading separator; a line
// without links is targeted whole. Text inside a node that also holds a link is not
// part of the trailing segment.
export function recipeTarget(nodes: Node[], caret: Node | null): RecipeTarget | null {
  if (nodes.length === 0) return null;
  const linkedIds = lineRecipeIds(nodesHtml(nodes));
  const anchor = caretAnchor(nodes, caret);
  if (anchor) {
    return { query: anchor.textContent ?? '', linkedIds, apply: f => replaceNodes([anchor], f) };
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
      if (separator) f.prepend(document.createTextNode(separator));
      if (rest.length) return replaceNodes(rest, f);
      const lastChild = f.lastChild;
      nodes[last].parentNode!.insertBefore(f, nodes[last].nextSibling);
      return lastChild;
    },
  };
}
