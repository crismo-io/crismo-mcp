export interface CrismoCredentials {
  apiKey: string;
  environment: 'staging' | 'production';
  /**
   * Optional explicit API base URL. When set, overrides the built-in default
   * for the chosen environment. Useful for self-hosted Crismo deployments,
   * preview environments, or working around URL changes.
   *
   * Resolution precedence (highest wins):
   *   1. CRISMO_API_URL environment variable
   *   2. credentials.endpoint (this field)
   *   3. Built-in default for `environment`
   */
  endpoint?: string;
}

/**
 * One stored credential profile. Identity is `tenantId` — re-adding a key
 * for the same tenant overwrites in place. The `slug` is the local handle
 * (auto-derived from `tenantName` on first add, frozen thereafter).
 *
 * `apiKey` is plaintext on disk; do not log or print full keys.
 */
export interface Profile {
  /** Local handle, used in `auth profile use <slug>`. Frozen after creation. */
  slug: string;
  apiKey: string;
  environment: 'staging' | 'production';
  endpoint: string | null;
  /** Tenant identity. Treat as the unique key when matching profiles. */
  tenantId: string;
  /** Tenant display name; refreshed on every login (may diverge from slug). */
  tenantName: string;
  /** ISO 8601 timestamp when this profile was first added. */
  addedAt: string;
  /** ISO 8601 timestamp of the most recent CLI call against this profile, or null. */
  lastUsedAt: string | null;
}

/**
 * v2 credentials store. Single JSON file at `~/.crismo/credentials.json`,
 * containing zero or more profiles plus a pointer to the active one.
 */
export interface V2Credentials {
  version: 2;
  /** Slug of the active profile, or null if none. */
  current: string | null;
  profiles: Record<string, Profile>;
}

/**
 * Response from `GET /tenants/me`. Identity fields are returned for every
 * valid key; `plan` and `createdAt` only for keys whose identity has
 * Admin/Owner role.
 */
export interface Tenant {
  id: string;
  displayName: string;
  name: string;
  plan?: string;
  createdAt?: string | null;
}

export interface DiagramListItem {
  id: string;
  name: string;
  updatedAt: string;
  updatedBy: string;
}

export interface DiagramDSL {
  id: string;
  name: string;
  dsl: string;
  xml?: string;
  positions: Record<string, { x: number; y: number; width: number; height: number }>;
  updatedAt: string;
  updatedBy: string;
}

export interface PatchInput {
  add?: {
    type: string;
    id?: string;
    name: string;
    x?: number;
    y?: number;
    width?: number;
    height?: number;
    lane?: string;
    after?: string;
    attachedTo?: string;
  }[];
  remove?: string[];
  reconnect?: {
    from: string;
    to: string;
    label?: string;
    waypoints?: { x: number; y: number }[];
  }[];
  rename?: { id: string; name: string }[];
  move?: { id: string; x: number; y: number }[];
}

export interface PatchResponse {
  success: boolean;
  applied?: {
    added: string[];
    removed: string[];
    reconnected: number;
    renamed: number;
  };
  validation?: { errors: number; warnings: number; overlaps: number };
  /** Advisory semantic issues (missing start event, overlap, …). Do not block the write. */
  issues?: { rule: string; elementId?: string; message: string; severity?: string }[];
  dsl?: string;
  errors?: { rule: string; elementId?: string; message: string }[];
}

export interface CreateResponse {
  success: boolean;
  diagramId?: string;
  name?: string;
  applied?: {
    added: string[];
    removed: string[];
    reconnected: number;
    renamed: number;
  };
  validation?: { errors: number; warnings: number; overlaps: number };
  /** Advisory semantic issues (missing start event, overlap, …). Do not block the write. */
  issues?: { rule: string; elementId?: string; message: string; severity?: string }[];
  dsl?: string;
  errors?: { rule: string; elementId?: string; message: string }[];
}

export type DiagramCommentStatus = 'open' | 'resolved';
export type DiagramCommentType = 'comment' | 'flag';
export type DiagramCommentSource = 'editor' | 'import' | 'ai';

