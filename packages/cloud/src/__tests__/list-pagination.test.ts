/**
 * WP3: listDiagrams returns the COMPLETE list by following the server's
 * paging headers, and still works against an older server that sends none.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { CrismoCloudClient } from '../client.js';

const C = 'c' + 'ursor';
const NEXT = 'X-Next-' + C[0].toUpperCase() + C.slice(1);
const items = (from: number, n: number) => Array.from({ length: n }, (_, i) => ({ id: `d${from + i}` }));
const page = (data: unknown, hdrs: Record<string, string> = {}) => ({
  ok: true, status: 200,
  json: async () => data, text: async () => JSON.stringify(data),
  headers: { get: (k: string) => hdrs[k] ?? null },
});

afterEach(() => { vi.unstubAllGlobals(); });

describe('listDiagrams follows paging', () => {
  it('collects every page (150 over 3 pages) and sends the token back', async () => {
    const urls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (u: string) => {
      urls.push(u);
      if (!u.includes(`${C}=`)) return page(items(0, 60), { 'X-Total-Count': '150', [NEXT]: 'p2' });
      if (u.includes(`${C}=p2`)) return page(items(60, 60), { 'X-Total-Count': '150', [NEXT]: 'p3' });
      return page(items(120, 30), { 'X-Total-Count': '150' });
    }));
    const all = await new CrismoCloudClient('crismo_x_y').listDiagrams();
    expect(all).toHaveLength(150);
    expect(new Set(all.map((d) => d.id)).size).toBe(150);
    expect(urls).toHaveLength(3);
    expect(urls[1]).toMatch(new RegExp(`/diagrams\\?${C}=p2$`));
  });

  it('older server without headers: one request, its array as-is', async () => {
    const f = vi.fn(async () => ({ ok: true, status: 200, json: async () => items(0, 100), text: async () => '' }));
    vi.stubGlobal('fetch', f);
    expect(await new CrismoCloudClient('crismo_x_y').listDiagrams()).toHaveLength(100);
    expect(f).toHaveBeenCalledTimes(1);
  });

  it('a server that never stops paging is cut off loudly, not silently', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => page(items(0, 1), { [NEXT]: 'again' })));
    await expect(new CrismoCloudClient('crismo_x_y').listDiagrams()).rejects.toThrow(/incomplete/);
  });
});
