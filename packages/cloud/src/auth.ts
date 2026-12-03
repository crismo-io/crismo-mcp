import { readFile, writeFile, mkdir, unlink, rename, chmod, stat } from 'fs/promises';
import { existsSync } from 'fs';
import { homedir } from 'os';
import { join } from 'path';
import type { CrismoCredentials, Profile, V2Credentials } from './types.js';
import { parseTenantPrefix, slugify, disambiguateSlug } from './util/parse-key.js';

const DEFAULT_CREDENTIALS_DIR = join(homedir(), '.crismo');

/**
 * Honour a `CRISMO_CREDENTIALS_DIR` env-var override on every disk read/write.
 * Useful for testing (sandbox dir per test) and for power users who want to
 * keep their credentials outside `~/.crismo`. The explicit `credentialsDir`
 * argument still wins when passed.
 */
const CREDENTIALS_DIR_ENV = 'CRISMO_CREDENTIALS_DIR';

function resolveCredentialsDir(credentialsDir?: string): string {
  if (credentialsDir) return credentialsDir;
  const fromEnv = process.env[CREDENTIALS_DIR_ENV]?.trim();
  if (fromEnv) return fromEnv;
  return DEFAULT_CREDENTIALS_DIR;
}

/**
 * Built-in default API URLs per environment. These are the public Crismo
 * Cloud endpoints. To target a different endpoint (self-hosted, preview,
 * different region), set CRISMO_API_URL or `crismo auth set-endpoint`.
 */
const DEFAULT_ENDPOINTS: Record<'staging' | 'production', string> = {
  staging: 'https://api-2cyu3tldpq-ew.a.run.app',
  // Stable custom domain (Cloud Run domain mapping to the `api` service). The
  // raw Cloud Run URL (api-rp2mv7j6oq-ew.a.run.app) still works for older
  // installs but can change after redeploys (MCP/API hardening WP6 / R4).
  production: 'https://api.crismo.io',
};

const ENV_VAR_OVERRIDE = 'CRISMO_API_URL';
const API_KEY_ENV = 'CRISMO_API_KEY';
const ENVIRONMENT_ENV = 'CRISMO_ENVIRONMENT';
const STORE_FILENAME = 'credentials.json';

// ── v2 store I/O ──────────────────────────────────────────────────────────

function storePath(credentialsDir?: string): string {
  return join(resolveCredentialsDir(credentialsDir), STORE_FILENAME);
}

/**
 * Read the credentials file, migrating v1 → v2 transparently.
 *
 * Returns an empty v2 store when the file does not exist. The returned
 * value reflects the in-memory shape after migration; the on-disk file is
 * NOT rewritten until the next `saveStore()`.
 */
export async function loadStore(credentialsDir?: string): Promise<V2Credentials> {
  const file = storePath(credentialsDir);
  if (!existsSync(file)) {
    return { version: 2, current: null, profiles: {} };
  }
  // Tighten a store written by an older version (0644 file / 0755 dir) on
  // first read, without waiting for the next save. Best effort.
  await tightenPermissions(resolveCredentialsDir(credentialsDir), file);
  const text = await readFile(file, 'utf-8');
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    // Corrupt file. Behave as empty so the user can recover with
    // `auth profile add`, but NEVER let the next save overwrite it: the other
    // profiles' keys would be gone for good. Move it aside and say where.
    const backup = `${file}.corrupt-${new Date().toISOString().replace(/[:.]/g, '-')}`;
    try {
      await rename(file, backup);
      process.stderr.write(
        `crismo: credentials file was corrupt (not valid JSON). It was moved to ${backup} ` +
        `and is ignored; re-add your profile with "crismo auth profile add".\n`,
      );
    } catch {
      process.stderr.write(`crismo: credentials file ${file} is corrupt (not valid JSON) and is ignored.\n`);
    }
    return { version: 2, current: null, profiles: {} };
  }
  return migrate(raw);
}

const IS_WINDOWS = process.platform === 'win32';

/**
 * Make the store owner-only: dir 0700, file 0600. The file holds long-lived
 * readwrite API keys; the default umask left it world-readable (0644).
 * No-op on Windows (POSIX modes do not apply; the profile dir ACL governs).
 */
