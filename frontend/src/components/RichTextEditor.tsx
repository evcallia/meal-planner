import { useRef, useEffect, useCallback, useState } from 'react';
import { sanitizeHtml } from '../utils/sanitize';
import type { MealieRecipe } from '../api/client';
import { caretNode, linkEndGuard, recipeTarget } from '../utils/recipeSegment';
import { RecipeSuggestions } from './RecipeSuggestions';

interface RichTextEditorProps {
  value: string;
  onChange: (html: string) => void;
  onBlur: () => void;
  placeholder?: string;
  autoFocus?: boolean;
  // Recipes to offer for the caret's line; omitted means no suggestions.
  suggest?: (lineText: string) => MealieRecipe[];
  // Link HTML for a picked suggestion; it replaces the segment the query came from.
  linkRecipe?: (recipe: MealieRecipe) => string;
  // Synced name of a linked recipe, to tell text typed into its link from a retype.
  recipeName?: (id: string) => string | undefined;
  // Recipe links styled as plain text; they are kept in the HTML.
  plainRecipeLinks?: boolean;
}

const BLOCK_TAGS = new Set(['DIV', 'P']);
const isLineBreak = (n: Node) => n.nodeName === 'BR' || BLOCK_TAGS.has(n.nodeName);

// Sibling nodes forming the caret's line: bounded by <br> or a block, inside the
// nearest block (or the editor itself for text before the first block).
function caretLineNodes(editor: HTMLElement): Node[] {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) return [];
  const range = sel.getRangeAt(0);
  if (!editor.contains(range.startContainer)) return [];

  let container: Node = range.startContainer;
  while (container !== editor && !BLOCK_TAGS.has(container.nodeName)) {
    container = container.parentNode!;
  }
  let child: Node | null;
  if (range.startContainer === container) {
    const before = container.childNodes[range.startOffset - 1];
    child = before && !isLineBreak(before) ? before : container.childNodes[range.startOffset] ?? null;
  } else {
    child = range.startContainer;
    while (child.parentNode !== container) child = child.parentNode!;
  }
  if (!child || isLineBreak(child)) return [];

  let first = child;
  while (first.previousSibling && !isLineBreak(first.previousSibling)) first = first.previousSibling;
  const nodes: Node[] = [];
  for (let n: Node | null = first; n && !isLineBreak(n); n = n.nextSibling) nodes.push(n);
  return nodes;
}

