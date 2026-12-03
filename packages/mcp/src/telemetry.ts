/**
 * Error reporting for @crismo-io/mcp (Sentry project crismo/crismo-mcp, EU).
 *
 * WHY: the MCP runs on the user's machine. Its failures — "No Crismo Cloud
 * credentials found" while auth_status says OK, calls that hang, network
 * errors, timeouts — never reach the Crismo API, so nothing on our side can
 * see them. This reports FAILED tool calls (and slow ones) only.
 *
 * ON BY DEFAULT, EASY TO TURN OFF:
 *   CRISMO_TELEMETRY=0 (or false/off/no)   or   DO_NOT_TRACK=1
 * Also off when CI, NODE_ENV=test or VITEST is set. One line on stderr at
 * startup says it is on and how to turn it off.
 *
 * WHAT IS SENT (and nothing else — enforced by telemetry.test.ts):
 *   tool name, error kind (http / network / timeout / credentials / other),
 *   HTTP status, a sanitised error message, error class, stack frames with
 *   FILE NAMES ONLY (no directories → no usernames), MCP version, Node
 *   version, OS platform, API environment (production/staging), a one-way
 *   hash of the tenant id, call duration bucket.
 * NEVER: tool arguments or results (diagram XML, attribute values, names),
 *   API keys, paths, hostnames, emails, response bodies.
 *
 * Zero dependencies: one HTTPS POST per event to Sentry's envelope endpoint.
 */
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AsyncLocalStorage } from 'node:async_hooks';

const DSN = 'https://4c77db2cdbc90eef9c5fbd1f68e812c3@o4509643814404096.ingest.de.sentry.io/4512018626510928';
const SEND_TIMEOUT_MS = 3000;
export const SLOW_CALL_MS = 30_000;

// ── switches ───────────────────────────────────────────────────────────────

const OFF = new Set(['0', 'false', 'off', 'no']);
const ON = new Set(['1', 'true', 'yes']);

export function telemetryEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.CRISMO_TELEMETRY && OFF.has(env.CRISMO_TELEMETRY.toLowerCase())) return false;
  if (env.DO_NOT_TRACK && ON.has(env.DO_NOT_TRACK.toLowerCase())) return false;
  if (env.CRISMO_TELEMETRY && ON.has(env.CRISMO_TELEMETRY.toLowerCase())) return true; // explicit opt-in wins over CI/test
  if (env.CI || env.NODE_ENV === 'test' || env.VITEST) return false;
  return true;
}

// ── version (written into package.json only at release time) ───────────────

let cachedVersion: string | undefined;
export function mcpVersion(): string {
  if (cachedVersion) return cachedVersion;
  try {
    let dir = dirname(fileURLToPath(import.meta.url));
    for (let i = 0; i < 4; i++) {
      try {
        const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
        if (pkg?.name === '@crismo-io/mcp' && pkg.version) return (cachedVersion = String(pkg.version));
      } catch { /* keep walking up */ }
      dir = dirname(dir);
    }
  } catch { /* fall through */ }
  return (cachedVersion = '0.0.0-dev');
}

// ── sanitising ─────────────────────────────────────────────────────────────

/** Strip anything that might be user content, a secret or a local path. */
export function sanitize(text: string): string {
  return String(text)
    .replace(/crismo_[A-Za-z0-9_-]+/g, '<api-key>')
    .replace(/Bearer\s+\S+/gi, 'Bearer <redacted>')
    .replace(/<[^>]*>?/g, '<xml>')
    .replace(/"[^"]*"|'[^']*'|“[^”]*”/g, '"…"')
    .replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, '<email>')
    .replace(/(?:[A-Za-z]:)?(?:[\\/][\w .@~-]+){2,}/g, '<path>')
    .replace(/https?:\/\/[^\s)]+/g, '<url>')
    .replace(/\b[A-Za-z0-9]{20}\b/g, '<id>')
    .slice(0, 200);
}

export type ErrorKind = 'http' | 'network' | 'timeout' | 'credentials' | 'other';

export function classify(err: unknown): { kind: ErrorKind; status?: number; message: string } {
  const raw = err instanceof Error ? err.message : String(err);
  const http = raw.match(/Crismo Cloud API (?:transient )?error \((\d{3})\)/);
  // HTTP: the response body is NOT kept — the API reports its own side now.
  if (http) return { kind: 'http', status: Number(http[1]), message: `Crismo Cloud API error (${http[1]})` };
  if (/timed out/i.test(raw)) return { kind: 'timeout', message: sanitize(raw) };
  if (/No Crismo Cloud credentials|credentials|profile .* not found/i.test(raw)) return { kind: 'credentials', message: sanitize(raw) };
  if (err instanceof TypeError || /fetch failed|ECONN|ENOTFOUND|EAI_AGAIN|socket/i.test(raw)) return { kind: 'network', message: sanitize(raw) };
  return { kind: 'other', message: sanitize(raw) };
}

