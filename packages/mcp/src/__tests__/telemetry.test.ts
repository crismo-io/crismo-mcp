/**
 * Error reporting contract for @crismo-io/mcp. The privacy guarantees in
 * telemetry.ts are only real if these stay green.
 */
import { describe, test, expect, beforeEach, afterEach, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import {
  telemetryEnabled, sanitize, classify, frames, tenantHash, toolErrorEvent,
  slowCallEvent, _setSender, flush, initTelemetry,
} from '../telemetry.js';
import { createServer } from '../server.js';

const KEY = 'crismo_Tnt0Test63XvXiZcVzyk_s3cr3tS3cr3tS3cr3t';
const XML = '<bpmn:definitions><bpmn:task id="Task_Payroll" name="Pay Alice 9000 EUR"/></bpmn:definitions>';

describe('switches', () => {
  test.each([
    [{}, true],
    [{ CRISMO_TELEMETRY: '0' }, false],
    [{ CRISMO_TELEMETRY: 'off' }, false],
    [{ DO_NOT_TRACK: '1' }, false],
    [{ CI: 'true' }, false],
    [{ VITEST: 'true' }, false],
    [{ CI: 'true', CRISMO_TELEMETRY: '1' }, true],
    [{ CRISMO_TELEMETRY: '1', DO_NOT_TRACK: '1' }, false],
  ])('%j -> %s', (env, on) => expect(telemetryEnabled(env as NodeJS.ProcessEnv)).toBe(on));

  test('the startup notice says how to turn it off', () => {
    const lines: string[] = [];
    initTelemetry({ env: {}, notice: (l) => lines.push(l) });
    expect(lines[0]).toMatch(/CRISMO_TELEMETRY=0/);
    _setSender(async () => true, false);
  });
});

describe('sanitising', () => {
  test('strips keys, XML, quoted labels, emails, paths, urls, ids', () => {
    const s = sanitize(`fail ${KEY} Bearer ${KEY} ${XML} "Pay Alice" bob@corp.example /Users/alice/work/x.bpmn C:\\Users\\bob\\a.txt https://api.example/x?k=1 bDICCgXs58BTaEFvCTlS`);
    expect(s).not.toMatch(/s3cr3t|Pay Alice|Task_Payroll|bob@corp|alice|Users|api\.example|bDICCgXs58BTaEFvCTlS/);
  });

  test('HTTP errors keep only the status, never the response body', () => {
    const c = classify(new Error(`Crismo Cloud API error (400): {"error":"bad","echo":"${XML}"}`));
    expect(c).toEqual({ kind: 'http', status: 400, message: 'Crismo Cloud API error (400)' });
  });

  test.each([
    ['Crismo Cloud API request timed out after 20000ms (3 attempts)', 'timeout'],
    ['No Crismo Cloud credentials found. Run "crismo auth profile add --key <key>"', 'credentials'],
    ['fetch failed', 'network'],
    ['something else', 'other'],
  ])('%s -> %s', (m, kind) => expect(classify(new Error(m)).kind).toBe(kind));

  test('stack frames carry file names only (no directories / usernames)', () => {
    const f = frames('Error: x\n    at run (/Users/alice/.npm/_npx/abc/node_modules/@crismo-io/mcp/dist/index.js:10:5)');
    expect(f[0].filename).toBe('index.js');
    expect(JSON.stringify(f)).not.toContain('alice');
  });

  test('tenant is a one-way hash', () => {
    const h = tenantHash(KEY)!;
    expect(h).toMatch(/^[0-9a-f]{12}$/);
    expect(h).not.toContain('UKiJ');
    expect(tenantHash('not-a-key')).toBeUndefined();
  });
});

describe('events', () => {
  const ctx = { tool: 'crismo_patch_diagram', durationMs: 1200, environment: 'production', apiKey: KEY };

  test('tool error event: only the allowed fields, no secrets or content', () => {
    const err = new Error(`Crismo Cloud API error (400): ${XML} ${KEY}`);
    const e: any = toolErrorEvent(err, ctx);
    const s = JSON.stringify(e);
    expect(s).not.toMatch(/s3cr3t|Tnt0Test|Pay Alice|Task_Payroll|bpmn:/);
    expect(e.tags).toMatchObject({ tool: 'crismo_patch_diagram', error_kind: 'http', http_status: '400', duration: '1-5s' });
    expect(e.fingerprint).toEqual(['mcp', 'crismo_patch_diagram', 'http', '400', '']);
    expect(Object.keys(e).sort()).toEqual(
      ['contexts', 'environment', 'event_id', 'exception', 'fingerprint', 'level', 'logger', 'platform', 'release', 'tags', 'timestamp', 'transaction'],
    );
  });

  test('slow call is a warning with a duration bucket', () => {
    const e: any = slowCallEvent({ ...ctx, durationMs: 240_000 });
    expect(e.level).toBe('warning');
    expect(e.tags.duration).toBe('>3min');
  });
});

// ── end to end through the real MCP server ─────────────────────────

describe('tool calls through the MCP server', () => {
  let sent: any[];
  let client: Client;

  beforeEach(async () => {
    sent = [];
    _setSender(async (ev) => { sent.push(ev); return true; }, true);
    process.env.CRISMO_API_KEY = KEY;
    process.env.CRISMO_API_URL = 'https://api.test.invalid';
    const [a, b] = InMemoryTransport.createLinkedPair();
    await createServer().connect(a);
    client = new Client({ name: 't', version: '0' });
    await client.connect(b);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    _setSender(async () => true, false);
    delete process.env.CRISMO_API_KEY;
    delete process.env.CRISMO_API_URL;
  });

  const settle = async () => { await new Promise((r) => setTimeout(r, 20)); await flush(200); };

  test('a failed call is reported once, without its arguments', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 400, text: async () => `{"error":"x","echo":"${XML}"}` }) as any));
    const r: any = await client.callTool({ name: 'crismo_patch_diagram', arguments: { diagramId: 'd1', xml: XML, author: 'Alice Secret', message: 'Pay Alice' } });
    expect(r.isError).toBe(true);
    await settle();
    expect(sent).toHaveLength(1);
    expect(sent[0].tags).toMatchObject({ tool: 'crismo_patch_diagram', error_kind: 'http', http_status: '400' });
    expect(JSON.stringify(sent[0])).not.toMatch(/Alice|Task_Payroll|bpmn:|s3cr3t|d1"/);
  });

  test('a successful call sends nothing', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, json: async () => [], text: async () => '[]' }) as any));
    await client.callTool({ name: 'crismo_list_diagrams', arguments: {} });
    await settle();
    expect(sent).toHaveLength(0);
  });

  test('network failure is classified as network', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('fetch failed'); }));
    await client.callTool({ name: 'crismo_list_diagrams', arguments: {} });
    await settle();
    expect(sent[0]?.tags.error_kind).toBe('network');
  }, 20_000);

  test('nothing is sent when reporting is off', async () => {
    _setSender(async (ev) => { sent.push(ev); return true; }, false);
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 500, text: async () => 'x' }) as any));
    await client.callTool({ name: 'crismo_list_diagrams', arguments: {} });
    await settle();
    expect(sent).toHaveLength(0);
  });
});
