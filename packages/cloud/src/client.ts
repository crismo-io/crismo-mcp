import { loadCredentials, loadStore, getActive, profileToCredentials, getBaseUrl } from './auth.js';
import { normalizeXmlLayout } from './util/normalize-layout.js';
import { getUserAgent } from './util/user-agent.js';
import type {
  AddCommentInput,
  AddCommentResponse,
  AuthStatus,
  CreateResponse,
  DiagramComment,
  DiagramDSL,
  DiagramListItem,
  ListCommentsParams,
  ListCommentsResponse,
  PatchInput,
  PatchResponse,
  Tenant,
  LinkElementToEntryInput,
  SetAttributeValueInput,
  CreateShareInput,
  CreateProcessLinkInput,
  AddSegmentInput,
  AddDictionaryEntryInput,
  UpdateDictionaryEntryInput,
  CreateMilestoneInput,
  CreateValueChainInput,
  UpdateValueChainInput,
  CreateDictionaryInput,
  CreateAttributeInput,
} from './types.js';

/**
 * Object-form constructor input (preferred). Supports the same fields as
 * the positional constructor plus future-proofing.
 */
export interface CrismoCloudClientOptions {
  apiKey: string;
  environment?: 'staging' | 'production';
  endpoint?: string;
}

/** Request header naming the workspace a call acts in (staff multi-workspace, signed-in callers only). */
export const WORKSPACE_REQUEST_HEADER = 'X-Crismo-Workspace';
/** Response headers echoing the resolved workspace (name is URI-encoded). */
export const WORKSPACE_NAME_RESPONSE_HEADER = 'X-Crismo-Workspace-Name';
export const WORKSPACE_ID_RESPONSE_HEADER = 'X-Crismo-Workspace-Id';

/** A workspace the caller may name per call (GET /auth/workspaces). */
export interface CallerWorkspace {
  id: string;
  name: string;
  role: string;
  home: boolean;
}

/**
 * HTTP client for the Crismo Cloud API.
 * Authenticates with an API key passed as a Bearer token.
 */
export class CrismoCloudClient {
  private apiKey: string;
  private baseUrl: string;
  /**
   * Staff multi-workspace: the workspace (id or name) every request of this
   * client names. Set via {@link withWorkspace}; absent = the token's workspace.
   */
  private workspace: string | null = null;
  private onWorkspace: ((ws: { id: string | null; name: string | null }) => void) | null = null;

  /**
   * Per-request timeout in ms. A single request is aborted after this long.
   * Env override: CRISMO_HTTP_TIMEOUT_MS.
   */
  private static readonly REQUEST_TIMEOUT_MS = Number(
    process.env.CRISMO_HTTP_TIMEOUT_MS ?? 20_000,
  );

  /**
   * Number of retry attempts on timeout / network error / 502-503-504.
   * The first (cold-start) hit to a scaled-to-zero backend can take several
   * seconds or momentarily fail; one silent retry hides that from the caller
   * instead of surfacing an MCP tool-call timeout.
   */
  private static readonly MAX_RETRIES = 2;

  /**
   * Construct a client from an explicit API key.
   *
   * Two call shapes:
   *   new CrismoCloudClient(apiKey)                            // legacy
   *   new CrismoCloudClient(apiKey, env, endpoint?)            // legacy
   *   new CrismoCloudClient({ apiKey, environment, endpoint }) // preferred
   *
   * The object form is what `auth profile add` uses to validate a freshly
   * pasted key (transient client — not persisted to disk).
   */
  constructor(options: CrismoCloudClientOptions);
  constructor(
    apiKey: string,
    environment?: 'staging' | 'production',
    endpoint?: string,
  );
  constructor(
    apiKeyOrOptions: string | CrismoCloudClientOptions,
    environment: 'staging' | 'production' = 'production',
    endpoint?: string,
  ) {
    if (typeof apiKeyOrOptions === 'string') {
      this.apiKey = apiKeyOrOptions;
      this.baseUrl = getBaseUrl({ apiKey: apiKeyOrOptions, environment, endpoint });
    } else {
      const opts = apiKeyOrOptions;
      this.apiKey = opts.apiKey;
      this.baseUrl = getBaseUrl({
        apiKey: opts.apiKey,
        environment: opts.environment ?? 'production',
        endpoint: opts.endpoint,
      });
    }
  }

