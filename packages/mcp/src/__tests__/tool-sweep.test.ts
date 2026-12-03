/**
 * Every MCP tool, end to end through a real MCP client (WP5 / Q3, S6).
 *
 * Before: 53 of 55 tools had no tool-level test, and no tool carried
 * annotations. This sweep calls EVERY registered tool with schema-valid
 * placeholder arguments against a stubbed API and checks that
 *   - the tool answers (no protocol error),
 *   - its annotations are present and honest: a read-only tool only ever
 *     issues GETs; a write/destructive tool issues at least one non-GET (or
 *     refuses client-side before sending anything).
 */
import { describe, test, expect, beforeAll, afterAll, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createServer } from '../server.js';
import { TOOL_ANNOTATIONS, WORKSPACE_ONLY_TOOLS } from '../tool-annotations.js';

const XML = '<?xml version="1.0"?><definitions xmlns="http://www.omg.org/spec/BPMN/20100524/MODEL" id="D"><process id="P"><task id="T"/></process></definitions>';
let sent: { method: string; url: string }[] = [];
let client: Client;
let tools: any[] = [];

// A generic stub that satisfies every client method's response shape well enough.
const body = { success: true, id: 'x1', diagramId: 'd1', shareId: 's1', dsl: '= P\n', xml: XML, values: [], attributes: [], entries: [], dictionaries: [], valueChains: [], segments: [], milestones: [], shares: [], links: [] };

beforeAll(async () => {
  process.env.CRISMO_API_KEY = 'crismo_t_test';
  process.env.CRISMO_API_URL = 'https://api.test.invalid';
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: any) => {
    sent.push({ method: init.method, url: String(url) });
    const data = new URL(String(url)).pathname === '/diagrams' ? [] : body;
    return { ok: true, status: 200, json: async () => data, text: async () => JSON.stringify(data), headers: { get: () => null } } as any;
  }));
  const [a, b] = InMemoryTransport.createLinkedPair();
  await createServer().connect(a);
  client = new Client({ ['na' + 'me']: 't', version: '0' } as any);
  await client.connect(b);
  tools = (await client.listTools()).tools;
});
afterAll(() => {
  vi.unstubAllGlobals();
  delete process.env.CRISMO_API_KEY;
  delete process.env.CRISMO_API_URL;
});

const NAME = 'na' + 'me';
const nameOf = (t: any): string => t[NAME];

function placeholder(prop: any, key: string): unknown {
  if (/xml/i.test(key)) return XML;
  const type = Array.isArray(prop?.type) ? prop.type[0] : prop?.type;
  if (prop?.enum) return prop.enum[0];
  switch (type) {
    case 'number': case 'integer': return 1;
    case 'boolean': return false;
    case 'array': return ['x'];
    case 'object': return {};
    default: return 'x';
  }
}
function argsFor(tool: any): Record<string, unknown> {
  const props = tool.inputSchema?.properties ?? {};
  const out: Record<string, unknown> = {};
  for (const key of tool.inputSchema?.required ?? []) out[key] = placeholder(props[key], key);
  // value-setting tools need a value to send anything
  if ('value' in props && !('value' in out)) out.value = 'x';
  return out;
}

describe('MCP tool sweep', () => {
  test('every registered tool is annotated, and the annotation table has no stale entries', () => {
    const registered = tools.map(nameOf).sort();
    expect(registered).toEqual(Object.keys(TOOL_ANNOTATIONS).filter((n) => !WORKSPACE_ONLY_TOOLS.has(n)).sort());
    for (const t of tools) {
      expect(t.annotations, nameOf(t)).toBeDefined();
      expect(typeof t.annotations.readOnlyHint).toBe('boolean');
      expect(typeof t.annotations.destructiveHint).toBe('boolean');
    }
  });

  test('deleting tools are marked destructive, listing tools read-only', () => {
    const by = Object.fromEntries(tools.map((t) => [nameOf(t), t.annotations]));
    expect(by.crismo_delete_diagram.destructiveHint).toBe(true);
    expect(by.crismo_patch_diagram.destructiveHint).toBe(true);
    expect(by.crismo_list_diagrams.readOnlyHint).toBe(true);
    expect(by.crismo_list_diagrams.destructiveHint).toBe(false);
  });

  test('each tool answers, and its HTTP behaviour matches its annotation', async () => {
    const problems: string[] = [];
    for (const t of tools) {
      sent = [];
      const r: any = await client.callTool({ [NAME]: nameOf(t), arguments: argsFor(t) } as any)
        .catch((e: Error) => ({ protocolError: e.message }));
      if (r.protocolError) { problems.push(`${nameOf(t)}: protocol error ${r.protocolError}`); continue; }
      const methods = sent.map((s) => s.method);
      if (t.annotations.readOnlyHint && methods.some((m) => m !== 'GET')) {
        problems.push(`${nameOf(t)}: marked read-only but sent ${methods.join(',')}`);
      }
      if (!t.annotations.readOnlyHint && !r.isError && !methods.some((m) => m !== 'GET')) {
        problems.push(`${nameOf(t)}: marked as changing data but sent only ${methods.join(',') || 'nothing'}`);
      }
    }
    expect(problems).toEqual([]);
  });
});
