/**
 * WP1 of the MCP/API hardening plan (crismo-vault mcp-api-hardening.md):
 *   S1  credentials store is owner-only (file 0600, dir 0700), also tightened
 *       when an existing file is too open
 *   S4  the API key is only ever sent over https (http only for loopback)
 *   R5  a corrupt store is backed up, never silently replaced; writes are atomic
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtemp, rm, readFile, writeFile, mkdir, stat, chmod, readdir } from 'fs/promises';
import { join } from 'path';
import { tmpdir } from 'os';
import {
  loadStore,
  saveStore,
  saveCredentials,
  resolveEndpoint,
  validateEndpoint,
} from '../auth.js';
import type { V2Credentials } from '../types.js';

const KEY = 'crismo_acme0001_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const isWindows = process.platform === 'win32';
const mode = async (p: string) => (await stat(p)).mode & 0o777;

function storeWith(apiKey = KEY): V2Credentials {
  return {
    version: 2,
    current: 'acme',
    profiles: {
      acme: {
        slug: 'acme', apiKey, environment: 'production', endpoint: null,
        tenantId: 'acme0001', tenantName: 'Acme', addedAt: '2026-01-01T00:00:00.000Z', lastUsedAt: null,
      },
    },
  };
}

let root: string;
let dir: string;
const savedEnv = process.env.CRISMO_API_URL;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'crismo-wp1-'));
  dir = join(root, '.crismo');
  delete process.env.CRISMO_API_URL;
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
  if (savedEnv === undefined) delete process.env.CRISMO_API_URL;
  else process.env.CRISMO_API_URL = savedEnv;
  vi.restoreAllMocks();
});

describe.skipIf(isWindows)('S1: credentials are owner-only', () => {
  it('saveStore creates the dir 0700 and the file 0600', async () => {
    await saveStore(storeWith(), dir);
    expect(await mode(dir)).toBe(0o700);
    expect(await mode(join(dir, 'credentials.json'))).toBe(0o600);
  });

  it('saveStore tightens an existing world-readable file and dir', async () => {
    await mkdir(dir, { recursive: true, mode: 0o755 });
    await chmod(dir, 0o755);
    await writeFile(join(dir, 'credentials.json'), JSON.stringify(storeWith()), { mode: 0o644 });
    await chmod(join(dir, 'credentials.json'), 0o644);
    await saveStore(storeWith(), dir);
    expect(await mode(dir)).toBe(0o700);
    expect(await mode(join(dir, 'credentials.json'))).toBe(0o600);
  });

  it('loadStore tightens a pre-existing 0644 file on first read (no write needed)', async () => {
    await mkdir(dir, { recursive: true });
    await chmod(dir, 0o755);
    await writeFile(join(dir, 'credentials.json'), JSON.stringify(storeWith()));
    await chmod(join(dir, 'credentials.json'), 0o644);
    const store = await loadStore(dir);
    expect(store.current).toBe('acme');
    expect(await mode(join(dir, 'credentials.json'))).toBe(0o600);
    expect(await mode(dir)).toBe(0o700);
  });

  it('saveCredentials (legacy path used by set-endpoint) also writes 0600', async () => {
    await saveCredentials(KEY, 'production', dir);
    expect(await mode(join(dir, 'credentials.json'))).toBe(0o600);
  });
});

describe('R5: corrupt store is preserved, writes are atomic', () => {
  it('a corrupt file is renamed to credentials.json.corrupt-<ts> and reported', async () => {
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'credentials.json'), '{"version":2, "profiles": {broken');
    const errs: string[] = [];
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk: any) => { errs.push(String(chunk)); return true; });

    const store = await loadStore(dir);
    expect(store.profiles).toEqual({});

    const files = await readdir(dir);
    const backup = files.find((f) => f.startsWith('credentials.json.corrupt-'));
    expect(backup).toBeDefined();
    expect(await readFile(join(dir, backup!), 'utf-8')).toBe('{"version":2, "profiles": {broken');
    expect(files).not.toContain('credentials.json');
    expect(errs.join('')).toMatch(/corrupt/i);
    expect(errs.join('')).toContain(backup!);
  });

  it('saving after a corrupt load does not destroy the backup', async () => {
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'credentials.json'), 'not json');
    vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const store = await loadStore(dir);
    await saveStore({ ...store, ...storeWith() }, dir);
    const files = await readdir(dir);
    expect(files.some((f) => f.startsWith('credentials.json.corrupt-'))).toBe(true);
    expect(JSON.parse(await readFile(join(dir, 'credentials.json'), 'utf-8')).current).toBe('acme');
  });

  it('concurrent saves always leave valid JSON and no temp files behind', async () => {
    await Promise.all(
      Array.from({ length: 25 }, (_, i) =>
        saveStore(storeWith(`crismo_acme0001_${String(i).padStart(32, '0')}`), dir)),
    );
    const parsed = JSON.parse(await readFile(join(dir, 'credentials.json'), 'utf-8'));
    expect(parsed.version).toBe(2);
    const files = await readdir(dir);
    expect(files).toEqual(['credentials.json']);
  });
});

describe('S4: endpoint must be https (http only for loopback)', () => {
  it.each([
    'https://api-rp2mv7j6oq-ew.a.run.app',
    'https://api.crismo.io',
    'http://localhost:5001',
    'http://127.0.0.1:5001/crismo-app/europe-west1/api',
    'http://[::1]:8080',
  ])('accepts %s', (url) => {
    expect(() => validateEndpoint(url)).not.toThrow();
  });

  it.each([
    'http://evil.example',
    'http://api.crismo.io',
    'ftp://api.crismo.io',
    'not a url',
    'https://',
    'http://localhost.evil.example',
  ])('rejects %s', (url) => {
    expect(() => validateEndpoint(url)).toThrow(/https/i);
  });

  it('flags a non-Crismo host as a warning, not an error', () => {
    expect(validateEndpoint('https://api.crismo.io').warning).toBeUndefined();
    expect(validateEndpoint('https://api-rp2mv7j6oq-ew.a.run.app').warning).toBeUndefined();
    expect(validateEndpoint('http://localhost:5001').warning).toBeUndefined();
    expect(validateEndpoint('https://proxy.example.com').warning).toMatch(/not a Crismo/i);
  });

  it('resolveEndpoint refuses an insecure CRISMO_API_URL (the key would go out in cleartext)', () => {
    process.env.CRISMO_API_URL = 'http://evil.example';
    expect(() => resolveEndpoint({ apiKey: KEY, environment: 'production' })).toThrow(/CRISMO_API_URL/);
  });

  it('resolveEndpoint refuses an insecure endpoint saved in the profile', () => {
    expect(() =>
      resolveEndpoint({ apiKey: KEY, environment: 'production', endpoint: 'http://evil.example' }),
    ).toThrow(/https/i);
  });

  it('resolveEndpoint still accepts loopback http and the defaults', () => {
    process.env.CRISMO_API_URL = 'http://localhost:5001/';
    expect(resolveEndpoint({ apiKey: KEY, environment: 'production' }).url).toBe('http://localhost:5001');
    delete process.env.CRISMO_API_URL;
    expect(resolveEndpoint('production').source).toBe('default');
  });
});
