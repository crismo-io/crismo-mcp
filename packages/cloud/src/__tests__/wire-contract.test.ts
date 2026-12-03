/**
 * Wire-contract tests: assert the EXACT body each mutating method sends.
 *
 * WHY THESE EXIST
 * ---------------
 * The suite had 753 lines of client tests and zero assertions on a request
 * body. It covered credentials, endpoint precedence, retry/timeout/abort —
 * everything about the envelope, nothing about the letter.
 *
 * Meanwhile CLI and MCP each hand-built bodies for the same 16 mutating
 * operations. Four had drifted from what the API destructures:
 *
 *   dict_link_element  sent `dictId`       API reads `dictionaryId`  -> 400
 *   attr_set_element   sent `dictEntries`  API reads `dictionaryEntryIds`
 *   attr_set_entry     sent `dictEntries`  API reads `dictionaryEntryIds`
 *   share_create       sent snapshot/comments/flags/access/anonymousComments
 *                      API reads snapshotMode/commentsEnabled/flagsEnabled/
 *                                accessMode/allowAnonymousComments
 *
 * The last three returned `success: true` while persisting nothing, because
 * the API coerces missing fields to null and never checks that anything was
 * supplied. Only reading the value back exposed it — which no test did.
 *
 * Each key asserted below was verified against the handler's `req.body`
 * destructuring in crismo-functions. If a key here changes, the API changed
 * and both consumers must follow.
 */
import { describe, test, expect, beforeEach, afterEach, vi } from 'vitest';
import { CrismoCloudClient } from '../client.js';

let sent: { method: string; url: string; body: any }[] = [];

beforeEach(() => {
  sent = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: any) => {
    sent.push({
      method: init.method,
      url: String(url),
      body: init.body ? JSON.parse(init.body) : undefined,
    });
    return { ok: true, status: 200, json: async () => ({ success: true }), text: async () => '{}' } as any;
  }));
});
afterEach(() => vi.unstubAllGlobals());

const client = () => new CrismoCloudClient({ apiKey: 'crismo_t_test', environment: 'staging' });
const last = () => sent[sent.length - 1];

// ── dictionary links ────────────────────────────────────────────────

describe('linkElementToEntry', () => {
  test('sends dictionaryId (NOT dictId) — the exact key the API destructures', async () => {
    await client().linkElementToEntry('d1', 'Task_1', { entryId: 'e1', dictionaryId: 'dict1' });
    expect(last().body).toEqual({ entryId: 'e1', dictionaryId: 'dict1' });
    // regression: MCP used to send `dictId`, which the API rejects with 400
    expect(last().body).not.toHaveProperty('dictId');
  });

  test('url-encodes path segments', async () => {
    await client().linkElementToEntry('d/1', 'Task 1', { entryId: 'e1', dictionaryId: 'x' });
    expect(last().url).toContain('/diagrams/d%2F1/elements/Task%201/links');
  });
});

// ── attribute values ────────────────────────────────────────────────

describe('setElementAttribute', () => {
  test('dictionary-typed: sends dictionaryEntryIds (NOT dictEntries)', async () => {
    await client().setElementAttribute('d1', 'Task_1', {
      attributeId: 'a1',
      dictionaryEntryIds: ['e1', 'e2'],
    });
    expect(last().body).toEqual({ attributeId: 'a1', dictionaryEntryIds: ['e1', 'e2'] });
    // regression: MCP used to send `dictEntries` -> API stored null, returned success
    expect(last().body).not.toHaveProperty('dictEntries');
  });

  test('local-typed: sends value', async () => {
    await client().setElementAttribute('d1', 'Task_1', { attributeId: 'a1', value: 42 });
    expect(last().body).toEqual({ attributeId: 'a1', value: 42 });
  });

  test('accepts falsy-but-real values (0, false, empty string)', async () => {
    for (const v of [0, false, '']) {
      await client().setElementAttribute('d1', 'Task_1', { attributeId: 'a1', value: v });
      expect(last().body).toEqual({ attributeId: 'a1', value: v });
    }
  });

  test('REGRESSION: refuses an empty write instead of storing a null record', async () => {
    await expect(
      client().setElementAttribute('d1', 'Task_1', { attributeId: 'a1' }),
    ).rejects.toThrow(/supply `value`.*or `dictionaryEntryIds`/s);
    expect(sent).toHaveLength(0); // never reached the network
  });

  test('an empty dictionaryEntryIds array is also refused', async () => {
    await expect(
      client().setElementAttribute('d1', 'Task_1', { attributeId: 'a1', dictionaryEntryIds: [] }),
    ).rejects.toThrow();
  });
});