  /**
   * Create a client from stored credentials on disk.
   *
   * Without arguments, uses the active profile. Pass a profile slug to use
   * a specific stored profile without switching the active one.
   * Throws if the profile is not found.
   */
  static async fromCredentials(profileSlug?: string): Promise<CrismoCloudClient> {
    if (profileSlug) {
      const store = await loadStore();
      const profile = store.profiles[profileSlug];
      if (!profile) {
        throw new Error(
          `Profile "${profileSlug}" not found. Run "crismo auth profile list" to see available profiles.`,
        );
      }
      const creds = profileToCredentials(profile);
      return new CrismoCloudClient(creds.apiKey, creds.environment, creds.endpoint);
    }
    const credentials = await loadCredentials();
    if (!credentials) {
      throw new Error(
        'No Crismo Cloud credentials found. Run "crismo auth profile add --key <key>" to authenticate.',
      );
    }
    return new CrismoCloudClient(
      credentials.apiKey,
      credentials.environment,
      credentials.endpoint,
    );
  }

  /**
   * Act in another workspace (Crismo staff signed in through Claude, with an
   * admin grant for it). Every request names it in the X-Crismo-Workspace
   * header; the API checks access on each call. `onWorkspace` receives the
   * workspace the API resolved (from its response headers).
   */
  withWorkspace(
    workspace: string,
    onWorkspace?: (ws: { id: string | null; name: string | null }) => void,
  ): this {
    this.workspace = workspace;
    this.onWorkspace = onWorkspace ?? null;
    return this;
  }

  /** Workspaces this signed-in staff caller may name (home first). */
  async listWorkspaces(): Promise<CallerWorkspace[]> {
    const r = await this.request<{ workspaces: CallerWorkspace[] }>('GET', '/auth/workspaces');
    return r.workspaces;
  }