/** Stack frames with the FILE NAME only (directories can contain usernames). */
export function frames(stack: string | undefined) {
  if (!stack) return [];
  const out: { filename: string; function: string; lineno?: number; in_app: boolean }[] = [];
  for (const line of stack.split('\n').slice(1, 30)) {
    const m = line.match(/^\s*at (?:(.+?) \()?(.+?):(\d+):\d+\)?$/);
    if (!m) continue;
    const full = m[2].replace(/^file:\/\//, '');
    const base = full.split(/[\\/]/).pop() || 'unknown';
    out.push({ function: m[1] || '<anonymous>', filename: base, lineno: Number(m[3]), in_app: !/node_modules|^node:/.test(full) });
  }
  return out.reverse();
}

export function tenantHash(apiKey: string | undefined): string | undefined {
  const m = apiKey?.match(/^crismo_([A-Za-z0-9-]+)_/);
  return m ? createHash('sha256').update(m[1]).digest('hex').slice(0, 12) : undefined;
}

function durationBucket(ms: number): string {
  if (ms < 1000) return '<1s';
  if (ms < 5000) return '1-5s';
  if (ms < 20000) return '5-20s';
  if (ms < 60000) return '20-60s';
  if (ms < 180000) return '1-3min';
  return '>3min';
}

// ── events ─────────────────────────────────────────────────────────────────

export interface EventContext {
  tool: string;
  durationMs: number;
  environment?: string;
  apiKey?: string;
}

/** Set by initTelemetry: tags on every event (hosted: surface=hosted, revision). */
let globalTags: Record<string, string> = {};

function base(ctx: EventContext, level: 'error' | 'warning'): Record<string, unknown> {
  return {
    event_id: randomUUID().replace(/-/g, ''),
    timestamp: Date.now() / 1000,
    platform: 'node',
    level,
    logger: globalTags.surface === 'hosted' ? 'crismo-mcp-hosted' : 'crismo-mcp',
    release: `crismo-mcp@${mcpVersion()}`,
    environment: ctx.environment || 'production',
    transaction: ctx.tool,
    contexts: { runtime: { name: 'node', version: process.version }, os: { name: process.platform } },
  };
}

export function toolErrorEvent(err: unknown, ctx: EventContext): Record<string, unknown> {
  const c = classify(err);
  const e = err instanceof Error ? err : undefined;
  const th = tenantHash(ctx.apiKey);
  return {
    // A 4xx is the API refusing on purpose (role, revoked, not found): worth
    // seeing, not an outage. 5xx, network, timeouts stay errors.
    ...base(ctx, c.kind === 'http' && c.status !== undefined && c.status < 500 ? 'warning' : 'error'),
    fingerprint: ['mcp', ctx.tool, c.kind, String(c.status ?? ''), c.kind === 'http' ? '' : c.message],
    tags: {
      ...globalTags,
      tool: ctx.tool,
      error_kind: c.kind,
      ...(c.status && { http_status: String(c.status) }),
      duration: durationBucket(ctx.durationMs),
      mcp_version: mcpVersion(),
      ...(th && { tenant_hash: th }),
    },
    exception: {
      values: [{
        type: e?.name || 'Error',
        value: c.message,
        stacktrace: { frames: frames(e?.stack) },
        mechanism: { type: 'mcp-tool', handled: true },
      }],
    },
  };
}

export function slowCallEvent(ctx: EventContext): Record<string, unknown> {
  const th = tenantHash(ctx.apiKey);
  return {
    ...base(ctx, 'warning'),
    fingerprint: ['mcp', 'slow-call', ctx.tool],
    message: { formatted: `Slow tool call: ${ctx.tool} took ${Math.round(ctx.durationMs / 1000)}s` },
    tags: { ...globalTags, tool: ctx.tool, duration: durationBucket(ctx.durationMs), mcp_version: mcpVersion(), ...(th && { tenant_hash: th }) },
  };
}

/**
 * A server-level event (hosted MCP: transport failure, 5xx, unexpected 4xx).
 * The caller passes only fixed strings and sanitised text; `error` contributes
 * its sanitised message and file-name-only stack frames.
 */
export function serverEvent(i: {
  level: 'error' | 'warning';
  message: string;
  fingerprint: string[];
  tags?: Record<string, string>;
  error?: unknown;
  environment?: string;
}): Record<string, unknown> {
  const e = i.error instanceof Error ? i.error : undefined;
  return {
    ...base({ tool: 'server', durationMs: 0, environment: i.environment }, i.level),
    transaction: i.fingerprint[0] || 'server',
    fingerprint: ['mcp-server', ...i.fingerprint],
    tags: { ...globalTags, ...(i.tags || {}), mcp_version: mcpVersion() },
    ...(e
      ? { exception: { values: [{ type: e.name || 'Error', value: sanitize(`${i.message}: ${e.message}`), stacktrace: { frames: frames(e.stack) }, mechanism: { type: 'mcp-server', handled: true } }] } }
      : { message: { formatted: sanitize(i.message) } }),
  };
}

/** Send a server-level event (no-op unless telemetry is on). */
export function captureServerEvent(event: Record<string, unknown>): void {
  dispatch(event);
}

/** Events queued or in flight (hosted: hold the response until they are sent). */
export function pendingEvents(): number {
  return pending.size;
}

// ── transport ──────────────────────────────────────────────────────────────

const pending = new Set<Promise<unknown>>();

export function parseDsn(dsn: string) {
  const u = new URL(dsn);
  return { host: u.host, projectId: u.pathname.replace(/^\//, ''), key: u.username };
}

export type Sender = (event: Record<string, unknown>) => Promise<boolean>;

export const sendEnvelope: Sender = async (event) => {
  try {
    const d = parseDsn(DSN);
    const body = `${JSON.stringify({ event_id: event.event_id, sent_at: new Date().toISOString(), dsn: DSN })}\n${JSON.stringify({ type: 'event' })}\n${JSON.stringify(event)}\n`;
    const r = await fetch(`https://${d.host}/api/${d.projectId}/envelope/`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-sentry-envelope',
        'X-Sentry-Auth': `Sentry sentry_version=7, sentry_key=${d.key}, sentry_client=crismo-mcp/${mcpVersion()}`,
      },
      body,
      signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
    });
    return r.ok;
  } catch {
    return false;
  }
};

let sender: Sender = sendEnvelope;
let enabled = false;

/** Test hook. */
export function _setSender(s: Sender, on = true): void { sender = s; enabled = on; }

function track(work: Promise<unknown>): void {
  const p: Promise<unknown> = work.catch(() => false).finally(() => pending.delete(p));
  pending.add(p);
}

function dispatch(event: Record<string, unknown>): void {
  if (!enabled) return;
  track(sender(event));
}

export async function flush(timeoutMs = 2000): Promise<void> {
  await Promise.race([Promise.allSettled([...pending]), new Promise((r) => setTimeout(r, timeoutMs))]);
}

// ── per-call context ───────────────────────────────────────────────────────

interface CallCtx { tool: string; start: number; reported: boolean }
const als = new AsyncLocalStorage<CallCtx>();

let credInfo: () => Promise<{ environment?: string; apiKey?: string }> = async () => ({});

/** Called once by the bin. Returns whether reporting is on. */
export function initTelemetry(opts: {
  env?: NodeJS.ProcessEnv;
  credentials?: () => Promise<{ environment?: string; apiKey?: string }>;
  notice?: (line: string) => void;
  /** Tags on every event, e.g. { surface: 'hosted', revision }. */
  tags?: Record<string, string>;
} = {}): boolean {
  enabled = telemetryEnabled(opts.env);
  if (opts.credentials) credInfo = opts.credentials;
  globalTags = { ...(opts.tags || {}) };
  if (enabled) {
    (opts.notice ?? ((l) => process.stderr.write(`${l}\n`)))(
      `[crismo-mcp ${mcpVersion()}] Error reporting is on (failed tool calls only, no diagram content). Set CRISMO_TELEMETRY=0 to turn it off.`,
    );
  }
  return enabled;
}

async function ctxFor(tool: string, start: number): Promise<EventContext> {
  let c: { environment?: string; apiKey?: string } = {};
  try { c = await credInfo(); } catch { /* reporting must never fail a call */ }
  return { tool, durationMs: Date.now() - start, environment: c.environment, apiKey: c.apiKey };
}

/** Report an error raised inside the current tool call (no-op outside one). */
export function reportToolError(err: unknown): void {
  if (!enabled) return;
  const call = als.getStore();
  if (!call || call.reported) return;
  call.reported = true;
  // Track it in `pending` right away (not only after ctxFor resolves) so a
  // hosted server holding its response until pendingEvents() === 0 sees it.
  track(ctxFor(call.tool, call.start).then((c) => sender(toolErrorEvent(err, c))));
}

/** Wrap a tool callback: run it inside a call context and report slow calls / thrown errors. */
export function instrumentTool<A extends unknown[], R>(tool: string, cb: (...a: A) => Promise<R> | R) {
  return async (...args: A): Promise<R> => {
    const call: CallCtx = { tool, start: Date.now(), reported: false };
    return als.run(call, async () => {
      try {
        return await cb(...args);
      } catch (err) {
        reportToolError(err);
        throw err;
      } finally {
        const ms = Date.now() - call.start;
        if (enabled && ms >= SLOW_CALL_MS) void ctxFor(tool, call.start).then((c) => dispatch(slowCallEvent(c)));
      }
    });
  };
}

/** Last-resort handlers: report, flush, then exit like Node would. */
export function installCrashHandlers(): void {
  if (!enabled) return;
  const onFatal = async (err: unknown) => {
    try { dispatch(toolErrorEvent(err, await ctxFor('process', Date.now()))); } catch { /* ignore */ }
    await flush(1500);
    process.exit(1);
  };
  process.on('uncaughtException', onFatal);
  process.on('unhandledRejection', onFatal);
}