async function tightenPermissions(dir: string, file?: string): Promise<void> {
  if (IS_WINDOWS) return;
  try {
    if ((await stat(dir)).mode & 0o077) await chmod(dir, 0o700);
  } catch { /* best effort */ }
  if (!file) return;
  try {
    if ((await stat(file)).mode & 0o077) await chmod(file, 0o600);
  } catch { /* best effort */ }
}

let tmpCounter = 0;

/**
 * Persist the credentials store, owner-only and atomically: write a temp file
 * (created 0600) in the same directory, then rename it over the store. A
 * crash or a concurrent save can never leave a half-written file behind.
 */
export async function saveStore(
  store: V2Credentials,
  credentialsDir?: string,
): Promise<void> {
  const dir = resolveCredentialsDir(credentialsDir);
  if (!existsSync(dir)) await mkdir(dir, { recursive: true, mode: 0o700 });
  await tightenPermissions(dir);
  const file = storePath(credentialsDir);
  const tmp = `${file}.${process.pid}.${Date.now()}.${tmpCounter++}.tmp`;
  try {
    await writeFile(tmp, JSON.stringify(store, null, 2), { encoding: 'utf-8', mode: 0o600 });
    await rename(tmp, file);
  } catch (err) {
    await unlink(tmp).catch(() => {});
    throw err;
  }
  await tightenPermissions(dir, file);
}

/**
 * Lossless v1 → v2 migration. The legacy single-credential file becomes a
 * one-profile store with slug `default`.
 */
export function migrate(raw: unknown): V2Credentials {
  if (raw && typeof raw === 'object' && (raw as { version?: unknown }).version === 2) {
    return normaliseStore(raw as V2Credentials);
  }
  if (raw && typeof raw === 'object' && (raw as { apiKey?: unknown }).apiKey) {
    const legacy = raw as CrismoCredentials;
    const tenantId = parseTenantPrefix(legacy.apiKey);
    const now = new Date().toISOString();
    const profile: Profile = {
      slug: 'default',
      apiKey: legacy.apiKey,
      environment: legacy.environment ?? 'production',
      endpoint: legacy.endpoint ?? null,
      tenantId,
      tenantName: tenantId,
      addedAt: now,
      lastUsedAt: now,
    };
    return { version: 2, current: 'default', profiles: { default: profile } };
  }
  return { version: 2, current: null, profiles: {} };
}

/**
 * Normalise a v2-shaped object: tolerate missing `current` or unexpected
 * extra fields, drop profiles missing required fields.
 */
function normaliseStore(store: V2Credentials): V2Credentials {
  const profiles: Record<string, Profile> = {};
  for (const [slug, p] of Object.entries(store.profiles ?? {})) {
    if (!p || typeof p !== 'object' || !('apiKey' in p)) continue;
    profiles[slug] = {
      slug,
      apiKey: p.apiKey,
      environment: p.environment ?? 'production',
      endpoint: p.endpoint ?? null,
      tenantId: p.tenantId ?? parseTenantPrefix(p.apiKey),
      tenantName: p.tenantName ?? p.tenantId ?? parseTenantPrefix(p.apiKey),
      addedAt: p.addedAt ?? new Date().toISOString(),
      lastUsedAt: p.lastUsedAt ?? null,
    };
  }
  const current = store.current && profiles[store.current] ? store.current : null;
  return { version: 2, current, profiles };
}

// ── Profile CRUD (operate on the loaded store) ───────────────────────────

/** Return the active profile, or null if none. */
export function getActive(store: V2Credentials): Profile | null {
  return store.current ? store.profiles[store.current] ?? null : null;
}

/** Find a profile whose `tenantId` matches. */
export function findProfileByTenantId(
  store: V2Credentials,
  tenantId: string,
): Profile | null {
  for (const p of Object.values(store.profiles)) {
    if (p.tenantId === tenantId) return p;
  }
  return null;
}

/**
 * Add a new profile or refresh an existing one (matched by tenantId).
 *
 * - If a profile with the same `tenantId` exists: refresh `apiKey`,
 *   `environment`, `endpoint`, `tenantName`, `lastUsedAt`. Slug is
 *   preserved (the user's local handle).
 * - Otherwise: derive a slug from `tenantName` (or use `desiredSlug`),
 *   disambiguate against existing slugs by appending env / numeric suffix,
 *   then insert.
 *
 * Always sets the resolved profile as `current`. Returns the resolved
 * profile (so the caller can print its slug).
 */