export function RichTextEditor({ value, onChange, onBlur, placeholder, autoFocus = false, suggest, linkRecipe, recipeName, plainRecipeLinks = false }: RichTextEditorProps) {
  const editorRef = useRef<HTMLDivElement>(null);
  const isComposing = useRef(false);
  const isUserEditing = useRef(false);
  const initialMount = useRef(true);
  const [matches, setMatches] = useState<MealieRecipe[]>([]);
  const [active, setActive] = useState(-1);
  // Line nodes and caret the open suggestions were computed for; used if the selection is gone at pick time.
  const lineNodesRef = useRef<Node[]>([]);
  const caretRef = useRef<Node | null>(null);

  const closeSuggestions = useCallback(() => {
    setMatches(m => (m.length ? [] : m));
    setActive(-1);
    lineNodesRef.current = [];
    caretRef.current = null;
  }, []);

  const updateSuggestions = useCallback(() => {
    const editor = editorRef.current;
    if (!suggest || !linkRecipe || !editor) {
      closeSuggestions();
      return;
    }
    const nodes = caretLineNodes(editor);
    const caret = caretNode(editor);
    const target = recipeTarget(nodes, caret, recipeName);
    const found = target ? suggest(target.query).filter(r => !target.linkedIds.includes(r.id)) : [];
    lineNodesRef.current = found.length ? nodes : [];
    caretRef.current = found.length ? caret : null;
    setMatches(found);
    setActive(-1);
  }, [suggest, linkRecipe, recipeName, closeSuggestions]);

  const pickRecipe = useCallback((recipe: MealieRecipe) => {
    const editor = editorRef.current;
    if (!editor || !linkRecipe) return;
    let nodes = caretLineNodes(editor);
    let caret = caretNode(editor);
    if (nodes.length === 0) {
      nodes = lineNodesRef.current.filter(n => n.isConnected && editor.contains(n));
      caret = caretRef.current;
    }
    closeSuggestions();
    const target = recipeTarget(nodes, caret, recipeName);
    if (!target) return;

    const tpl = document.createElement('template');
    tpl.innerHTML = sanitizeHtml(linkRecipe(recipe));
    const inserted = target.apply(tpl.content);

    // Caret goes after the link so further typing doesn't extend it.
    if (inserted) {
      const range = document.createRange();
      range.setStartAfter(inserted);
      range.collapse(true);
      const sel = window.getSelection();
      sel?.removeAllRanges();
      sel?.addRange(range);
    }
    isUserEditing.current = true;
    onChange(editor.innerHTML);
  }, [linkRecipe, recipeName, onChange, closeSuggestions]);

  // Native listeners: React's onBeforeInput is not the native beforeinput event.
  useEffect(() => {
    const editor = editorRef.current;
    if (!editor) return;
    const keepOut = linkEndGuard(editor);
    editor.addEventListener('beforeinput', keepOut);
    editor.addEventListener('compositionstart', keepOut);
    editor.addEventListener('compositionend', keepOut);
    return () => {
      editor.removeEventListener('beforeinput', keepOut);
      editor.removeEventListener('compositionstart', keepOut);
      editor.removeEventListener('compositionend', keepOut);
    };
  }, []);

  // Set initial content and handle auto-focus
  useEffect(() => {
    if (editorRef.current) {
      // Only update innerHTML if:
      // 1. It's the initial mount, OR
      // 2. The editor doesn't have focus (external update), OR  
      // 3. The user isn't actively editing
      const shouldUpdateContent = initialMount.current || 
        document.activeElement !== editorRef.current || 
        !isUserEditing.current;
        
      if (shouldUpdateContent && editorRef.current.innerHTML !== value) {
        editorRef.current.innerHTML = sanitizeHtml(value);
      }
      
      // Auto-focus if requested (only on initial mount)
      if (autoFocus && initialMount.current) {
        // Focus immediately to transfer focus from any proxy element,
        // keeping the mobile keyboard open.
        editorRef.current.focus();

        // Move cursor to end of content
        const range = document.createRange();
        const selection = window.getSelection();
        range.selectNodeContents(editorRef.current);
        range.collapse(false); // Collapse to end
        selection?.removeAllRanges();
        selection?.addRange(range);
      }
      
      initialMount.current = false;
    }
  }, [value, autoFocus]);

  const handleInput = useCallback(() => {
    if (isComposing.current) return;
    if (editorRef.current) {
      isUserEditing.current = true;
      onChange(editorRef.current.innerHTML);
      updateSuggestions();
    }
  }, [onChange, updateSuggestions]);

  const handleFocus = useCallback(() => {
    isUserEditing.current = true;
  }, []);

  const handleBlur = useCallback(() => {
    isUserEditing.current = false;
    closeSuggestions();
    onBlur();
  }, [onBlur, closeSuggestions]);

  const handleKeyDown = useCallback((e: React.KeyboardEvent) => {
    // keyCode 229: Safari's IME-confirm keydown, which reports isComposing false.
    const composing = e.nativeEvent.isComposing || e.keyCode === 229 || isComposing.current;
    if (matches.length > 0 && !composing) {
      // ArrowUp with nothing highlighted moves the caret, so it closes the list below.
      if (e.key === 'ArrowDown' || (e.key === 'ArrowUp' && active >= 0)) {
        e.preventDefault();
        const step = e.key === 'ArrowDown' ? 1 : -1;
        setActive(a => Math.min(Math.max(a + step, -1), matches.length - 1));
        return;
      }
      // Enter with nothing highlighted falls through to the normal newline.
      if (e.key === 'Enter' && active >= 0) {
        e.preventDefault();
        pickRecipe(matches[active]);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        closeSuggestions();
        return;
      }
      if (['ArrowUp', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown', 'Enter', 'Tab'].includes(e.key)) {
        closeSuggestions();
      }
    }
    // Cmd/Ctrl + B for bold
    if ((e.metaKey || e.ctrlKey) && e.key === 'b') {
      e.preventDefault();
      document.execCommand('bold', false);
      handleInput();
    }
  }, [handleInput, matches, active, pickRecipe, closeSuggestions]);

  const handlePaste = useCallback(() => {
    // Allow paste with formatting (links, bold, etc.)
    // The browser handles this automatically with contenteditable
    // We just need to clean up any unwanted styles after paste
    setTimeout(() => {
      if (editorRef.current) {
        // Remove any inline styles but keep structural formatting and links
        const html = editorRef.current.innerHTML;
        
        // More conservative cleanup: only remove style attributes and font tags
        // Keep spans that might be part of links or other important formatting
        const cleaned = html
          .replace(/ style="[^"]*"/gi, '')
          .replace(/<font[^>]*>/gi, '')
          .replace(/<\/font>/gi, '')
          // Only remove empty spans, not all spans (some might be needed for links)
          .replace(/<span[^>]*><\/span>/gi, '')
          // Remove spans that only have style attributes (now removed) and no other attributes
          .replace(/<span>\s*<\/span>/gi, '');

        if (cleaned !== html) {
          const selection = window.getSelection();
          const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
          editorRef.current.innerHTML = cleaned;
          // Try to restore cursor position
          if (range && selection) {
            try {
              selection.removeAllRanges();
              selection.addRange(range);
            } catch {
              // If range restoration fails, move cursor to end
              const newRange = document.createRange();
              newRange.selectNodeContents(editorRef.current);
              newRange.collapse(false);
              selection.removeAllRanges();
              selection.addRange(newRange);
            }
          }
        }
        onChange(editorRef.current.innerHTML);
      }
    }, 0);
  }, [onChange]);

  const applyBold = useCallback(() => {
    document.execCommand('bold', false);
    editorRef.current?.focus();
    handleInput();
  }, [handleInput]);

  return (
    <div className="relative">
      {/* Toolbar */}
      <div className="flex items-center gap-1 mb-2 pb-2 border-b border-gray-200 dark:border-gray-600">
        <button
          type="button"
          onMouseDown={(e) => {
            e.preventDefault(); // Prevent losing selection
            applyBold();
          }}
          className="p-1.5 rounded-sm hover:bg-gray-100 dark:hover:bg-gray-700 text-gray-600 dark:text-gray-300 font-bold text-sm"
          title="Bold (Cmd+B)"
        >
          B
        </button>
        <span className="text-xs text-gray-400 dark:text-gray-500 ml-2">
          Tip: Paste links directly, or select text and press Cmd+B
        </span>
      </div>

      {/* Editor */}
      <div
        ref={editorRef}
        contentEditable
        onInput={handleInput}
        onKeyDown={handleKeyDown}
        onPaste={handlePaste}
        onFocus={handleFocus}
        onBlur={handleBlur}
        onMouseUp={matches.length > 0 ? closeSuggestions : undefined}
        onCompositionStart={() => { isComposing.current = true; }}
        onCompositionEnd={() => {
          isComposing.current = false;
          handleInput();
        }}
        data-placeholder={placeholder}
        className={`min-h-[80px] outline-hidden text-gray-800 dark:text-gray-200
          [&_a]:text-blue-600 dark:[&_a]:text-blue-400 [&_a]:underline [&_a.mealie-recipe]:[-webkit-touch-callout:none]
          ${plainRecipeLinks ? '[&_a.mealie-recipe]:text-inherit dark:[&_a.mealie-recipe]:text-inherit [&_a.mealie-recipe]:no-underline' : ''}
          empty:before:content-[attr(data-placeholder)] empty:before:text-gray-400 dark:empty:before:text-gray-500 empty:before:italic`}
      />
      {matches.length > 0 && editorRef.current && (
        <RecipeSuggestions recipes={matches} active={active} onPick={pickRecipe} anchor={editorRef.current} />
      )}
    </div>
  );
}