  /**
   * Make an authenticated HTTP request to the Crismo Cloud API.
   */
  async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    return (await this.requestWithMeta<T>(method, path, body)).data;
  }

  /**
   * Same as {@link request}, plus the response headers (paging metadata such as
   * `X-Total-Count` / `X-Next-Cursor`). Headers may be absent on older servers.
   */
  async requestWithMeta<T>(
    method: string,
    path: string,
    body?: unknown,
  ): Promise<{ data: T; headers: { get(name: string): string | null } }> {
    const url = `${this.baseUrl}${path}`;
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.apiKey}`,
      'Content-Type': 'application/json',
      'User-Agent': getUserAgent(),
    };
    // Header values must be ASCII; names may not be. The API decodes it.
    if (this.workspace) headers[WORKSPACE_REQUEST_HEADER] = encodeURIComponent(this.workspace);
    const payload = body !== undefined ? JSON.stringify(body) : undefined;

    let lastError: unknown;
    // Only replay a request whose repetition cannot change the outcome (WP4 / R2):
    // a timed-out POST that already committed used to be sent again -> duplicates.
    const replayable = isReplayable(method, path);
    for (let attempt = 0; attempt <= CrismoCloudClient.MAX_RETRIES; attempt++) {
      const controller = new AbortController();
      const timer = setTimeout(
        () => controller.abort(),
        CrismoCloudClient.REQUEST_TIMEOUT_MS,
      );
      try {
        const response = await fetch(url, {
          method,
          headers,
          body: payload,
          signal: controller.signal,
        });

        // Rate limited (WP6): the server did nothing, so any method may be sent

        // again after the wait the server asks for (capped at 30 s).

        if (response.status === 429 && attempt < CrismoCloudClient.MAX_RETRIES) {

          const ra = Number((response as { headers?: { get?(n: string): string | null } }).headers?.get?.('retry-after'));

          const waitMs = Math.min(30_000, Number.isFinite(ra) && ra > 0 ? ra * 1000 : 5_000);

          lastError = new Error(`Crismo Cloud API rate limit reached; retrying after ${Math.round(waitMs / 1000)} s`);

          await new Promise((r) => setTimeout(r, waitMs));

          continue;

        }


        // Retry transient upstream failures (cold start / restart / LB).
        if (
          (response.status === 502 ||
            response.status === 503 ||
            response.status === 504) &&
          attempt < CrismoCloudClient.MAX_RETRIES &&
          replayable
        ) {
          lastError = new Error(
            `Crismo Cloud API transient error (${response.status})`,
          );
          await this.backoff(attempt);
          continue;
        }

        if (!response.ok) {
          const errorText = await response
            .text()
            .catch(() => 'Unknown error');
          throw new Error(
            `Crismo Cloud API error (${response.status}): ${errorText}`,
          );
        }

        const data = (await response.json()) as T;
        const h = (response as { headers?: { get?(n: string): string | null } }).headers;
        if (this.onWorkspace && typeof h?.get === 'function') {
          const rawName = h.get(WORKSPACE_NAME_RESPONSE_HEADER);
          let name: string | null = rawName;
          try { name = rawName ? decodeURIComponent(rawName) : null; } catch { /* keep raw */ }
          this.onWorkspace({ id: h.get(WORKSPACE_ID_RESPONSE_HEADER), name });
        }
        return {
          data,
          headers: { get: (n: string) => (typeof h?.get === 'function' ? h.get(n) : null) },
        };
      } catch (err) {
        // AbortError (timeout) and network errors are retryable.
        const isAbort =
          err instanceof Error &&
          (err.name === 'AbortError' || err.name === 'TimeoutError');
        const isNetwork =
          err instanceof TypeError || // fetch throws TypeError on network fail
          isAbort;
        if (isNetwork && attempt < CrismoCloudClient.MAX_RETRIES && replayable) {
          lastError = isAbort
            ? new Error(
                `Crismo Cloud API request timed out after ${CrismoCloudClient.REQUEST_TIMEOUT_MS}ms`,
              )
            : err;
          await this.backoff(attempt);
          continue;
        }
        if (isNetwork && !replayable) {
          throw new Error(
            `Crismo Cloud API ${method} ${path} did not complete (${isAbort ? 'timed out' : 'network error'}). ` +
            'It was NOT retried because it may already have been applied: read the current state before trying again.',
          );
        }
        if (isAbort) {
          throw new Error(
            `Crismo Cloud API request timed out after ${CrismoCloudClient.REQUEST_TIMEOUT_MS}ms (${CrismoCloudClient.MAX_RETRIES + 1} attempts)`,
          );
        }
        throw err;
      } finally {
        clearTimeout(timer);
      }
    }

    // Exhausted retries on transient upstream statuses.
    throw lastError instanceof Error
      ? lastError
      : new Error('Crismo Cloud API request failed after retries');
  }

  /** Exponential backoff with jitter: ~0.5s, ~1s between attempts. */
  private async backoff(attempt: number): Promise<void> {
    const base = 500 * 2 ** attempt;
    const jitter = Math.floor(Math.random() * 250);
    await new Promise((r) => setTimeout(r, base + jitter));
  }

  /**
   * List all diagrams accessible with the current API key.
   */
  async listDiagrams(): Promise<DiagramListItem[]> {
    // Follow the server's cursor so the list is COMPLETE. The API used to cap
    // at 100 silently (a 121-diagram workspace lost 21); it now pages and says
    // so in X-Total-Count / X-Next-Cursor. An older server sends no headers:
    // one request, same as before.
    const all: DiagramListItem[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < CrismoCloudClient.MAX_LIST_PAGES; page++) {
      const qs: string = cursor ? `?cursor=${encodeURIComponent(cursor)}` : '';
      const { data, headers }: { data: DiagramListItem[]; headers: { get(n: string): string | null } } = await this.requestWithMeta<DiagramListItem[]>('GET', `/diagrams${qs}`);
      all.push(...(Array.isArray(data) ? data : []));
      cursor = headers.get('X-Next-Cursor');
      if (!cursor) return all;
    }
    throw new Error(
      `listDiagrams: stopped after ${CrismoCloudClient.MAX_LIST_PAGES} pages (${all.length} diagrams) — the list is incomplete`,
    );
  }

  /** Safety stop for cursor loops (1000 per page → 50k items). */
  static readonly MAX_LIST_PAGES = 50;

  /**
   * Get a single diagram with DSL content and positions.
   */
  async getDiagram(id: string): Promise<DiagramDSL> {
    return this.request<DiagramDSL>('GET', `/diagrams/${encodeURIComponent(id)}`);
  }

  /**
   * Apply a patch to an existing diagram.
   */
  async patchDiagram(
    id: string,
    patch: PatchInput,
    message?: string,
    engine?: string,
  ): Promise<PatchResponse> {
    const query = engine ? `?engine=${engine}` : '';
    return this.request<PatchResponse>(
      'POST',
      `/diagrams/${encodeURIComponent(id)}/patch${query}`,
      {
        ...(engine === 'xml' ? { xml: normalizeXmlLayout(patch as string) } : { patch }),
        ...(message !== undefined && { message }),
      },
    );
  }

  /**
   * Create a new diagram from a patch.
   */
  async createDiagram(
    name: string,
    patch: PatchInput,
    engine?: string,
  ): Promise<CreateResponse> {
    const query = engine ? `?engine=${engine}` : '';
    return this.request<CreateResponse>('POST', `/diagrams/create${query}`, {
      name,
      ...(engine === 'xml' ? { xml: normalizeXmlLayout(patch as string) } : { patch }),
    });
  }

  /**
   * Replace a diagram's content with complete BPMN 2.0 XML.
   *
   * This is the ONLY write format the API accepts: the structured-patch
   * engines were removed server-side (they corrupted diagrams), and a body
   * without `xml` is rejected with 400. Flow: getDiagram → edit XML → this.
   *
   * `message` and `author` are named options (not positional) on purpose: the
   * MCP once passed `author` into the `message` slot and `message` into the
   * `engine` slot of patchDiagram(), and nothing caught it.
   */
  async updateDiagramXml(
    id: string,
    xml: string,
    opts: { message?: string; author?: string } = {},
  ): Promise<PatchResponse> {
    return this.request<PatchResponse>(
      'POST',
      `/diagrams/${encodeURIComponent(id)}/patch`,
      {
        xml: normalizeXmlLayout(xml),
        ...(opts.message !== undefined && { message: opts.message }),
        ...(opts.author !== undefined && { author: opts.author }),
      },
    );
  }

  /**
   * Create a diagram from complete BPMN 2.0 XML, stored as-is (ids, pools and
   * DI preserved — no server-generated skeleton). Omit `xml` to get a blank
   * diagram. An empty string is NOT "omitted": the API rejects it, so callers
   * meaning "blank" must pass undefined.
   */
  async createDiagramFromXml(
    name: string,
    xml?: string,
    opts: { author?: string } = {},
  ): Promise<CreateResponse> {
    return this.request<CreateResponse>('POST', '/diagrams/create', {
      name,
      ...(xml !== undefined && { xml: normalizeXmlLayout(xml) }),
      ...(opts.author !== undefined && { author: opts.author }),
    });
  }

  /**
   * Get the authentication status and identity info for the current API key.
   */
  async getAuthStatus(): Promise<AuthStatus> {
    return this.request<AuthStatus>('GET', '/auth/status');
  }

  /**
   * Get the tenant the current API key belongs to.
   *
   * Returns identity fields (id, displayName, name) for any valid key.
   * Admin/Owner keys additionally see plan tier and createdAt.
   * Used by `auth profile add` to validate a freshly pasted key and
   * auto-populate the profile's tenant name in one round-trip.
   */
  async getTenant(): Promise<Tenant> {
    return this.request<Tenant>('GET', '/tenants/me');
  }

  /**
   * Delete a diagram.
   */
  async deleteDiagram(id: string): Promise<{ success: boolean; diagramId: string }> {
    return this.request('DELETE', `/diagrams/${encodeURIComponent(id)}`);
  }

  /**
   * Add a comment to a diagram.
   * Permissions: caller must have role above Viewer (any of Contributor/Modeller/Admin/Owner/Member).
   * Read-permission API keys may post comments — commenting is governed by tenant role, not key scope.
   */
  async addComment(diagramId: string, input: AddCommentInput): Promise<AddCommentResponse> {
    return this.request<AddCommentResponse>(
      'POST',
      `/diagrams/${encodeURIComponent(diagramId)}/comments`,
      input,
    );
  }

  /**
   * List comments on a diagram.
   * Permissions: any authenticated key (read or readwrite) may list.
   */
  async listComments(
    diagramId: string,
    params: ListCommentsParams = {},
  ): Promise<ListCommentsResponse> {
    const qs = new URLSearchParams();
    if (params.status) qs.set('status', params.status);
    if (params.source) qs.set('source', params.source);
    if (params.element) qs.set('element', params.element);
    if (params.limit !== undefined) qs.set('limit', String(params.limit));
    if (params.cursor) qs.set('cursor', params.cursor);
    const query = qs.toString();
    const path = `/diagrams/${encodeURIComponent(diagramId)}/comments${query ? '?' + query : ''}`;
    return this.request<ListCommentsResponse>('GET', path);
  }

  /**
   * Resolve (or unresolve) a comment.
   * Permissions: own comments — Contributor+; any comment — Modeller+.
   */
  async resolveComment(
    diagramId: string,
    commentId: string,
    resolved = true,
  ): Promise<DiagramComment> {
    return this.request<DiagramComment>(
      'POST',
      `/diagrams/${encodeURIComponent(diagramId)}/comments/${encodeURIComponent(commentId)}/resolve`,
      { resolved },
    );
  }

  /**
   * Edit a comment (within the 15-minute edit window, by the original author only).
   * AI-source comments cannot be edited (their edit window expires at creation).
   */
  async editComment(
    diagramId: string,
    commentId: string,
    content: string,
  ): Promise<DiagramComment> {
    return this.request<DiagramComment>(
      'PATCH',
      `/diagrams/${encodeURIComponent(diagramId)}/comments/${encodeURIComponent(commentId)}`,
      { content },
    );
  }

  /**
   * Delete a comment.
   * Permissions: own comments — Contributor+; any comment — Modeller+.
   */
  async deleteComment(diagramId: string, commentId: string): Promise<void> {
    await this.request<void>(
      'DELETE',
      `/diagrams/${encodeURIComponent(diagramId)}/comments/${encodeURIComponent(commentId)}`,
    );
  }

  /**
   * Get a diagram with all element attribute values merged inline into the DSL.
   *
   * This is the recommended tool for analysis use cases. One call returns the full
   * process + all attribute values + dictionary term resolution, avoiding the N+1
   * round-trip problem of fetching per-element attributes sequentially.
   *
   * The returned DSL has `{AttrName=value, AttrName=term}` appended to element lines.
   *
   * @param id - Diagram ID
   * @param options.concurrency - Max parallel attribute fetches (default: 16)
   */
  async getDiagramWithAttributes(
    id: string,
    options: { concurrency?: number } = {},
  ): Promise<DiagramDSL & { annotatedDsl: string; processAttributes?: AttributeValue[]; warnings?: string[] }> {
    const concurrency = options.concurrency ?? 16;
    const encId = encodeURIComponent(id);

    // 1) diagram + attribute defs in parallel
    const [diagram, attrDefsResp] = await Promise.all([
      this.getDiagram(id),
      this.request<{ success: boolean; attributes: AttributeDefinition[] }>('GET', '/attributes'),
    ]);

    const attrDefs = attrDefsResp.attributes || [];
    const defById = new Map<string, AttributeDefinition>();
    for (const d of attrDefs) defById.set(d.id, d);

    // 2) extract element IDs from DSL (sigil line format: `- "Name" (id) ...`)
    const elementIds = extractElementIds(diagram.dsl);

    // 3) every value in ONE call (WP4 / R3). The per-element fan-out made one
    //    request per element and swallowed failures, so a partial result
    //    looked complete. Older servers lack the route (404) -> fall back.
    const valuesByElement = new Map<string, AttributeValue[]>();
    const processValues: AttributeValue[] = [];
    const warnings: string[] = [];
    let terms: Record<string, string> | null = null;
    let bulk: { values?: (AttributeValue & { elementId?: string | null })[]; terms?: Record<string, string> } | null = null;
    try {
      bulk = await this.request('GET', `/diagrams/${encId}/attributes`);
    } catch (err) {
      if (!/\(404\)/.test(String((err as Error)?.message ?? err))) throw err;
    }
    if (bulk) {
      for (const v of bulk.values || []) {
        if (v.elementId == null) { processValues.push(v); continue; }
        const list = valuesByElement.get(v.elementId) ?? [];
        list.push(v);
        valuesByElement.set(v.elementId, list);
      }
      terms = bulk.terms ?? null;
    } else {
      let failed = 0;
      await parallelMap(elementIds, concurrency, async (eid) => {
        try {
          const resp = await this.request<{ success: boolean; values: AttributeValue[] }>(
            'GET',
            `/diagrams/${encId}/elements/${encodeURIComponent(eid)}/attributes`,
          );
          if (resp.values && resp.values.length > 0) valuesByElement.set(eid, resp.values);
        } catch {
          failed++;
        }
      });
      if (failed) warnings.push(`attribute values of ${failed} of ${elementIds.length} elements could not be read; the annotation is incomplete`);
    }

    // 4) resolve dictionary entries referenced by any value (the bulk call
    //    already returns the terms; only the fallback path needs this)
    const dictIdsNeeded = new Set<string>();
    for (const values of valuesByElement.values()) {
      for (const v of values) {
        if (v.dictionaryEntryIds && v.dictionaryEntryIds.length > 0) {
          const def = defById.get(v.attributeId);
          if (def?.sourceDictionary) dictIdsNeeded.add(def.sourceDictionary);
        }
      }
    }

    const entryTermsByDict = new Map<string, Map<string, string>>();
    if (terms) {
      const all = new Map(Object.entries(terms));
      for (const d of dictIdsNeeded) entryTermsByDict.set(d, all);
      dictIdsNeeded.clear();
    }
    await parallelMap([...dictIdsNeeded], concurrency, async (dictId) => {
      try {
        const resp = await this.request<{ success: boolean; entries: DictionaryEntry[] }>(
          'GET',
          `/dictionaries/${encodeURIComponent(dictId)}/entries`,
        );
        const map = new Map<string, string>();
        for (const e of resp.entries || []) map.set(e.id, e.term ?? e.name ?? e.id);
        entryTermsByDict.set(dictId, map);
      } catch {
        // ignore — will fall back to entry IDs
      }
    });

    // 5) annotate DSL
    const annotatedDsl = annotateDsl(diagram.dsl, valuesByElement, defById, entryTermsByDict);

    return {
      ...diagram,
      annotatedDsl,
      ...(processValues.length > 0 && { processAttributes: processValues }),
      ...(warnings.length > 0 && { warnings }),
    };
  }

  // ── Mutating operations (typed wire contract) ─────────────────────
  //
  // Every method below OWNS the request body for its endpoint. Callers pass a
  // typed input; the body shape lives here and nowhere else.
  //
  // Before this existed, CLI and MCP each built these bodies by hand and four
  // had drifted from what the API destructures — three of them failing
  // silently with `success: true`. See the input interfaces in types.ts.
  //
  // RULE: adding a mutating endpoint means adding a method here. Do not call
  // `request()` directly from CLI or MCP for a POST/PUT/PATCH; the drift guard
  // test enforces it.

  /** Link a diagram element to a dictionary entry. */
  async linkElementToEntry(
    diagramId: string,
    elementId: string,
    input: LinkElementToEntryInput,
  ): Promise<unknown> {
    return this.request(
      'POST',
      `/diagrams/${encodeURIComponent(diagramId)}/elements/${encodeURIComponent(elementId)}/links`,
      { entryId: input.entryId, dictionaryId: input.dictionaryId },
    );
  }

  /** Unlink a diagram element from a dictionary entry. */
  async unlinkElementFromEntry(
    diagramId: string,
    elementId: string,
    entryId: string,
  ): Promise<unknown> {
    return this.request(
      'DELETE',
      `/diagrams/${encodeURIComponent(diagramId)}/elements/${encodeURIComponent(elementId)}/links/${encodeURIComponent(entryId)}`,
    );
  }

  /**
   * Set an attribute value on a diagram element.
   * Supply `value` for local-typed attributes or `dictionaryEntryIds` for
   * dictionary-typed ones.
   */
  async setElementAttribute(
    diagramId: string,
    elementId: string,
    input: SetAttributeValueInput,
  ): Promise<unknown> {
    return this.request(
      'POST',
      `/diagrams/${encodeURIComponent(diagramId)}/elements/${encodeURIComponent(elementId)}/attributes`,
      buildAttributeBody(input),
    );
  }

  /** Set an attribute value on a dictionary entry. */
  async setEntryAttribute(
    dictId: string,
    entryId: string,
    input: SetAttributeValueInput,
  ): Promise<unknown> {
    return this.request(
      'POST',
      `/dictionaries/${encodeURIComponent(dictId)}/entries/${encodeURIComponent(entryId)}/attributes`,
      buildAttributeBody(input),
    );
  }

  /** Create a share link for a diagram. */
  async createShare(diagramId: string, input: CreateShareInput = {}): Promise<unknown> {
    const body: Record<string, unknown> = {};
    if (input.title !== undefined) body.title = input.title;
    if (input.snapshotMode !== undefined) body.snapshotMode = input.snapshotMode;
    if (input.commentsEnabled !== undefined) body.commentsEnabled = input.commentsEnabled;
    if (input.flagsEnabled !== undefined) body.flagsEnabled = input.flagsEnabled;
    if (input.accessMode !== undefined) body.accessMode = input.accessMode;
    if (input.allowAnonymousComments !== undefined) {
      body.allowAnonymousComments = input.allowAnonymousComments;
    }
    return this.request('POST', `/diagrams/${encodeURIComponent(diagramId)}/share`, body);
  }

  /** Create a process link from a diagram element to another diagram. */
  async createProcessLink(diagramId: string, input: CreateProcessLinkInput): Promise<unknown> {
    return this.request('POST', `/diagrams/${encodeURIComponent(diagramId)}/links`, {
      elementId: input.elementId,
      targetDiagramId: input.targetDiagramId,
    });
  }

  /** Add a segment to a value chain. */
  async addValueChainSegment(vcId: string, input: AddSegmentInput): Promise<unknown> {
    const body: Record<string, unknown> = { name: input.name };
    if (input.description !== undefined) body.description = input.description;
    if (input.color !== undefined) body.color = input.color;
    if (input.level !== undefined) body.level = input.level;
    if (input.parentId !== undefined) body.parentId = input.parentId;
    return this.request('POST', `/value-chains/${encodeURIComponent(vcId)}/segments`, body);
  }

  /** Link a diagram to a value-chain segment. */
  async linkSegmentToDiagram(vcId: string, segmentId: string, diagramId: string): Promise<unknown> {
    return this.request(
      'POST',
      `/value-chains/${encodeURIComponent(vcId)}/segments/${encodeURIComponent(segmentId)}/link`,
      { diagramId },
    );
  }

  /** Add an entry to a dictionary. */
  async addDictionaryEntry(dictId: string, input: AddDictionaryEntryInput): Promise<unknown> {
    const body: Record<string, unknown> = { term: input.term };
    if (input.definition !== undefined) body.definition = input.definition;
    // Must stay an array: the handler persists `synonyms || []` unchanged.
    if (input.synonyms !== undefined) body.synonyms = input.synonyms;
    return this.request('POST', `/dictionaries/${encodeURIComponent(dictId)}/entries`, body);
  }

  /**
   * Update a dictionary entry in place (patch semantics).
   *
   * Only supplied fields are sent. Keys are omitted rather than set to
   * `undefined` because the handler feeds the body straight into a Firestore
   * `.update()`, which rejects undefined values.
   *
   * Throws when called with nothing to change. The API would accept it, write
   * only `updatedAt`, and return `success: true` — a no-op indistinguishable
   * from a real edit, which is precisely the silent-success class this layer
   * exists to prevent.
   *
   * Do not send `normalizedTerm`: the handler derives it from `term`.
   */
  async updateDictionaryEntry(
    dictId: string,
    entryId: string,
    input: UpdateDictionaryEntryInput,
  ): Promise<unknown> {
    const body: Record<string, unknown> = {};
    if (input.term !== undefined) body.term = input.term;
    if (input.definition !== undefined) body.definition = input.definition;
    if (input.synonyms !== undefined) body.synonyms = input.synonyms;
    if (Object.keys(body).length === 0) {
      throw new Error(
        'updateDictionaryEntry: supply at least one of `term`, `definition` or ' +
        '`synonyms`. Sending an empty patch touches only updatedAt while the ' +
        'API reports success.',
      );
    }
    return this.request(
      'PUT',
      `/dictionaries/${encodeURIComponent(dictId)}/entries/${encodeURIComponent(entryId)}`,
      body,
    );
  }

  /** Create a milestone (checkpoint) on a diagram. */
  async createMilestone(diagramId: string, input: CreateMilestoneInput = {}): Promise<unknown> {
    const body: Record<string, unknown> = {};
    if (input.label !== undefined) body.label = input.label;
    if (input.description !== undefined) body.description = input.description;
    if (input.triggerType !== undefined) body.triggerType = input.triggerType;
    return this.request('POST', `/diagrams/${encodeURIComponent(diagramId)}/milestones`, body);
  }

  /** Create a value chain. */
  async createValueChain(input: CreateValueChainInput): Promise<unknown> {
    const body: Record<string, unknown> = { name: input.name };
    if (input.description !== undefined) body.description = input.description;
    if (input.type !== undefined) body.type = input.type;
    if (input.template !== undefined) body.template = input.template;
    return this.request('POST', '/value-chains', body);
  }

  /** Update a value chain. */
  async updateValueChain(id: string, input: UpdateValueChainInput): Promise<unknown> {
    const body: Record<string, unknown> = {};
    if (input.name !== undefined) body.name = input.name;
    if (input.description !== undefined) body.description = input.description;
    if (input.status !== undefined) body.status = input.status;
    return this.request('PUT', `/value-chains/${encodeURIComponent(id)}`, body);
  }

  /** Create a dictionary. */
  async createDictionary(input: CreateDictionaryInput): Promise<unknown> {
    const body: Record<string, unknown> = { name: input.name };
    if (input.description !== undefined) body.description = input.description;
    return this.request('POST', '/dictionaries', body);
  }

  /**
   * Create an attribute definition.
   *
   * The API expects `localType` for local attrs (the UI switches on it, else
   * renders "undefined"), `type: 'dictionary'` for dictionary-valued attrs,
   * and *Id/cardinality wire names. The app's localType vocabulary uses
   * 'enum'; 'select' is accepted as a legacy alias.
   */
  async createAttribute(input: CreateAttributeInput): Promise<unknown> {
    const body: Record<string, unknown> = {
      name: input.name,
      type: input.valueType === 'dictionary' ? 'dictionary' : 'local',
      scope: input.scope,
      description: input.description,
      required: input.required || false,
    };
    if (input.valueType !== 'dictionary') {
      const lt = input.localType || 'text';
      body.localType = lt === 'select' ? 'enum' : lt;
    }
    if (input.options) body.options = input.options;
    if (input.elementTypes) body.elementTypes = input.elementTypes;
    if (input.targetDictionary) body.targetDictionaryId = input.targetDictionary;
    if (input.sourceDictionary) body.dictionaryId = input.sourceDictionary;
    if (input.valueType === 'dictionary') body.cardinality = input.selection || 'single';
    return this.request('POST', '/attributes', body);
  }

  /** Duplicate a value chain. */
  async duplicateValueChain(vcId: string, name?: string): Promise<unknown> {
    return this.request('POST', `/value-chains/${encodeURIComponent(vcId)}/duplicate`, { name });
  }
}

/**
 * Shared body builder for the two attribute-value endpoints.
 *
 * Throws when neither `value` nor `dictionaryEntryIds` is supplied. The API
 * coerces both to null and still returns `success: true` with a valueId, so an
 * empty write is indistinguishable from a real one at the call site — which is
 * exactly how the `dictEntries` drift stayed invisible for weeks. Fail loudly
 * client-side rather than write an empty record.
 */
function buildAttributeBody(input: SetAttributeValueInput): Record<string, unknown> {
  const hasValue = input.value !== undefined;
  const hasEntries = Array.isArray(input.dictionaryEntryIds) && input.dictionaryEntryIds.length > 0;
  if (!hasValue && !hasEntries) {
    throw new Error(
      'setAttribute: supply `value` (local attributes) or `dictionaryEntryIds` ' +
        '(dictionary attributes). Sending neither stores an empty record while ' +
        'the API reports success.',
    );
  }
  const body: Record<string, unknown> = { attributeId: input.attributeId };
  if (hasValue) body.value = input.value;
  if (hasEntries) body.dictionaryEntryIds = input.dictionaryEntryIds;
  return body;
}

// ── types used by getDiagramWithAttributes ─────────────────────

interface AttributeDefinition {
  id: string;
  name: string;
  type: 'local' | 'dictionary';
  localType?: 'text' | 'number' | 'select' | 'date' | 'url' | 'boolean';
  scope?: 'element' | 'process' | 'dictionary';
  sourceDictionary?: string;
  dictionaryId?: string;
  cardinality?: 'single' | 'multiple';
}

interface AttributeValue {
  attributeId: string;
  elementId: string;
  localValue?: string;
  dictionaryEntryIds?: string[] | null;
}

interface DictionaryEntry {
  id: string;
  term?: string;
  name?: string;
}

// ── DSL helpers ────────────────────────────────────────────────

/**
 * Extract element IDs from a DSL document.
 * Element lines match: `<sigil> "<name>" (<id>) ...`
 * where sigil is one of: - # . X + O ~ = * etc.
 */
export function extractElementIds(dsl: string): string[] {
  const ids: string[] = [];
  const seen = new Set<string>();
  const re = /^\s*[^\sa-zA-Z0-9_"]\s+"[^"]*"\s+\(([A-Za-z0-9_\-:]+)\)/;
  for (const line of dsl.split('\n')) {
    const m = re.exec(line);
    if (m && !seen.has(m[1])) {
      ids.push(m[1]);
      seen.add(m[1]);
    }
  }
  return ids;
}

function formatAttributeValue(
  def: AttributeDefinition | undefined,
  value: AttributeValue,
  entryTermsByDict: Map<string, Map<string, string>>,
): string | null {
  if (value.dictionaryEntryIds && value.dictionaryEntryIds.length > 0) {
    const dictId = def?.sourceDictionary;
    const map = dictId ? entryTermsByDict.get(dictId) : undefined;
    const terms = value.dictionaryEntryIds.map((id) => map?.get(id) ?? id);
    return terms.length === 1 ? terms[0] : `[${terms.join(', ')}]`;
  }
  if (value.localValue !== undefined && value.localValue !== null && value.localValue !== '') {
    return value.localValue;
  }
  return null;
}

export function annotateDsl(
  dsl: string,
  valuesByElement: Map<string, AttributeValue[]>,
  defById: Map<string, AttributeDefinition>,
  entryTermsByDict: Map<string, Map<string, string>>,
): string {
  const re = /^(\s*[^\sa-zA-Z0-9_"]\s+"[^"]*"\s+\(([A-Za-z0-9_\-:]+)\)[^\n]*)$/;
  return dsl
    .split('\n')
    .map((line) => {
      const m = re.exec(line);
      if (!m) return line;
      const elementId = m[2];
      const values = valuesByElement.get(elementId);
      if (!values || values.length === 0) return line;

      const parts: string[] = [];
      for (const v of values) {
        const def = defById.get(v.attributeId);
        const name = def?.name ?? v.attributeId;
        const formatted = formatAttributeValue(def, v, entryTermsByDict);
        if (formatted !== null) parts.push(`${name}=${formatted}`);
      }
      if (parts.length === 0) return line;
      return `${line}  {${parts.join(', ')}}`;
    })
    .join('\n');
}

async function parallelMap<T>(
  items: T[],
  concurrency: number,
  fn: (item: T) => Promise<void>,
): Promise<void> {
  let i = 0;
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (true) {
      const idx = i++;
      if (idx >= items.length) return;
      await fn(items[idx]);
    }
  });
  await Promise.all(workers);
}


/**
 * May this request be sent again after a timeout / network error / 5xx
 * without risk of applying it twice? (WP4 / R2)
 *   - GET, PUT, DELETE: yes (reads; full replacement; deleting twice is a no-op)
 *   - POST that REPLACES or UPSERTS: yes — diagram patch (whole-XML replace)
 *     and attribute value set (keyed upsert)
 *   - every other POST (create diagram / entry / share / milestone / link,
 *     push a series point, …): no — a retry after the server committed made a
 *     second copy
 */
export function isReplayable(method: string, path: string): boolean {
  const m = method.toUpperCase();
  if (m === 'GET' || m === 'PUT' || m === 'DELETE') return true;
  if (m !== 'POST') return false;
  const p = path.split('?')[0];
  return /^\/diagrams\/[^/]+\/patch$/.test(p)
    || /^\/diagrams\/[^/]+\/elements\/[^/]+\/attributes$/.test(p)
    || /^\/dictionaries\/[^/]+\/entries\/[^/]+\/attributes$/.test(p);
}