export function addOrRefreshProfile(
  store: V2Credentials,
  input: {
    apiKey: string;
    environment: 'staging' | 'production';
    endpoint?: string | null;
    tenantId: string;
    tenantName: string;
    desiredSlug?: string;
  },
): { profile: Profile; refreshed: boolean } {
  const existing = findProfileByTenantId(store, input.tenantId);
  const now = new Date().toISOString();

  if (existing) {
    existing.apiKey = input.apiKey;
    existing.environment = input.environment;
    existing.endpoint = input.endpoint ?? null;
    existing.tenantName = input.tenantName;
    existing.lastUsedAt = now;
    store.current = existing.slug;
    return { profile: existing, refreshed: true };
  }

  const baseSlug = input.desiredSlug ? slugify(input.desiredSlug) : slugify(input.tenantName);
  const slug = disambiguateSlug(baseSlug, input.environment, new Set(Object.keys(store.profiles)));

  const profile: Profile = {
    slug,
    apiKey: input.apiKey,
    environment: input.environment,
    endpoint: input.endpoint ?? null,
    tenantId: input.tenantId,
    tenantName: input.tenantName,
    addedAt: now,
    lastUsedAt: null,
  };
  store.profiles[slug] = profile;
  store.current = slug;
  return { profile, refreshed: false };
}

/** Switch the active profile. Throws if `slug` does not exist. */
export function setActive(store: V2Credentials, slug: string): void {
  if (!store.profiles[slug]) {
    throw new Error(`Profile "${slug}" does not exist. Run "crismo auth profile list" to see available profiles.`);
  }
  store.current = slug;
  store.profiles[slug].lastUsedAt = new Date().toISOString();
}

/**
 * Remove a profile. If `slug` is the active profile, `current` is set to
 * null (no auto-promotion). If `slug` is undefined, removes the active
 * profile. Returns the removed profile, or null if not found.
 */
export function removeProfile(
  store: V2Credentials,
  slug?: string,
): Profile | null {
  const target = slug ?? store.current;
  if (!target) return null;
  const removed = store.profiles[target];
  if (!removed) return null;
  delete store.profiles[target];
  if (store.current === target) store.current = null;
  return removed;
}

/** Rename a profile slug (does NOT change tenant identity). */
export function renameProfile(
  store: V2Credentials,
  oldSlug: string,
  newSlug: string,
): Profile {
  const profile = store.profiles[oldSlug];
  if (!profile) {
    throw new Error(`Profile "${oldSlug}" does not exist.`);
  }
  if (oldSlug === newSlug) return profile;
  if (store.profiles[newSlug]) {
    throw new Error(`Profile "${newSlug}" already exists.`);
  }
  const safeSlug = slugify(newSlug);
  if (safeSlug !== newSlug) {
    throw new Error(
      `Profile slug "${newSlug}" must match [a-z0-9-]+. Suggested: "${safeSlug}".`,
    );
  }
  delete store.profiles[oldSlug];
  profile.slug = newSlug;
  store.profiles[newSlug] = profile;
  if (store.current === oldSlug) store.current = newSlug;
  return profile;
}

/**
 * Convert a Profile to the legacy CrismoCredentials shape used by clients
 * that haven't been migrated to the new types yet.
 */
export function profileToCredentials(profile: Profile): CrismoCredentials {
  const creds: CrismoCredentials = {
    apiKey: profile.apiKey,
    environment: profile.environment,
  };
  if (profile.endpoint) creds.endpoint = profile.endpoint;
  return creds;
}

// ── Backwards-compat shims (operate on the active profile) ────────────────

/**
 * Save API key credentials to credentials.json.
 *
 * **Legacy.** Operates on the active profile (or creates a `default`
 * profile if no profiles exist yet). New code should call
 * {@link addOrRefreshProfile} via `loadStore`/`saveStore` directly so the
 * tenant name can be fetched from the API.
 */
