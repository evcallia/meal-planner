import { describe, it, expect, vi, beforeEach } from 'vitest';
import { uploadRecipeImport, listRecipeImports, retryRecipeImport, ApiError } from '../client';

const fetchMock = vi.fn();

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});

const json = (status: number, body: unknown) => ({
  ok: status >= 200 && status < 300,
  status,
  type: 'basic',
  headers: new Headers({ 'content-type': 'application/json' }),
  json: () => Promise.resolve(body),
});

describe('recipe import client', () => {
  it('uploads multipart images in order without a manual Content-Type', async () => {
    fetchMock.mockResolvedValue(json(202, { id: 'abc' }));
    const result = await uploadRecipeImport([new Blob(['1']), new Blob(['2'])], 'My Book');
    expect(result).toEqual({ id: 'abc' });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('/api/recipe-imports');
    expect(init.method).toBe('POST');
    expect(init.headers['Content-Type']).toBeUndefined();
    const body = init.body as FormData;
    expect(body.getAll('images')).toHaveLength(2);
    expect(body.get('book')).toBe('My Book');
  });

  it('omits book when empty', async () => {
    fetchMock.mockResolvedValue(json(202, { id: 'abc' }));
    await uploadRecipeImport([new Blob(['1'])], '');
    expect((fetchMock.mock.calls[0][1].body as FormData).has('book')).toBe(false);
  });

  it('throws ApiError with the server detail', async () => {
    fetchMock.mockResolvedValue(json(400, { detail: 'Too many images' }));
    await expect(uploadRecipeImport([new Blob(['1'])], '')).rejects.toMatchObject({
      status: 400,
      detail: 'Too many images',
    });
  });

  it('lists and retries', async () => {
    fetchMock.mockResolvedValueOnce(json(200, [{ id: 'a' }]));
    expect(await listRecipeImports()).toEqual([{ id: 'a' }]);
    expect(fetchMock.mock.calls[0][0]).toBe('/api/recipe-imports');
    fetchMock.mockResolvedValueOnce({ ...json(204, null), headers: new Headers() });
    await retryRecipeImport('a');
    expect(fetchMock.mock.calls[1][0]).toBe('/api/recipe-imports/a/retry');
    expect(fetchMock.mock.calls[1][1].method).toBe('POST');
  });

  it('exposes 404 as ApiError status', async () => {
    fetchMock.mockResolvedValue(json(404, {}));
    await expect(listRecipeImports()).rejects.toBeInstanceOf(ApiError);
  });
});
