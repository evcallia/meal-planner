interface Rect { left: number; right: number; top: number; bottom: number }
interface Size { width: number; height: number }

const GAP = 4;

// Fixed-position spot for a menu: right-aligned under its anchor, shifted to
// stay `margin` inside both viewport edges, and flipped above the anchor when
// it would run off the bottom.
export function placeMenu(anchor: Rect, menu: Size, viewport: Size, margin = 8): { left: number; top: number } {
  const maxLeft = viewport.width - menu.width - margin;
  const left = Math.max(margin, Math.min(anchor.right - menu.width, maxLeft));
  const below = anchor.bottom + GAP;
  const above = anchor.top - GAP - menu.height;
  let top = below;
  if (below + menu.height > viewport.height - margin) {
    top = above >= margin ? above : Math.max(margin, viewport.height - menu.height - margin);
  }
  return { left, top };
}