export async function saveCredentials(
  apiKey: string,
  environment: 'staging' | 'production' = 'production',
  credentialsDir?: string,
  endpoint?: string,
): Promise<void> {
  const store = await loadStore(credentialsDir);
  const tenantId = parseTenantPrefix(apiKey);

  // If a profile for this tenant exists, refresh it; otherwise create/update
  // a "default" profile (the v1 behaviour: there's only one slot).
  const existing = findProfileByTenantId(store, tenantId);
  const slug = existing?.slug ?? store.current ?? 'default';
  const now = new Date().toISOString();
  const cleanEndpoint = endpoint && endpoint.trim() !== '' ? endpoint : null;

  store.profiles[slug] = {
    slug,
    apiKey,
    environment,
    endpoint: cleanEndpoint,
    tenantId,
    tenantName: existing?.tenantName ?? tenantId,
    addedAt: existing?.addedAt ?? now,
    lastUsedAt: now,
  };
  store.current = slug;

  await saveStore(store, credentialsDir);
}

/**
 * Credentials supplied through the environment, or `null` if none are set.
 *
 * Hosted MCP configs (Claude Desktop, Smithery) authenticate by injecting
 * CRISMO_API_KEY into the server's environment; they never write a
 * credentials.json. Resolving that here — rather than in any one consumer —
 * is what makes the env path impossible to lose.
 *
 * THIS HAS BEEN LOST THREE TIMES. Each time the lookup was duplicated into a
 * caller instead, and each time the callers that did NOT get the duplicate
 * started answering "No Crismo Cloud credentials found" to every env-var host:
 *
 *   0.4.x  withClient() resolved from disk directly              (fix e0bfea2)
 *   0.5.0  get_diagram diverged the same way
 *   0.6.x  the lookup moved up into mcp/server.ts's buildClient(), so
 *          get_diagram + get_diagram_with_attributes (which call
 *          fromCredentials() directly) broke, AND the entire CLI — 59 call
 *          sites, none of which go through buildClient() — lost env-var auth
 *          outright.
 *
 * Keep it here. `credential-resolution-guard.test.ts` fails the build if any
 * other file reads these variables.
 */
function credentialsFromEnv(): CrismoCredentials | null {
  const apiKey = process.env[API_KEY_ENV]?.trim();
  if (!apiKey) return null;

  const envRaw = (process.env[ENVIRONMENT_ENV] ?? '').trim().toLowerCase();
  const environment: CrismoCredentials['environment'] =
    envRaw === 'staging' ? 'staging' : 'production';

  const creds: CrismoCredentials = { apiKey, environment };
  const endpoint = process.env[ENV_VAR_OVERRIDE]?.trim();
  if (endpoint) creds.endpoint = endpoint;
  return creds;
}

/**
 * Load credentials: environment first, then the active on-disk profile.
 *
 * Returns `null` when neither is present. New code should call
 * {@link loadStore} directly to access multi-profile data.
 */
export async function loadCredentials(
  credentialsDir?: string,
): Promise<CrismoCredentials | null> {
  const fromEnv = credentialsFromEnv();
  if (fromEnv) return fromEnv;

  const store = await loadStore(credentialsDir);
  const profile = getActive(store);
  if (!profile) return null;
  return profileToCredentials(profile);
}

/**
 * Delete credentials.
 *
 * **Legacy semantics:** removes the entire credentials file (every profile),
 * matching v1 behaviour. New code wanting to remove a single profile should
 * use {@link removeProfile} with {@link saveStore}.
 */
export async function clearCredentials(credentialsDir?: string): Promise<void> {
  const file = storePath(credentialsDir);
  if (existsSync(file)) await unlink(file);
}

/**
 * Return the first 15 characters of the API key followed by '...'.
 * Useful for displaying the key without revealing the full value.
 */
export function parseKeyPrefix(apiKey: string): string {
  return apiKey.substring(0, 15) + '...';
}

// ── Endpoint resolution (unchanged from v1) ───────────────────────────────

/**
 * Source of a resolved endpoint. Surfaced in `crismo auth status` so users
 * can tell where the URL came from.
 */
export type EndpointSource = 'env' | 'override' | 'default';

export interface ResolvedEndpoint {
  url: string;
  source: EndpointSource;
}