describe('setEntryAttribute', () => {
  test('sends dictionaryEntryIds and hits the dictionary-entry path', async () => {
    await client().setEntryAttribute('dict1', 'e1', {
      attributeId: 'a1',
      dictionaryEntryIds: ['x'],
    });
    expect(last().body).toEqual({ attributeId: 'a1', dictionaryEntryIds: ['x'] });
    expect(last().url).toContain('/dictionaries/dict1/entries/e1/attributes');
  });
});

// ── shares ──────────────────────────────────────────────────────────

describe('createShare', () => {
  test('sends the API key names, not the friendly ones', async () => {
    await client().createShare('d1', {
      title: 'T',
      snapshotMode: 'snapshot',
      commentsEnabled: false,
      flagsEnabled: false,
      accessMode: 'authenticated',
      allowAnonymousComments: true,
    });
    expect(last().body).toEqual({
      title: 'T',
      snapshotMode: 'snapshot',
      commentsEnabled: false,
      flagsEnabled: false,
      accessMode: 'authenticated',
      allowAnonymousComments: true,
    });
    // regression: MCP sent snapshot/comments/flags/access/anonymousComments,
    // so every option was silently dropped and the share used defaults
    for (const wrong of ['snapshot', 'comments', 'flags', 'access', 'anonymousComments']) {
      expect(last().body).not.toHaveProperty(wrong);
    }
  });

  test('omits unspecified options rather than sending undefined', async () => {
    await client().createShare('d1', { title: 'only' });
    expect(last().body).toEqual({ title: 'only' });
  });

  test('preserves explicit false (does not treat it as absent)', async () => {
    await client().createShare('d1', { commentsEnabled: false });
    expect(last().body).toEqual({ commentsEnabled: false });
  });
});

// ── remaining mutating operations ───────────────────────────────────

describe('other mutating operations', () => {
  test('createProcessLink sends elementId + targetDiagramId', async () => {
    await client().createProcessLink('d1', { elementId: 'Task_1', targetDiagramId: 'd2' });
    expect(last().body).toEqual({ elementId: 'Task_1', targetDiagramId: 'd2' });
  });

  test('addValueChainSegment sends parentId (NOT parent)', async () => {
    await client().addValueChainSegment('vc1', { name: 'Seg', parentId: 'p1', level: 'L2' });
    expect(last().body).toEqual({ name: 'Seg', level: 'L2', parentId: 'p1' });
    expect(last().body).not.toHaveProperty('parent');
  });

  test('addDictionaryEntry sends term/definition/synonyms, synonyms as an ARRAY', async () => {
    await client().addDictionaryEntry('dict1', { term: 'T', definition: 'D', synonyms: ['a', 'b'] });
    expect(last().body).toEqual({ term: 'T', definition: 'D', synonyms: ['a', 'b'] });
    // Regression pin for the fifth drift: MCP sent `synonyms.join(',')` and the
    // handler stores `synonyms || []` verbatim, so a string is persisted as a
    // string and the field is malformed. This assertion previously passed a
    // STRING ('a,b') and asserted it was sent — enshrining the broken shape, and
    // it could not fail because __tests__ is excluded from the tsc program.
    expect(Array.isArray((last().body as Record<string, unknown>).synonyms)).toBe(true);
  });

  // ── updateDictionaryEntry ────────────────────────────────────────
  // PUT /dictionaries/:id/entries/:entryId. The handler spreads req.body into a
  // Firestore .update(), so an omitted field must be ABSENT, never undefined.

  test('updateDictionaryEntry sends only the supplied fields', async () => {
    await client().updateDictionaryEntry('dict1', 'e1', { definition: 'new def' });
    expect(last().method).toBe('PUT');
    expect(last().url).toContain('/dictionaries/dict1/entries/e1');
    expect(last().body).toEqual({ definition: 'new def' });
    // Absent, not undefined: Firestore .update() throws on undefined values.
    expect(last().body).not.toHaveProperty('term');
    expect(last().body).not.toHaveProperty('synonyms');
  });

  test('updateDictionaryEntry never sends normalizedTerm — the server derives it', async () => {
    await client().updateDictionaryEntry('dict1', 'e1', { term: 'Legal Counsel' });
    expect(last().body).toEqual({ term: 'Legal Counsel' });
    // Sending a stale normalizedTerm is how search silently stops matching.
    expect(last().body).not.toHaveProperty('normalizedTerm');
  });

  test('updateDictionaryEntry keeps synonyms an array', async () => {
    await client().updateDictionaryEntry('dict1', 'e1', { synonyms: ['legal', 'counsel'] });
    expect(last().body).toEqual({ synonyms: ['legal', 'counsel'] });
    expect(Array.isArray((last().body as Record<string, unknown>).synonyms)).toBe(true);
  });

  test('updateDictionaryEntry preserves falsy-but-real values', async () => {
    // Clearing a definition is a legitimate edit; '' must survive as ''.
    await client().updateDictionaryEntry('dict1', 'e1', { definition: '' });
    expect(last().body).toEqual({ definition: '' });
  });

  test('updateDictionaryEntry accepts an empty synonyms array (clears the list)', async () => {
    await client().updateDictionaryEntry('dict1', 'e1', { synonyms: [] });
    expect(last().body).toEqual({ synonyms: [] });
  });

  test('updateDictionaryEntry REFUSES an empty patch instead of writing a no-op', async () => {
    // The API would accept this, write only updatedAt, and answer success:true.
    // That is indistinguishable from a real edit at the call site — the exact
    // silent-success shape this contract layer exists to prevent.
    await expect(client().updateDictionaryEntry('dict1', 'e1', {}))
      .rejects.toThrow(/supply at least one/i);
  });

  test('createMilestone sends label/description', async () => {
    await client().createMilestone('d1', { label: 'v1', description: 'first' });
    expect(last().body).toEqual({ label: 'v1', description: 'first' });
  });

  test('linkSegmentToDiagram sends diagramId', async () => {
    await client().linkSegmentToDiagram('vc1', 'seg1', 'd1');
    expect(last().body).toEqual({ diagramId: 'd1' });
    expect(last().url).toContain('/value-chains/vc1/segments/seg1/link');
  });

  test('unlinkElementFromEntry is a DELETE with the entry in the path', async () => {
    await client().unlinkElementFromEntry('d1', 'Task_1', 'e1');
    expect(last().method).toBe('DELETE');
    expect(last().url).toContain('/diagrams/d1/elements/Task_1/links/e1');
    expect(last().body).toBeUndefined();
  });
});

