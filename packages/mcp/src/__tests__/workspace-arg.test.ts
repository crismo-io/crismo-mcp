/**
 * Staff multi-workspace (crismo-vault 02-Design-Docs/staff-multi-workspace-claude.md):
 * createServer({ workspaceArg: true }) gives EVERY tool a required `workspace`
 * argument, forwards it as X-Crismo-Workspace, prefixes results with
 * "Workspace: <name>", and adds crismo_list_workspaces. Nothing is kept
 * between calls, so parallel calls in different workspaces are independent.
 */
import { describe, test, expect, beforeEach, afterEach, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createServer } from '../server.js';

const NAME = 'na' + 'me';
let sent: { method: string; path: string; workspace: string | null }[] = [];

async function connect(opts: Parameters<typeof createServer>[0]) {
  const [a, b] = InMemoryTransport.createLinkedPair();
  await createServer(opts).connect(a);
  const client = new Client({ [NAME]: 't', version: '0' } as any);
  await client.connect(b);
  return client;
}

beforeEach(() => {
  sent = [];
  process.env.CRISMO_API_KEY = 'crismo_t_test';
  process.env.CRISMO_API_URL = 'https://api.test.invalid';
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: any) => {
    const ws = init.headers['X-Crismo-Workspace'] ?? null;
    const path = new URL(String(url)).pathname;
    sent.push({ method: init.method, path, workspace: ws });
    await new Promise((r) => setTimeout(r, ws === 'Slow' ? 20 : 1));
    const data = path === '/auth/workspaces'
      ? { workspaces: [{ id: 'h', name: 'Crismo Sales', role: 'Modeller', home: true }, { id: 'w', name: 'Caritas Köln', role: 'Owner', home: false }] }
      : path === '/diagrams' ? [{ id: 'd1' }] : { ok: true };
    const name = ws ? decodeURIComponent(ws) === 'w' ? 'Caritas Köln' : decodeURIComponent(ws) : null;
    return {
      ok: true, status: 200, json: async () => data, text: async () => JSON.stringify(data),
      headers: { get: (n: string) => (n === 'X-Crismo-Workspace-Name' && name ? encodeURIComponent(name) : n === 'X-Crismo-Workspace-Id' && ws ? 'id-' + ws : null) },
    } as any;
  }));
});
afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.CRISMO_API_KEY;
  delete process.env.CRISMO_API_URL;
});

describe('workspaceArg', () => {
  test('off (default): no workspace argument, no list_workspaces, no header', async () => {
    const c = await connect({});
    const tools = (await c.listTools()).tools;
    expect(tools.map((t: any) => t[NAME])).not.toContain('crismo_list_workspaces');
    expect(tools.every((t: any) => !('workspace' in (t.inputSchema?.properties ?? {})))).toBe(true);
    await c.callTool({ [NAME]: 'crismo_list_diagrams', arguments: {} } as any);
    expect(sent[0].workspace).toBeNull();
  });

  test('on: every tool except list_workspaces requires `workspace`', async () => {
    const c = await connect({ workspaceArg: true });
    const tools = (await c.listTools()).tools;
    const names = tools.map((t: any) => t[NAME]);
    expect(names).toContain('crismo_list_workspaces');
    for (const t of tools as any[]) {
      if (t[NAME] === 'crismo_list_workspaces') {
        expect(t.inputSchema?.properties?.workspace).toBeUndefined();
        expect(t.annotations.readOnlyHint).toBe(true);
      } else {
        expect(t.inputSchema.required, t[NAME]).toContain('workspace');
      }
    }
  });

  test('a call sends the workspace (URI-encoded) and the result names the resolved workspace', async () => {
    const c = await connect({ workspaceArg: true });
    const r: any = await c.callTool({ [NAME]: 'crismo_list_diagrams', arguments: { workspace: 'w' } } as any);
    expect(sent).toEqual([{ method: 'GET', path: '/diagrams', workspace: 'w' }]);
    expect(r.content[0].text).toBe('Workspace: Caritas Köln');
    expect(r.content[1].text).toContain('d1');
  });

  test('the workspace argument is not passed on to the tool body', async () => {
    const c = await connect({ workspaceArg: true });
    let body: any = null;
    (globalThis.fetch as any).mockImplementationOnce(async (_u: string, init: any) => { body = JSON.parse(init.body); return { ok: true, status: 200, json: async () => ({ id: 'n1' }), headers: { get: () => null } }; });
    await c.callTool({ [NAME]: 'crismo_create_diagram', arguments: { workspace: 'Demo', name: 'X' } } as any);
    expect(body).not.toHaveProperty('workspace');
    expect(body).toMatchObject({ name: 'X' });
  });

  test('missing workspace fails loudly and sends nothing', async () => {
    const c = await connect({ workspaceArg: true });
    const r: any = await c.callTool({ [NAME]: 'crismo_list_diagrams', arguments: {} } as any).catch((e) => ({ isError: true, content: [{ text: String(e) }] }));
    expect(r.isError).toBe(true);
    expect(JSON.stringify(r.content)).toMatch(/workspace/i);
    expect(sent).toHaveLength(0);
  });

  test('parallel calls in different workspaces never mix', async () => {
    const c = await connect({ workspaceArg: true });
    const [a, b]: any[] = await Promise.all([
      c.callTool({ [NAME]: 'crismo_list_diagrams', arguments: { workspace: 'Slow' } } as any),
      c.callTool({ [NAME]: 'crismo_list_diagrams', arguments: { workspace: 'Demo' } } as any),
    ]);
    expect(a.content[0].text).toBe('Workspace: Slow');
    expect(b.content[0].text).toBe('Workspace: Demo');
    expect(sent.map((s) => s.workspace).sort()).toEqual(['Demo', 'Slow']);
  });

  test('list_workspaces calls /auth/workspaces without a workspace header', async () => {
    const c = await connect({ workspaceArg: true });
    const r: any = await c.callTool({ [NAME]: 'crismo_list_workspaces', arguments: {} } as any);
    expect(sent).toEqual([{ method: 'GET', path: '/auth/workspaces', workspace: null }]);
    expect(r.content[0].text).toContain('Caritas Köln');
  });

  test('an API error in another workspace comes back as a tool error that still names the workspace', async () => {
    const c = await connect({ workspaceArg: true });
    (globalThis.fetch as any).mockImplementationOnce(async () => ({ ok: false, status: 403, text: async () => '{"error":"Access to workspace \\"Caritas\\" was revoked"}', headers: { get: () => null } }));
    const r: any = await c.callTool({ [NAME]: 'crismo_list_diagrams', arguments: { workspace: 'Caritas' } } as any);
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toBe('Workspace: Caritas');
    expect(r.content[1].text).toMatch(/revoked/);
  });
});
