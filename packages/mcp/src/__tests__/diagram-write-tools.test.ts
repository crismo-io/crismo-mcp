/**
 * Tool-level contract for the diagram write tools, driven through a real MCP
 * client over an in-memory transport (no network: fetch is stubbed).
 *
 * WHY: the cloud client's wire-contract tests were green while the MCP was
 * broken, because the bug lived in the tool handler: it called
 * patchDiagram(id, patch, author, message) against a (id, patch, message,
 * engine) signature, and kept sending JSON patches after the API went
 * XML-only. Only exercising the tool end-to-end catches that class.
 */
import { describe, test, expect, beforeEach, afterEach, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createServer } from '../server.js';

const XML = '<bpmn:definitions id="D"><bpmn:process id="P"><bpmn:task id="T" name="A"/></bpmn:process></bpmn:definitions>';

let sent: { method: string; url: string; body: any }[] = [];
let client: Client;

beforeEach(async () => {
  sent = [];
  process.env.CRISMO_API_KEY = 'crismo_t_test';
  process.env.CRISMO_API_URL = 'https://api.test.invalid';
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: any) => {
    sent.push({ method: init.method, url: String(url), body: init.body ? JSON.parse(init.body) : undefined });
    return { ok: true, status: 200, json: async () => ({ success: true }), text: async () => '{"success":true}' } as any;
  }));
  const [a, b] = InMemoryTransport.createLinkedPair();
  await createServer().connect(a);
  client = new Client({ name: 't', version: '0' });
  await client.connect(b);
});
afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.CRISMO_API_KEY;
  delete process.env.CRISMO_API_URL;
});

const writes = () => sent.filter((s) => s.method !== 'GET');

describe('crismo_patch_diagram', () => {
  test('sends the XML with author and message in the right keys', async () => {
    const r: any = await client.callTool({
      name: 'crismo_patch_diagram',
      arguments: { diagramId: 'd1', xml: XML, author: 'Agent Smith', message: 'rename task' },
    });
    expect(r.isError).toBeFalsy();
    expect(writes()).toHaveLength(1);
    expect(writes()[0].url).toBe('https://api.test.invalid/diagrams/d1/patch');
    expect(writes()[0].body).toEqual({ xml: XML, author: 'Agent Smith', message: 'rename task' });
  });

  test('legacy patch-object call is rejected by the schema and sends nothing', async () => {
    const r: any = await client.callTool({
      name: 'crismo_patch_diagram',
      arguments: { diagramId: 'd1', patch: { rename: [{ id: 'T', name: 'B' }] } },
    }).catch((e: Error) => ({ isError: true, content: [{ text: e.message }] }));
    expect(r.isError).toBe(true);
    expect(JSON.stringify(r.content)).toMatch(/xml/);
    expect(writes()).toHaveLength(0);
  });

  test('empty xml is rejected and sends nothing', async () => {
    const r: any = await client.callTool({
      name: 'crismo_patch_diagram',
      arguments: { diagramId: 'd1', xml: '' },
    }).catch((e: Error) => ({ isError: true, content: [{ text: e.message }] }));
    expect(r.isError).toBe(true);
    expect(writes()).toHaveLength(0);
  });
});

describe('crismo_create_diagram', () => {
  test('sends name + XML + author, stored 1:1', async () => {
    const r: any = await client.callTool({
      name: 'crismo_create_diagram',
      arguments: { name: 'Copy', xml: XML, author: 'Agent Smith' },
    });
    expect(r.isError).toBeFalsy();
    expect(writes()[0].url).toBe('https://api.test.invalid/diagrams/create');
    expect(writes()[0].body).toEqual({ name: 'Copy', xml: XML, author: 'Agent Smith' });
  });

  test('without xml creates a blank diagram (no xml key sent)', async () => {
    await client.callTool({ name: 'crismo_create_diagram', arguments: { name: 'Blank' } });
    expect(writes()[0].body).toEqual({ name: 'Blank' });
  });
});

describe('tool text', () => {
  test('no tool tells the agent to send JSON patches', async () => {
    const { tools } = await client.listTools();
    for (const t of tools.filter((x) => /diagram/.test(x.name))) {
      expect(`${t.name}: ${t.description}`).not.toMatch(/json patch|never as xml/i);
    }
  });
});
