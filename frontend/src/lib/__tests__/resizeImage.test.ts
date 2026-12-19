import { describe, it, expect, vi, afterEach } from 'vitest';
import { resizeToJpeg } from '../resizeImage';

const close = vi.fn();
let drawn: { w: number; h: number } | null = null;
let created: { w: number; h: number } | null = null;

class FakeOffscreenCanvas {
  constructor(public width: number, public height: number) {
    created = { w: width, h: height };
  }
  getContext() {
    return { drawImage: (_b: unknown, _x: number, _y: number, w: number, h: number) => { drawn = { w, h }; } };
  }
  convertToBlob = vi.fn(async (opts: { type: string; quality: number }) => new Blob(['x'], { type: opts.type }));
}

function stubBitmap(width: number, height: number) {
  const createImageBitmap = vi.fn(async () => ({ width, height, close }));
  vi.stubGlobal('createImageBitmap', createImageBitmap);
  vi.stubGlobal('OffscreenCanvas', FakeOffscreenCanvas);
  return createImageBitmap;
}

afterEach(() => {
  vi.unstubAllGlobals();
  drawn = null;
  created = null;
  close.mockClear();
});

describe('resizeToJpeg', () => {
  it('scales a large source so the long side is 2048', async () => {
    const cib = stubBitmap(4032, 3024);
    const blob = await resizeToJpeg(new File(['a'], 'a.heic'));
    expect(blob.type).toBe('image/jpeg');
    expect(created).toEqual({ w: 2048, h: 1536 });
    expect(drawn).toEqual({ w: 2048, h: 1536 });
    expect(cib).toHaveBeenCalledWith(expect.any(File), { imageOrientation: 'from-image' });
    expect(close).toHaveBeenCalled();
  });

  it('never upscales a small source', async () => {
    stubBitmap(800, 600);
    const blob = await resizeToJpeg(new File(['a'], 'a.jpg'));
    expect(blob.type).toBe('image/jpeg');
    expect(created).toEqual({ w: 800, h: 600 });
  });

  it('scales a portrait source by its height', async () => {
    stubBitmap(3024, 4032);
    await resizeToJpeg(new File(['a'], 'a.jpg'));
    expect(created).toEqual({ w: 1536, h: 2048 });
  });

  it('falls back to a canvas element without OffscreenCanvas', async () => {
    vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ width: 1000, height: 500, close })));
    vi.stubGlobal('OffscreenCanvas', undefined);
    const toBlob = vi.fn((cb: (b: Blob) => void, type: string) => cb(new Blob(['x'], { type })));
    const ctx = { drawImage: vi.fn() };
    const el = { width: 0, height: 0, getContext: () => ctx, toBlob };
    const spy = vi.spyOn(document, 'createElement').mockReturnValue(el as unknown as HTMLElement);
    const blob = await resizeToJpeg(new File(['a'], 'a.jpg'));
    spy.mockRestore();
    expect(blob.type).toBe('image/jpeg');
    expect(el.width).toBe(1000);
    expect(toBlob).toHaveBeenCalledWith(expect.any(Function), 'image/jpeg', 0.85);
  });
});
