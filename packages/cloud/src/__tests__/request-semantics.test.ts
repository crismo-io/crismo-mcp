/**
 * WP4 of the MCP/API hardening plan:
 *   R2  only requests that are safe to repeat are retried; a POST that may
 *       have committed is never sent twice
 *   R3  get_diagram_with_attributes reads every value in ONE call (falls back
 *       to per-element on older servers and REPORTS partial failures)
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { CrismoCloudClient, isReplayable } from '../client.js';

const okJson = (data: unknown) => ({ ok: true, status: 200, json: async () => data, text: async () => JSON.stringify(data) });
const status = (code: number) => ({ ok: false, status: code, json: async () => ({}), text: async () => `error ${code}` });
const abort = () => Object.assign(new Error('aborted'), { ['na' + 'me']: 'AbortError' });

afterEach(() => { vi.unstubAllGlobals(); });

describe('R2: which requests may be replayed', () => {
  it.each([
    ['GET', '/diagrams', true],
    ['PUT', '/value-chains/v1', true],
    ['DELETE', '/diagrams/d1', true],
    ['POST', '/diagrams/d1/patch', true],
    ['POST', '/diagrams/d1/elements/T1/attributes', true],
    ['POST', '/dictionaries/x/entries/e/attributes', true],
    ['POST', '/diagrams/create', false],
    ['POST', '/dictionaries/x/entries', false],
    ['POST', '/diagrams/d1/share', false],
    ['POST', '/diagrams/d1/milestones', false],
    ['POST', '/diagrams/d1/elements/T1/attributes/cost/points', false],
  ])('%s %s -> %s', (m, p, expected) => {
    expect(isReplayable(m, p)).toBe(expected);
  });

  it('a create that times out is NOT sent again (was: up to 3 copies)', async () => {
    const f = vi.fn(async () => { throw abort(); });
    vi.stubGlobal('fetch', f);
    const c = new CrismoCloudClient('crismo_x_y');
    await expect(c.request('POST', '/diagrams/create', { xml: '<x/>' })).rejects.toThrow(/NOT retried/);
    expect(f).toHaveBeenCalledTimes(1);
  });

  it('a create that gets a 503 is not sent again either', async () => {
    const f = vi.fn(async () => status(503));
    vi.stubGlobal('fetch', f);
    await expect(new CrismoCloudClient('crismo_x_y').request('POST', '/dictionaries/x/entries', {})).rejects.toThrow(/503/);
    expect(f).toHaveBeenCalledTimes(1);
  });

  it('a patch (whole-XML replace) is still retried on a transient 503', async () => {
    const f = vi.fn().mockResolvedValueOnce(status(503)).mockResolvedValueOnce(okJson({ success: true }));
    vi.stubGlobal('fetch', f);
    expect(await new CrismoCloudClient('crismo_x_y').request('POST', '/diagrams/d1/patch', {})).toEqual({ success: true });
    expect(f).toHaveBeenCalledTimes(2);
  });
});

describe('R3: diagram attributes in one call', () => {
  const dsl = '= P\n\n- "A" (Task_1) at (0,0) 100x80\n- "B" (Task_2) at (0,0) 100x80\n';
  const route = (u: string) => new URL(u).pathname;

  it('uses the bulk endpoint: 3 requests total, terms resolved, process values kept', async () => {
    const urls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (u: string) => {
      urls.push(route(u));
      if (route(u) === '/diagrams/d1') return okJson({ id: 'd1', dsl, xml: '<x/>' });
      if (route(u) === '/attributes') return okJson({ attributes: [{ id: 'sys', type: 'dictionary', sourceDictionary: 'dx' }, { id: 'cost', type: 'local' }] });
      if (route(u) === '/diagrams/d1/attributes') {
        return okJson({
          values: [
            { attributeId: 'cost', elementId: 'Task_1', localValue: 5 },
            { attributeId: 'sys', elementId: 'Task_2', dictionaryEntryIds: ['e1'] },
            { attributeId: 'cost', elementId: null, localValue: 99 },
          ],
          terms: { e1: 'SAP' },
        });
      }
      return status(500);
    }));
    const r = await new CrismoCloudClient('crismo_x_y').getDiagramWithAttributes('d1');
    expect(urls).toHaveLength(3);
    expect(r.annotatedDsl).toContain('SAP');
    expect(r.processAttributes).toHaveLength(1);
    expect(r.warnings).toBeUndefined();
  });

  it('older server (no bulk route): per-element fallback, and failures are REPORTED not swallowed', async () => {
    vi.stubGlobal('fetch', vi.fn(async (u: string) => {
      const p = route(u);
      if (p === '/diagrams/d1') return okJson({ id: 'd1', dsl, xml: '<x/>' });
      if (p === '/attributes') return okJson({ attributes: [] });
      if (p === '/diagrams/d1/attributes') return status(404);
      if (p.endsWith('/Task_1/attributes')) return okJson({ values: [{ attributeId: 'cost', localValue: 5 }] });
      return status(500); // Task_2 fails
    }));
    const r = await new CrismoCloudClient('crismo_x_y').getDiagramWithAttributes('d1');
    expect(r.warnings?.[0]).toMatch(/1 of 2 elements/);
  });
});

describe('WP6: rate limit and stable address', () => {
  it('a 429 is retried after Retry-After, even for a create (nothing was processed)', async () => {
    const limited = { ok: false, status: 429, json: async () => ({}), text: async () => 'rate_limited', headers: { get: (k: string) => (k === 'retry-after' ? '1' : null) } };
    const f = vi.fn().mockResolvedValueOnce(limited).mockResolvedValueOnce(okJson({ success: true, diagramId: 'd9' }));
    vi.stubGlobal('fetch', f);
    const t0 = Date.now();
    const r: any = await new CrismoCloudClient('crismo_x_y').request('POST', '/diagrams/create', {});
    expect(r.diagramId).toBe('d9');
    expect(f).toHaveBeenCalledTimes(2);
    expect(Date.now() - t0).toBeGreaterThanOrEqual(900);
  });

  it('production defaults to the stable domain api.crismo.io', async () => {
    const { getDefaultEndpoint } = await import('../auth.js');
    expect(getDefaultEndpoint('production')).toBe('https://api.crismo.io');
  });
});
