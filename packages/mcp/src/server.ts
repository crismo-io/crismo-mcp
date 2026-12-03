import { AsyncLocalStorage } from 'node:async_hooks';
import { annotationsFor, WORKSPACE_ONLY_TOOLS } from './tool-annotations.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { CrismoCloudClient } from '@crismo/cloud';
import { z } from 'zod/v3';
import { instrumentTool, reportToolError, mcpVersion } from './telemetry.js';

import {
  AuthStatusInput,
  ListDiagramsInput,
  GetDiagramInput,
  PatchDiagramInput,
  CreateDiagramInput,
  CLOUD_TOOL_DESCRIPTIONS,
  WORKSPACE_ARG_DESCRIPTION,
  LIST_WORKSPACES_DESCRIPTION,
} from './cloud-tools.js';

// ── helpers ──────────────────────────────────────────────────

type TextContent = { type: 'text'; text: string };
type ToolResponse = { content: TextContent[]; isError?: boolean };

function ok(data: unknown): ToolResponse {
  const text = typeof data === 'string' ? data : JSON.stringify(data, null, 2);
  return { content: [{ type: 'text', text }] };
}

function fail(err: unknown): ToolResponse {
  // Every tool error path funnels through here; report it (failed calls only,
  // sanitised, opt-out — see telemetry.ts). No-op when reporting is off.
  reportToolError(err);
  return {
    content: [{ type: 'text', text: `Error: ${(err as Error).message}` }],
    isError: true,
  };
}

/**
 * Build a Crismo Cloud client from the active credential source.
 *
 * Credential resolution (CRISMO_API_KEY env var, then the on-disk profile)
 * lives in the cloud layer's `loadCredentials()`, which `fromCredentials()`
 * calls. This wrapper is kept as the single sanctioned construction point for
 * tool handlers so they all behave identically; it intentionally holds NO env
 * logic of its own.
 *
 * Duplicating the lookup here is exactly what let get_diagram diverge and
 * break every CRISMO_API_KEY host in 0.5.0 and again in 0.6.x. See
 * packages/cloud/src/auth.ts and credential-resolution-guard.test.ts.
 */
async function buildClient(): Promise<CrismoCloudClient> {
  // Hosted (mcp.crismo.io): each HTTP request runs with its OWN factory, built
  // from the signed-in caller's access token (see runWithClientFactory). The
  // local stdio server never sets one and resolves credentials as before.
  const factory = requestClientFactory.getStore();
  const client = factory ? await factory() : await CrismoCloudClient.fromCredentials();
  // Staff multi-workspace: this tool call named a workspace (workspaceArg).
  const ws = callWorkspace.getStore();
  if (ws) {
    // Never fall back to the token's workspace when a workspace was named.
    if (typeof (client as { withWorkspace?: unknown }).withWorkspace !== 'function') {
      throw new Error('This Crismo client cannot act in another workspace.');
    }
    client.withWorkspace(ws.requested, (r) => { if (r.name) ws.resolvedName = r.name; });
  }
  return client;
}

/** The workspace named by the current tool call (staff multi-workspace), and what the API resolved it to. */
interface CallWorkspace { requested: string; resolvedName: string | null }
const callWorkspace = new AsyncLocalStorage<CallWorkspace>();

type ClientFactory = () => CrismoCloudClient | Promise<CrismoCloudClient>;
const requestClientFactory = new AsyncLocalStorage<ClientFactory>();

/**
 * Run `fn` (typically one Streamable HTTP request) so that every tool call made
 * inside it builds its Crismo client with `factory`. Scoped per async context,
 * so concurrent requests of different people can never see each other's token.
 * Used by the hosted server (packages/server-hosted); stdio never needs it.
 */
export function runWithClientFactory<T>(factory: ClientFactory, fn: () => T): T {
  return requestClientFactory.run(factory, fn);
}

async function withClient<T>(
  fn: (client: CrismoCloudClient) => Promise<T>,
): Promise<ToolResponse> {
  try {
    const client = await buildClient();
    const result = await fn(client);
    return ok(result ?? { success: true });
  } catch (error) {
    return fail(error);
  }
}

const enc = encodeURIComponent;

/**
 * One deadline per tool call (WP4 / R6). Each HTTP request has its own
 * timeout and up to 3 attempts (~62 s worst case), and some tools make several
 * requests, so a call could run for minutes with no answer to the agent
 * (Seb's 4-minute hangs). After the deadline the agent gets a clear error;
 * the request may still finish server-side, so it is told to re-read first.
 * Override with CRISMO_TOOL_TIMEOUT_MS.
 */
