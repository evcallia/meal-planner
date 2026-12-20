import { describe, it, expect } from 'vitest';
import { placeMenu } from '../menuPosition';

const viewport = { width: 430, height: 900 };
const menu = { width: 160, height: 80 };
const anchor = (left: number, top = 100) => ({ left, right: left + 16, top, bottom: top + 16 });

describe('placeMenu', () => {
  it('right-aligns the menu under its anchor when it fits', () => {
    expect(placeMenu(anchor(284), menu, viewport)).toEqual({ left: 140, top: 120 });
  });

  it('shifts right instead of running off the left edge', () => {
    expect(placeMenu(anchor(4), menu, viewport).left).toBe(8);
    expect(placeMenu(anchor(100), menu, viewport).left).toBe(8);
  });

  it('shifts left instead of running off the right edge', () => {
    expect(placeMenu(anchor(420), menu, viewport).left).toBe(430 - 160 - 8);
  });

  it('keeps the left margin when the menu is wider than the viewport', () => {
    expect(placeMenu(anchor(100), { width: 500, height: 80 }, viewport).left).toBe(8);
  });

  it('flips above the anchor near the bottom, and clamps when neither side fits', () => {
    expect(placeMenu(anchor(284, 850), menu, viewport).top).toBe(850 - 4 - 80);
    expect(placeMenu(anchor(284, 40), { width: 160, height: 880 }, viewport).top).toBe(900 - 880 - 8);
  });
});