// ── diagram writes (XML-only) ───────────────────────────────────────
//
// The API removed the structured JSON-patch engines; a body without `xml` is
// a 400. These pin the exact body of the two XML write methods, and that
// message/author land in their own keys (the MCP used to pass author into the
// message slot and message into the `?engine=` query).

const XML = '<bpmn:definitions id="D"><bpmn:process id="P"><bpmn:task id="T" name="A"/></bpmn:process></bpmn:definitions>';

describe('updateDiagramXml', () => {
  test('sends xml + message + author in their own keys, no patch, no engine query', async () => {
    await client().updateDiagramXml('d/1', XML, { message: 'why', author: 'Agent' });
    expect(last().method).toBe('POST');
    expect(last().url).toMatch(/\/diagrams\/d%2F1\/patch$/);
    expect(last().body).toEqual({ xml: XML, message: 'why', author: 'Agent' });
    expect(last().body).not.toHaveProperty('patch');
  });

  test('omits message/author when not given', async () => {
    await client().updateDiagramXml('d1', XML);
    expect(last().body).toEqual({ xml: XML });
  });
});

describe('createDiagramFromXml', () => {
  test('sends name + xml + author, no patch, no engine query', async () => {
    await client().createDiagramFromXml('Copy', XML, { author: 'Agent' });
    expect(last().url).toMatch(/\/diagrams\/create$/);
    expect(last().body).toEqual({ name: 'Copy', xml: XML, author: 'Agent' });
    expect(last().body).not.toHaveProperty('patch');
  });

  test('omitting xml sends no xml key (API then creates a blank diagram)', async () => {
    await client().createDiagramFromXml('Blank');
    expect(last().body).toEqual({ name: 'Blank' });
  });
});

// ── client identification ───────────────────────────────────────────

import { setUserAgent } from '../util/user-agent.js';

describe('User-Agent', () => {
  test('every request carries the consumer product token + version', async () => {
    const seen: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (_u: string, init: any) => {
      seen.push(init.headers['User-Agent']);
      return { ok: true, status: 200, json: async () => ({}), text: async () => '{}' } as any;
    }));
    setUserAgent('crismo-mcp/9.9.9');
    await client().listDiagrams();
    expect(seen[0]).toMatch(/^crismo-mcp\/9\.9\.9 \(node v\d+/);
  });
});