/**
 * Resolve the effective API base URL with full precedence info.
 *
 * Precedence (highest first):
 *   1. CRISMO_API_URL environment variable
 *   2. credentials.endpoint
 *   3. Built-in default for credentials.environment
 *
 * @param credentialsOrEnv - Either a credentials object or a bare environment
 *                           name (back-compat with the original `getBaseUrl`).
 */
export function resolveEndpoint(
  credentialsOrEnv: CrismoCredentials | 'staging' | 'production',
): ResolvedEndpoint {
  const envOverride = process.env[ENV_VAR_OVERRIDE]?.trim();
  if (envOverride) {
    return { url: checkedEndpoint(envOverride, ENV_VAR_OVERRIDE), source: 'env' };
  }

  if (typeof credentialsOrEnv === 'string') {
    return { url: DEFAULT_ENDPOINTS[credentialsOrEnv], source: 'default' };
  }

  if (credentialsOrEnv.endpoint && credentialsOrEnv.endpoint.trim() !== '') {
    return {
      url: checkedEndpoint(credentialsOrEnv.endpoint, 'the saved endpoint (crismo auth set-endpoint)'),
      source: 'override',
    };
  }

  return { url: DEFAULT_ENDPOINTS[credentialsOrEnv.environment], source: 'default' };
}

// ── Endpoint validation (S4) ──────────────────────────────────────────────

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);
/** Hosts Crismo operates: its domains plus the Google-hosted API runtimes. */
const CRISMO_HOST_SUFFIXES = ['crismo.io', 'crismo.app', 'run.app', 'cloudfunctions.net'];

function isCrismoHost(host: string): boolean {
  return CRISMO_HOST_SUFFIXES.some((s) => host === s || host.endsWith(`.${s}`));
}

/**
 * Check a custom API endpoint before any API key is sent to it.
 *
 * - must be an absolute `https://` URL; `http://` only for loopback
 *   (local emulators), because the key travels in the Authorization header
 * - a host Crismo does not operate is allowed (proxies, self-hosting) but
 *   returned with a warning so the user sees where the key goes
 *
 * Throws on an unacceptable URL. Returns the normalised URL (no trailing slash).
 */
export function validateEndpoint(raw: string): { url: string; warning?: string } {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    throw new Error(`Endpoint "${raw}" is not a valid URL. Use an https:// URL.`);
  }
  const host = u.hostname.toLowerCase();
  if (!host) throw new Error(`Endpoint "${raw}" has no host. Use an https:// URL.`);
  const loopback = LOOPBACK_HOSTS.has(host);
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && loopback)) {
    throw new Error(
      `Endpoint "${raw}" is not allowed: use https:// (http:// only works for localhost), ` +
      'otherwise your API key would be sent unencrypted.',
    );
  }
  const url = stripTrailingSlash(u.toString());
  if (!loopback && !isCrismoHost(host)) {
    return {
      url,
      warning: `Endpoint host "${host}" is not a Crismo domain. Your API key will be sent to it.`,
    };
  }
  return { url };
}

const warnedEndpoints = new Set<string>();

function checkedEndpoint(raw: string, origin: string): string {
  let result: { url: string; warning?: string };
  try {
    result = validateEndpoint(raw);
  } catch (err) {
    throw new Error(`${(err as Error).message} (set via ${origin})`);
  }
  if (result.warning && !warnedEndpoints.has(result.url)) {
    warnedEndpoints.add(result.url);
    process.stderr.write(`crismo: warning: ${result.warning} (set via ${origin})\n`);
  }
  return result.url;
}

/**
 * Return the base URL for the Crismo Cloud API.
 *
 * Accepts either the full credentials object (preferred — honours
 * `credentials.endpoint`) or a bare environment name (back-compat).
 *
 * Use `resolveEndpoint()` if you also need the source label.
 */
export function getBaseUrl(
  credentialsOrEnv: CrismoCredentials | 'staging' | 'production',
): string {
  return resolveEndpoint(credentialsOrEnv).url;
}

/**
 * Default endpoint for an environment, ignoring overrides. Useful when the
 * caller needs to display the built-in URL alongside an override.
 */
export function getDefaultEndpoint(environment: 'staging' | 'production'): string {
  return DEFAULT_ENDPOINTS[environment];
}

function stripTrailingSlash(url: string): string {
  return url.replace(/\/+$/, '');
}