export interface DiagramComment {
  id: string;
  content: string;
  elementId: string | null;
  elementName: string | null;
  type: DiagramCommentType;
  authorId: string;
  authorDisplayName: string;
  authorEmail?: string | null;
  parentCommentId: string | null;
  status: DiagramCommentStatus;
  resolvedAt: string | null;
  resolvedBy: string | null;
  editedAt: string | null;
  editWindowExpiresAt: string;
  source: DiagramCommentSource;
  sourceShareId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AddCommentInput {
  content: string;
  elementId?: string | null;
  elementName?: string | null;
  type?: DiagramCommentType;
  source?: DiagramCommentSource;
  parentCommentId?: string | null;
}

export interface AddCommentResponse {
  id: string;
  diagramId: string;
  elementId: string | null;
  source: DiagramCommentSource;
  status: DiagramCommentStatus;
  createdAt: string;
}

export interface ListCommentsParams {
  status?: 'open' | 'resolved' | 'all';
  source?: DiagramCommentSource | 'all';
  element?: string;
  limit?: number;
  cursor?: string;
}

export interface ListCommentsResponse {
  comments: DiagramComment[];
  nextCursor: string | null;
}

export interface AuthStatus {
  authenticated: boolean;
  environment: string;
  keyPrefix: string;
  tenantId?: string;
  permissions?: string[];
  identity?: { type: string; name: string };
  /** Signed-in Crismo staff with at least one granted workspace (staff multi-workspace). */
  multiWorkspace?: boolean;
  /** The workspace this call acted in, when the call named one. */
  workspace?: { id: string; name: string; home: boolean };
}

// ── Mutating-operation inputs ───────────────────────────────────────
//
// These interfaces ARE the wire contract. Every mutating operation gets a
// typed input so CLI and MCP cannot disagree about the body they send.
//
// WHY THIS EXISTS: CLI and MCP each hand-rolled `client.request(method, path,
// {..})` for the same operations — two copies of every body, and four of them
// had drifted from what the API destructures:
//
//   dict_link_element   sent `dictId`       API reads `dictionaryId`   -> 400
//   attr_set_element    sent `dictEntries`  API reads `dictionaryEntryIds`
//   attr_set_entry      sent `dictEntries`  API reads `dictionaryEntryIds`
//   share_create        sent snapshot/comments/flags/access/anonymousComments
//                       API reads snapshotMode/commentsEnabled/flagsEnabled/
//                                 accessMode/allowAnonymousComments
//
// The last three returned `success: true` while writing nothing, because the
// API coerces missing fields to null and does not validate that anything was
// supplied. Only reading the value back reveals the failure.
//
// Field names below MUST match the API handler's `req.body` destructuring.
// Friendly caller-facing names (MCP's `dictEntries`, `snapshot`, `parent`)
// are mapped to these ONCE, inside the client method.

/** POST /diagrams/:id/elements/:elementId/links */
export interface LinkElementToEntryInput {
  entryId: string;
  /** NOTE: `dictionaryId`, not `dictId` — see dictionaryApi.createElementLinkHandler */
  dictionaryId: string;
}

/**
 * POST /diagrams/:id/elements/:elementId/attributes
 * POST /dictionaries/:dictId/entries/:entryId/attributes
 */
export interface SetAttributeValueInput {
  attributeId: string;
  /** Local-typed attributes (text/number/enum/date/url/boolean). */
  value?: string | number | boolean;
  /** Dictionary-typed attributes. NOTE: `dictionaryEntryIds`, not `dictEntries`. */
  dictionaryEntryIds?: string[];
}

/** POST /diagrams/:id/share */
export interface CreateShareInput {
  title?: string;
  snapshotMode?: 'snapshot' | 'live';
  commentsEnabled?: boolean;
  flagsEnabled?: boolean;
  accessMode?: 'public' | 'authenticated';
  allowAnonymousComments?: boolean;
}

/** POST /diagrams/:id/links (process links between diagrams) */
export interface CreateProcessLinkInput {
  elementId: string;
  targetDiagramId: string;
}

/** POST /value-chains/:id/segments */
export interface AddSegmentInput {
  name: string;
  description?: string;
  color?: string;
  level?: string;
  /** NOTE: `parentId`, not `parent`. */
  parentId?: string;
}

/** POST /dictionaries/:id/entries */
export interface AddDictionaryEntryInput {
  term: string;
  definition?: string;
  /**
   * An ARRAY on the wire. The handler stores `synonyms || []` verbatim, so a
   * comma-joined string is persisted as a string and the field is malformed.
   * MCP sent `synonyms?.join(',')` while the CLI sent the array — a fifth
   * drift, found while migrating both to this method.
   */
  synonyms?: string[];
}

/**
 * PUT /dictionaries/:id/entries/:entryId
 *
 * Patch semantics: only the fields supplied are written. The handler spreads
 * `req.body`, strips `id`/`tenantId`/`dictionaryId`, and calls a Firestore
 * `.update()` — so an explicit `undefined` would throw server-side, and every
 * optional must be OMITTED rather than sent as undefined.
 *
 * `normalizedTerm` is derived server-side (`term.toLowerCase()`) whenever
 * `term` is present. Never send it: it is not a caller-controlled field, and
 * sending a stale one is how search silently stops matching an entry.
 *
 * Supplying nothing is rejected client-side. The handler would still write
 * `updatedAt` and answer `success: true`, which is indistinguishable from a
 * real edit at the call site — the exact shape of the silent-success failures
 * this contract layer exists to stop.
 */
export interface UpdateDictionaryEntryInput {
  term?: string;
  definition?: string;
  /** An ARRAY, for the same reason as AddDictionaryEntryInput.synonyms. */
  synonyms?: string[];
}

/** POST /diagrams/:id/milestones */
export interface CreateMilestoneInput {
  label?: string;
  description?: string;
  triggerType?: string;
}

/** POST /value-chains */
export interface CreateValueChainInput {
  name: string;
  description?: string;
  type?: 'core' | 'support';
  template?: string;
}

/** PUT /value-chains/:id */
export interface UpdateValueChainInput {
  name?: string;
  description?: string;
  status?: 'draft' | 'active' | 'archived';
}

/** POST /dictionaries */
export interface CreateDictionaryInput {
  name: string;
  description?: string;
}

/**
 * POST /attributes — attribute DEFINITION.
 *
 * Caller-facing names differ from the wire deliberately (`valueType`,
 * `targetDictionary`, `sourceDictionary`, `selection` read better in a tool
 * schema). The mapping lives in `createAttribute`; posting the raw friendly
 * shape previously created malformed attributes with no dictionary target.
 */
export interface CreateAttributeInput {
  name: string;
  /** Local value type: text | number | enum | date | url | boolean. `select` is a legacy alias for `enum`. */
  localType?: string;
  scope?: 'element' | 'process' | 'dictionary';
  description?: string;
  options?: string[];
  elementTypes?: string[];
  required?: boolean;
  /** `local` = inline value, `dictionary` = references dictionary entries. */
  valueType?: 'local' | 'dictionary';
  /** Required when scope = dictionary. Wire name: targetDictionaryId. */
  targetDictionary?: string;
  /** Required when valueType = dictionary. Wire name: dictionaryId. */
  sourceDictionary?: string;
  /** Wire name: cardinality. */
  selection?: 'single' | 'multiple';
}