export const TOOL_DEADLINE_MS = Number(process.env.CRISMO_TOOL_TIMEOUT_MS) > 0
  ? Number(process.env.CRISMO_TOOL_TIMEOUT_MS)
  : 60_000;

export function withDeadline<A extends unknown[]>(
  tool: string,
  cb: (...a: A) => Promise<unknown>,
  ms: number = TOOL_DEADLINE_MS,
): (...a: A) => Promise<unknown> {
  return async (...a: A) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<unknown>((resolve) => {
      timer = setTimeout(() => resolve(fail(new Error(
        `${tool} did not finish within ${Math.round(ms / 1000)} s. ` +
        'It may still complete on the server: read the current state before retrying.',
      ))), ms);
    });
    try {
      return await Promise.race([cb(...a), late]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  };
}

/**
 * Create a Crismo MCP server instance with all cloud tools registered.
 *
 * All BPMN processing happens server-side. The MCP server is a pure HTTP
 * client that delegates to the Crismo Cloud API.
 */
export interface CreateServerOptions {
  /**
   * Hosted use: hide tools the caller's role can't use (e.g. a view-only
   * Contributor gets no write tools in tools/list). Display only; the Crismo
   * API still authorizes every call.
   */
  includeTool?: (name: string, annotations: ReturnType<typeof annotationsFor>) => boolean;
  /**
   * Staff multi-workspace (hosted, Crismo staff with granted workspaces): every
   * tool gets a REQUIRED `workspace` argument (name or id), sent to the API as
   * X-Crismo-Workspace, and `crismo_list_workspaces` is added. Nothing is kept
   * between calls, so parallel chats never affect each other. Results start
   * with `Workspace: <name>`. The API checks access on every call.
   */
  workspaceArg?: boolean;
}

/** Prefix the tool result with the workspace it acted in, so the transcript always shows it. */
function withWorkspaceLine(res: unknown, ws: CallWorkspace): unknown {
  const r = res as ToolResponse | undefined;
  if (!r || !Array.isArray(r.content)) return res;
  const line: TextContent = { type: 'text', text: `Workspace: ${ws.resolvedName ?? ws.requested}` };
  return { ...r, content: [line, ...r.content] };
}

/** Tools that must not get the `workspace` argument (they are about workspaces themselves). */
const NO_WORKSPACE_ARG = WORKSPACE_ONLY_TOOLS;

export function createServer(opts: CreateServerOptions = {}): McpServer {
  const server = new McpServer({
    name: 'crismo',
    version: mcpVersion(),
  });

  // Run every tool callback inside a telemetry call context (tool name +
  // start time), so fail() can attribute errors and slow calls are visible.
  const registerTool = server.tool.bind(server) as (...a: unknown[]) => unknown;
  (server as unknown as { tool: (...a: unknown[]) => unknown }).tool = (...args: unknown[]) => {
    const name = String(args[0]);
    const cb = args[args.length - 1] as (...a: unknown[]) => Promise<unknown>;
    const annotations = annotationsFor(name);
    if (opts.includeTool && !opts.includeTool(name, annotations)) return undefined;
    if (opts.workspaceArg && !NO_WORKSPACE_ARG.has(name)) {
      // (name, description, shape, cb): add the required argument to the
      // shape, strip it before the tool runs, run the tool in its workspace.
      const shape = args.length >= 4 && args[2] && typeof args[2] === 'object' ? (args[2] as Record<string, unknown>) : {};
      const head = args.length >= 4 ? args.slice(0, 2) : args.slice(0, -1);
      const inner = cb;
      const wrapped = async (input: Record<string, unknown> = {}, ...rest: unknown[]) => {
        const { workspace, ...toolArgs } = input;
        const ws: CallWorkspace = { requested: String(workspace), resolvedName: null };
        const res = await callWorkspace.run(ws, () => inner(toolArgs, ...rest));
        return withWorkspaceLine(res, ws);
      };
      const newShape = { ...shape, workspace: z.string().min(1).describe(WORKSPACE_ARG_DESCRIPTION) };
      return registerTool(...head, newShape, annotations, instrumentTool(name, withDeadline(name, wrapped)));
    }
    // Every tool carries readOnly / destructive / idempotent hints (WP5 / S6).
    return registerTool(...args.slice(0, -1), annotations, instrumentTool(name, withDeadline(name, cb)));
  };

  if (opts.workspaceArg) {
    server.tool(
      'crismo_list_workspaces',
      LIST_WORKSPACES_DESCRIPTION,
      {},
      async () => withClient((c) => c.listWorkspaces()),
    );
  }

  // ══════════════════════════════════════════════════════════
  // DIAGRAMS
  // ══════════════════════════════════════════════════════════

  server.tool(
    'crismo_auth_status',
    CLOUD_TOOL_DESCRIPTIONS.crismo_auth_status,
    AuthStatusInput,
    async () => withClient((c) => c.getAuthStatus()),
  );

  server.tool(
    'crismo_list_diagrams',
    CLOUD_TOOL_DESCRIPTIONS.crismo_list_diagrams,
    ListDiagramsInput,
    async () => withClient((c) => c.listDiagrams()),
  );

  server.tool(
    'crismo_get_diagram',
    CLOUD_TOOL_DESCRIPTIONS.crismo_get_diagram,
    GetDiagramInput,
    async ({ diagramId }) => {
      try {
        const client = await buildClient();
        const result = await client.getDiagram(diagramId);
        const text = result.xml || result.dsl;
        return { content: [{ type: 'text' as const, text }] };
      } catch (error) {
        return fail(error);
      }
    },
  );

  server.tool(
    'crismo_patch_diagram',
    CLOUD_TOOL_DESCRIPTIONS.crismo_patch_diagram,
    PatchDiagramInput,
    async ({ diagramId, xml, author, message }) =>
      withClient((c) => c.updateDiagramXml(diagramId, xml, { message, author })),
  );

  server.tool(
    'crismo_create_diagram',
    CLOUD_TOOL_DESCRIPTIONS.crismo_create_diagram,
    CreateDiagramInput,
    async ({ name, xml, author }) =>
      withClient((c) => c.createDiagramFromXml(name, xml, { author })),
  );

  server.tool(
    'crismo_delete_diagram',
    'Delete a diagram and atomically clean up every reference to it: value-chain segment links, value-chain root links, per-element process links on other diagrams, share docs (and their slugs/comments/flags/viewer-sessions), the diagram\'s own comments + milestones subcollections, dictionary attribute values, and process-link attribute values. Also deletes the BPMN + thumbnail blobs in Cloud Storage. Idempotent at the API layer: a second call on the same id returns 404 (the doc is already gone). Response includes per-type `cleaned` counts so you can verify the cascade.',
    { diagramId: z.string().describe('Diagram ID to delete') },
    async ({ diagramId }) => withClient((c) => c.deleteDiagram(diagramId)),
  );

  server.tool(
    'crismo_get_diagram_with_attributes',
    'RECOMMENDED FOR ANALYSIS. Returns the compact DSL representation of a diagram annotated inline with every element\'s attribute values (Duration, Cost, Tool, etc.). Dictionary-typed attributes are resolved to human-readable terms. One call replaces N per-element attribute fetches. Format: element lines end with `{Attr=value, Attr=term}`. Use this instead of calling crismo_get_diagram + N× crismo_attr_get_element.',
    { diagramId: z.string().describe('Diagram ID') },
    async ({ diagramId }) => {
      try {
        const client = await buildClient();
        const result = await client.getDiagramWithAttributes(diagramId);
        return { content: [{ type: 'text' as const, text: result.annotatedDsl }] };
      } catch (error) {
        return fail(error);
      }
    },
  );

  // ══════════════════════════════════════════════════════════
  // PROCESS LINKS (between diagrams)
  // ══════════════════════════════════════════════════════════

  server.tool(
    'crismo_list_links',
    'List process links (drill-down / upstream / downstream) for a diagram.',
    { diagramId: z.string().describe('Diagram ID') },
    async ({ diagramId }) =>
      withClient((c) => c.request<any>('GET', `/diagrams/${enc(diagramId)}/links`)),
  );

  server.tool(
    'crismo_link_diagram',
    'Link a diagram element (StartEvent / EndEvent / SubProcess) to another diagram.',
    {
      diagramId: z.string().describe('Source diagram ID'),
      elementId: z.string().describe('Element ID to link'),
      targetDiagramId: z.string().describe('Target diagram ID'),
    },
    async ({ diagramId, elementId, targetDiagramId }) =>
      withClient((c) =>
        c.createProcessLink(diagramId, { elementId, targetDiagramId }),
      ),
  );

  server.tool(
    'crismo_unlink_diagram',
    'Remove a process link from a diagram element.',
    {
      diagramId: z.string().describe('Diagram ID'),
      elementId: z.string().describe('Element ID to unlink'),
    },
    async ({ diagramId, elementId }) =>
      withClient((c) =>
        c.request<any>('DELETE', `/diagrams/${enc(diagramId)}/links/${enc(elementId)}`),
      ),
  );

  // ══════════════════════════════════════════════════════════
  // VALUE CHAINS
  // ══════════════════════════════════════════════════════════

  server.tool(
    'crismo_vc_list',
    'List all value streams (a.k.a. value chains).',
    {},
    async () => withClient((c) => c.request<any>('GET', '/value-chains')),
  );

  server.tool(
    'crismo_vc_get',
    'Get a value stream (value chain) with its segments.',
    { id: z.string().describe('Value chain ID') },
    async ({ id }) => withClient((c) => c.request<any>('GET', `/value-chains/${enc(id)}`)),
  );

  server.tool(
    'crismo_vc_create',
    'Create a value stream (value chain).',
    {
      name: z.string().describe('Name'),
      description: z.string().optional().describe('Description'),
      type: z.enum(['core', 'support']).default('core').describe('Type'),
      template: z.string().optional().describe('Template ID: saas, manufacturing, hr-people, etc.'),
    },
    async (input) => withClient((c) => c.createValueChain(input)),
  );

  server.tool(
    'crismo_vc_update',
    'Update a value chain (name / description / status).',
    {
      id: z.string().describe('Value chain ID'),
      name: z.string().optional(),
      description: z.string().optional(),
      status: z.enum(['draft', 'active', 'archived']).optional(),
    },
    async ({ id, ...updates }) =>
      withClient((c) => c.updateValueChain(id, updates)),
  );

  server.tool(
    'crismo_vc_delete',
    'Delete a value chain and all its segments.',
    { id: z.string().describe('Value chain ID') },
    async ({ id }) =>
      withClient((c) => c.request<any>('DELETE', `/value-chains/${enc(id)}`)),
  );

  server.tool(
    'crismo_vc_duplicate',
    'Duplicate a value chain.',
    {
      id: z.string().describe('Value chain ID to duplicate'),
      name: z.string().optional().describe('Name for the copy'),
    },
    async ({ id, name }) =>
      withClient((c) =>
        c.duplicateValueChain(id, name),
      ),
  );

  server.tool(
    'crismo_vc_templates',
    'List available value chain templates.',
    {},
    async () => withClient((c) => c.request<any>('GET', '/value-chains/templates')),
  );

  server.tool(
    'crismo_vc_segments',
    'List segments for a value chain.',
    { vcId: z.string().describe('Value chain ID') },
    async ({ vcId }) =>
      withClient((c) => c.request<any>('GET', `/value-chains/${enc(vcId)}/segments`)),
  );

  server.tool(
    'crismo_vc_add_segment',
    'Add a segment to a value chain.',
    {
      vcId: z.string().describe('Value chain ID'),
      name: z.string().describe('Segment name'),
      parent: z.string().optional().describe('Parent segment ID (for nesting)'),
      color: z.string().default('blue').describe('Color: blue, green, orange, etc.'),
      level: z.enum(['L1', 'L2', 'L3', 'L4']).default('L1').describe('Level'),
    },
    async ({ vcId, parent, ...rest }) =>
      withClient((c) =>
        // Friendly param `parent` -> API `parentId`; the typed client owns it.
        // Posting `parent` verbatim silently dropped nesting (segment created at root).
        c.addValueChainSegment(vcId, { ...rest, parentId: parent }),
      ),
  );

  server.tool(
    'crismo_vc_delete_segment',
    'Delete a segment from a value chain.',
    {
      vcId: z.string().describe('Value chain ID'),
      segId: z.string().describe('Segment ID'),
    },
    async ({ vcId, segId }) =>
      withClient((c) =>
        c.request<any>('DELETE', `/value-chains/${enc(vcId)}/segments/${enc(segId)}`),
      ),
  );

  server.tool(
    'crismo_vc_link_diagram',
    'Link a diagram to a value chain segment.',
    {
      vcId: z.string().describe('Value chain ID'),
      segId: z.string().describe('Segment ID'),
      diagramId: z.string().describe('Diagram ID to link'),
    },
    async ({ vcId, segId, diagramId }) =>
      withClient((c) =>
        c.linkSegmentToDiagram(vcId, segId, diagramId),
      ),
  );

  server.tool(
    'crismo_vc_unlink_diagram',
    'Unlink a diagram from a value chain segment.',
    {
      vcId: z.string().describe('Value chain ID'),
      segId: z.string().describe('Segment ID'),
      diagramId: z.string().describe('Diagram ID to unlink'),
    },
    async ({ vcId, segId, diagramId }) =>
      withClient((c) =>
        c.request<any>(
          'DELETE',
          `/value-chains/${enc(vcId)}/segments/${enc(segId)}/link/${enc(diagramId)}`,
        ),
      ),
  );

  server.tool(
    'crismo_vc_context',
    'Show the value chain context for a diagram (which VC/segment it belongs to).',
    { diagramId: z.string().describe('Diagram ID') },
    async ({ diagramId }) =>
      withClient((c) => c.request<any>('GET', `/diagrams/${enc(diagramId)}/context`)),
  );

  // ══════════════════════════════════════════════════════════
  // DICTIONARIES
  // ══════════════════════════════════════════════════════════

  server.tool(
    'crismo_dict_list',
    'List all dictionaries.',
    {},
    async () => withClient((c) => c.request<any>('GET', '/dictionaries')),
  );

  server.tool(
    'crismo_dict_get',
    'Get a dictionary with all its entries.',
    { id: z.string().describe('Dictionary ID') },
    async ({ id }) =>
      withClient(async (c) => {
        const dict = await c.request<any>('GET', `/dictionaries/${enc(id)}`);
        const entries = await c.request<any>('GET', `/dictionaries/${enc(id)}/entries`);
        return { dictionary: dict, entries };
      }),
  );

  server.tool(
    'crismo_dict_create',
    'Create a dictionary.',
    {
      name: z.string().describe('Dictionary name'),
      description: z.string().optional().describe('Description'),
    },
    async (input) => withClient((c) => c.createDictionary(input)),
  );

  server.tool(
    'crismo_dict_delete',
    'Delete a dictionary and all its entries.',
    { id: z.string().describe('Dictionary ID') },
    async ({ id }) =>
      withClient((c) => c.request<any>('DELETE', `/dictionaries/${enc(id)}`)),
  );

  server.tool(
    'crismo_dict_entries',
    'List entries in a dictionary.',
    { dictId: z.string().describe('Dictionary ID') },
    async ({ dictId }) =>
      withClient((c) => c.request<any>('GET', `/dictionaries/${enc(dictId)}/entries`)),
  );

  server.tool(
    'crismo_dict_add_entry',
    'Add an entry to a dictionary.',
    {
      dictId: z.string().describe('Dictionary ID'),
      term: z.string().describe('Entry term'),
      definition: z.string().optional().describe('Definition'),
      synonyms: z.array(z.string()).optional().describe('Synonym list'),
    },
    async ({ dictId, term, definition, synonyms }) =>
      withClient((c) =>
        c.addDictionaryEntry(dictId, { term, definition, synonyms }),
      ),
  );

  server.tool(
    'crismo_dict_update_entry',
    'Update a dictionary entry in place. Patch semantics: only the fields you ' +
      'pass are changed. Use this to CORRECT an existing entry — deleting and ' +
      're-adding detaches any diagram elements linked to it and loses the entry id.',
    {
      dictId: z.string().describe('Dictionary ID'),
      entryId: z.string().describe('Entry ID'),
      term: z.string().optional().describe('New term (normalizedTerm is re-derived server-side)'),
      definition: z.string().optional().describe('New definition'),
      synonyms: z.array(z.string()).optional().describe('Replaces the whole synonym list'),
    },
    async ({ dictId, entryId, term, definition, synonyms }) =>
      withClient((c) =>
        c.updateDictionaryEntry(dictId, entryId, { term, definition, synonyms }),
      ),
  );

  server.tool(
    'crismo_dict_delete_entry',
    'Delete an entry from a dictionary.',
    {
      dictId: z.string().describe('Dictionary ID'),
      entryId: z.string().describe('Entry ID'),
    },
    async ({ dictId, entryId }) =>
      withClient((c) =>
        c.request<any>('DELETE', `/dictionaries/${enc(dictId)}/entries/${enc(entryId)}`),
      ),
  );

  server.tool(
    'crismo_dict_search',
    'Search dictionary entries by prefix.',
    {
      dictId: z.string().describe('Dictionary ID'),
      query: z.string().describe('Search prefix'),
    },
    async ({ dictId, query }) =>
      withClient((c) =>
        c.request<any>(
          'GET',
          `/dictionaries/${enc(dictId)}/search?q=${enc(query)}`,
        ),
      ),
  );

  server.tool(
    'crismo_dict_link_element',
    'Link a diagram element to a dictionary entry.',
    {
      diagramId: z.string().describe('Diagram ID'),
      elementId: z.string().describe('Element ID'),
      dictId: z.string().describe('Dictionary ID'),
      entryId: z.string().describe('Entry ID'),
    },
    async ({ diagramId, elementId, dictId, entryId }) =>
      // `dictId` is the friendly tool param; the API reads `dictionaryId`.
      // The typed client owns that mapping.
      withClient((c) =>
        c.linkElementToEntry(diagramId, elementId, { entryId, dictionaryId: dictId }),
      ),
  );

  server.tool(
    'crismo_dict_unlink_element',
    'Unlink a diagram element from a dictionary entry.',
    {
      diagramId: z.string().describe('Diagram ID'),
      elementId: z.string().describe('Element ID'),
      entryId: z.string().describe('Entry ID'),
    },
    async ({ diagramId, elementId, entryId }) =>
      withClient((c) => c.unlinkElementFromEntry(diagramId, elementId, entryId)),
  );

  server.tool(
    'crismo_dict_entry_usages',
    'Show where a dictionary entry is used across diagrams.',
    {
      dictId: z.string().describe('Dictionary ID'),
      entryId: z.string().describe('Entry ID'),
    },
    async ({ dictId, entryId }) =>
      withClient((c) =>
        c.request<any>(
          'GET',
          `/dictionaries/${enc(dictId)}/entries/${enc(entryId)}/usages`,
        ),
      ),
  );

  // ══════════════════════════════════════════════════════════
  // ATTRIBUTES
  // ══════════════════════════════════════════════════════════

  server.tool(
    'crismo_attr_list',
    'List all attribute definitions.',
    {},
    async () => withClient((c) => c.request<any>('GET', '/attributes')),
  );

  server.tool(
    'crismo_attr_create',
    'Create an attribute definition. Scope can be element, process, or dictionary. Value type "local" stores inline values; "dictionary" references dictionary entries.',
    {
      name: z.string().describe('Attribute name'),
      type: z
        .enum(['text', 'longtext', 'number', 'date', 'boolean', 'enum', 'select', 'url', 'email', 'processLink'])
        .default('text')
        .describe('Local field type. Use "enum" for an option list. ("select" is accepted as a legacy alias for "enum".) Ignored when valueType=dictionary.'),
      scope: z.enum(['element', 'process', 'dictionary']).default('element'),
      description: z.string().optional(),
      options: z.array(z.string()).optional().describe('Options for enum/select type'),
      elementTypes: z
        .array(z.string())
        .optional()
        .describe('BPMN element types this attribute applies to, e.g. ["bpmn:Task","bpmn:SequenceFlow"]. Omit = applies to all element types. Only meaningful when scope=element.'),
      required: z.boolean().optional(),
      valueType: z.enum(['local', 'dictionary']).default('local').describe('local = inline value; dictionary = references entries'),
      targetDictionary: z.string().optional().describe('Target dictionary ID (required when scope=dictionary)'),
      sourceDictionary: z.string().optional().describe('Source dictionary ID (required when valueType=dictionary)'),
      selection: z.enum(['single', 'multiple']).default('single').describe('Selection mode for dictionary valueType'),
    },
    async (input) =>
      // The friendly tool params (valueType/targetDictionary/sourceDictionary/
      // selection) map to different API keys. That mapping now lives in the
      // typed client so the CLI and MCP cannot disagree about it.
      withClient((c) =>
        c.createAttribute({
          name: input.name,
          localType: input.type,
          scope: input.scope,
          description: input.description,
          options: input.options,
          elementTypes: input.elementTypes,
          required: input.required,
          valueType: input.valueType,
          targetDictionary: input.targetDictionary,
          sourceDictionary: input.sourceDictionary,
          selection: input.selection,
        }),
      ),
  );

  server.tool(
    'crismo_attr_delete',
    'Delete an attribute definition and all its values.',
    { id: z.string().describe('Attribute definition ID') },
    async ({ id }) =>
      withClient((c) => c.request<any>('DELETE', `/attributes/${enc(id)}`)),
  );

  server.tool(
    'crismo_attr_get_element',
    'Get attribute values for a diagram element.',
    {
      diagramId: z.string().describe('Diagram ID'),
      elementId: z.string().describe('Element ID'),
    },
    async ({ diagramId, elementId }) =>
      withClient((c) =>
        c.request<any>(
          'GET',
          `/diagrams/${enc(diagramId)}/elements/${enc(elementId)}/attributes`,
        ),
      ),
  );

  server.tool(
    'crismo_attr_set_element',
    'Set an attribute value on a diagram element. Provide either `value` (local type) or `dictEntries` (dictionary type).',
    {
      diagramId: z.string().describe('Diagram ID'),
      elementId: z.string().describe('Element ID'),
      attributeId: z.string().describe('Attribute definition ID'),
      value: z.union([z.string(), z.number(), z.boolean()]).optional().describe('Value for local attributes'),
      dictEntries: z.array(z.string()).optional().describe('Dictionary entry IDs for dictionary-type attributes'),
    },
    async ({ diagramId, elementId, attributeId, value, dictEntries }) =>
      // `dictEntries` is the friendly tool param; the API reads
      // `dictionaryEntryIds`. Sending the wrong key stored an empty record
      // AND returned success, so the typed client owns the mapping and
      // refuses a write with neither value nor entries.
      withClient((c) =>
        c.setElementAttribute(diagramId, elementId, {
          attributeId,
          value,
          dictionaryEntryIds: dictEntries,
        }),
      ),
  );

  server.tool(
    'crismo_attr_unset_element',
    'Remove an attribute value from a diagram element.',
    {
      diagramId: z.string().describe('Diagram ID'),
      elementId: z.string().describe('Element ID'),
      attributeId: z.string().describe('Attribute definition ID'),
    },
    async ({ diagramId, elementId, attributeId }) =>
      withClient((c) =>
        c.request<any>(
          'DELETE',
          `/diagrams/${enc(diagramId)}/elements/${enc(elementId)}/attributes/${enc(attributeId)}`,
        ),
      ),
  );

  server.tool(
    'crismo_attr_get_entry',
    'Get attribute values for a dictionary entry.',
    {
      dictId: z.string().describe('Dictionary ID'),
      entryId: z.string().describe('Entry ID'),
    },
    async ({ dictId, entryId }) =>
      withClient((c) =>
        c.request<any>(
          'GET',
          `/dictionaries/${enc(dictId)}/entries/${enc(entryId)}/attributes`,
        ),
      ),
  );

  server.tool(
    'crismo_attr_set_entry',
    'Set an attribute value on a dictionary entry. Provide either `value` (local type) or `dictEntries` (dictionary type).',
    {
      dictId: z.string().describe('Dictionary ID'),
      entryId: z.string().describe('Entry ID'),
      attributeId: z.string().describe('Attribute definition ID'),
      value: z.union([z.string(), z.number(), z.boolean()]).optional(),
      dictEntries: z.array(z.string()).optional(),
    },
    async ({ dictId, entryId, attributeId, value, dictEntries }) =>
      // See attr_set_element: `dictEntries` -> `dictionaryEntryIds`.
      withClient((c) =>
        c.setEntryAttribute(dictId, entryId, {
          attributeId,
          value,
          dictionaryEntryIds: dictEntries,
        }),
      ),
  );

  server.tool(
    'crismo_attr_unset_entry',
    'Remove an attribute value from a dictionary entry.',
    {
      dictId: z.string().describe('Dictionary ID'),
      entryId: z.string().describe('Entry ID'),
      attributeId: z.string().describe('Attribute definition ID'),
    },
    async ({ dictId, entryId, attributeId }) =>
      withClient((c) =>
        c.request<any>(
          'DELETE',
          `/dictionaries/${enc(dictId)}/entries/${enc(entryId)}/attributes/${enc(attributeId)}`,
        ),
      ),
  );

  // ══════════════════════════════════════════════════════════
  // SHARE LINKS
  // ══════════════════════════════════════════════════════════

  server.tool(
    'crismo_share_create',
    'Create a share link for a diagram.',
    {
      diagramId: z.string().describe('Diagram ID'),
      title: z.string().optional().describe('Share title'),
      snapshot: z.boolean().default(false).describe('Snapshot mode (frozen at current state)'),
      comments: z.boolean().default(true).describe('Allow comments'),
      flags: z.boolean().default(true).describe('Allow element flags'),
      access: z.enum(['public', 'authenticated']).default('public').describe('Access mode'),
      anonymousComments: z.boolean().default(false).describe('Allow anonymous comments (Teams)'),
    },
    async ({ diagramId, title, snapshot, comments, flags, access, anonymousComments }) =>
      withClient((c) =>
        // The friendly tool params map to different API keys. Spreading the
        // raw input meant every option except `title` was silently dropped and
        // the share was created with defaults.
        c.createShare(diagramId, {
          title,
          snapshotMode: snapshot ? 'snapshot' : 'live',
          commentsEnabled: comments,
          flagsEnabled: flags,
          accessMode: access,
          allowAnonymousComments: anonymousComments,
        }),
      ),
  );

  server.tool(
    'crismo_share_list',
    'List share links for a diagram.',
    { diagramId: z.string().describe('Diagram ID') },
    async ({ diagramId }) =>
      withClient((c) => c.request<any>('GET', `/diagrams/${enc(diagramId)}/shares`)),
  );

  server.tool(
    'crismo_share_get',
    'Get share link details.',
    { shareId: z.string().describe('Share ID') },
    async ({ shareId }) =>
      withClient((c) => c.request<any>('GET', `/shares/${enc(shareId)}`)),
  );

  server.tool(
    'crismo_share_deactivate',
    'Deactivate a share link (keeps it but stops access).',
    { shareId: z.string().describe('Share ID') },
    async ({ shareId }) =>
      withClient((c) => c.request<any>('POST', `/shares/${enc(shareId)}/deactivate`)),
  );

  server.tool(
    'crismo_share_delete',
    'Delete a share link permanently.',
    { shareId: z.string().describe('Share ID') },
    async ({ shareId }) =>
      withClient((c) => c.request<any>('DELETE', `/shares/${enc(shareId)}`)),
  );

  // ══════════════════════════════════════════════════════════
  // MILESTONES
  // ══════════════════════════════════════════════════════════

  server.tool(
    'crismo_milestone_list',
    'List milestones (checkpoints) for a diagram.',
    { diagramId: z.string().describe('Diagram ID') },
    async ({ diagramId }) =>
      withClient((c) =>
        c.request<any>('GET', `/diagrams/${enc(diagramId)}/milestones`),
      ),
  );

  server.tool(
    'crismo_milestone_create',
    'Create a checkpoint of the current diagram state.',
    {
      diagramId: z.string().describe('Diagram ID'),
      label: z.string().optional().describe('Milestone label'),
      description: z.string().optional().describe('Description'),
    },
    async ({ diagramId, label, description }) =>
      withClient((c) =>
        c.createMilestone(diagramId, { label, description }),
      ),
  );

  server.tool(
    'crismo_milestone_get',
    'Get milestone details (includes BPMN XML).',
    {
      diagramId: z.string().describe('Diagram ID'),
      milestoneId: z.string().describe('Milestone ID'),
    },
    async ({ diagramId, milestoneId }) =>
      withClient((c) =>
        c.request<any>(
          'GET',
          `/diagrams/${enc(diagramId)}/milestones/${enc(milestoneId)}`,
        ),
      ),
  );

  server.tool(
    'crismo_milestone_restore',
    'Restore a diagram to a milestone (creates an automatic backup first).',
    {
      diagramId: z.string().describe('Diagram ID'),
      milestoneId: z.string().describe('Milestone ID'),
    },
    async ({ diagramId, milestoneId }) =>
      withClient((c) =>
        c.request<any>(
          'POST',
          `/diagrams/${enc(diagramId)}/milestones/${enc(milestoneId)}/restore`,
        ),
      ),
  );

  server.tool(
    'crismo_milestone_compare',
    'Compare two milestones of a diagram.',
    {
      diagramId: z.string().describe('Diagram ID'),
      fromId: z.string().describe('From milestone ID'),
      toId: z.string().describe('To milestone ID'),
    },
    async ({ diagramId, fromId, toId }) =>
      withClient((c) =>
        c.request<any>(
          'GET',
          `/diagrams/${enc(diagramId)}/milestones/compare?from=${enc(fromId)}&to=${enc(toId)}`,
        ),
      ),
  );

  server.tool(
    'crismo_milestone_delete',
    'Delete a milestone.',
    {
      diagramId: z.string().describe('Diagram ID'),
      milestoneId: z.string().describe('Milestone ID'),
    },
    async ({ diagramId, milestoneId }) =>
      withClient((c) =>
        c.request<any>(
          'DELETE',
          `/diagrams/${enc(diagramId)}/milestones/${enc(milestoneId)}`,
        ),
      ),
  );

  return server;
}
