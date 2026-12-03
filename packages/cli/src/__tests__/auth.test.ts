/**
 * Tests for the `auth profile` CLI subcommands.
 *
 * Strategy:
 *   - Use a temp HOME so credentials live in a sandbox dir we control.
 *   - Mock global.fetch for the network round-trip in `profile add` so we
 *     don't depend on a live Crismo Cloud.
 *   - Build a fresh Commander program per test, register the auth command,
 *     parseAsync a CLI line, then assert on the stored credentials store.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { Command } from 'commander';
import { mkdtemp, rm } from 'fs/promises';
import { join } from 'path';
import { tmpdir } from 'os';
import { loadStore } from '@crismo/cloud';
import { registerAuthCommand } from '../commands/auth.js';

const KEY_FABIAN = 'crismo_Tnt0Test_0123456789abcdef0123456789abcdef';
const KEY_ACME = 'crismo_acme0001_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const KEY_OTHER = 'crismo_other999_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';

let tempDir: string;
let realCredsDir: string | undefined;
let originalFetch: typeof globalThis.fetch | undefined;
const consoleLogs: string[] = [];
const consoleErrs: string[] = [];
let exitCode: number | null = null;

function buildProgram(): Command {
  const program = new Command();
  program.exitOverride();
  registerAuthCommand(program);
  return program;
}

async function run(...argv: string[]) {
  const program = buildProgram();
  try {
    await program.parseAsync(['node', 'crismo', ...argv]);
  } catch (e: unknown) {
    if (e && typeof e === 'object' && 'exitCode' in e) {
      // commander's exitOverride throws CommanderError on errors / help.
      exitCode = (e as { exitCode: number }).exitCode;
      return;
    }
    if (e instanceof Error && /^__process_exit_\d+__$/.test(e.message)) {
      // The mocked process.exit() throws this synthetic error to abort the
      // commander action. exitCode was already captured by the spy.
      return;
    }
    throw e;
  }
}

function mockFetchOk(body: unknown) {
  globalThis.fetch = vi.fn().mockResolvedValue({
    ok: true,
    status: 200,
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as unknown as Response) as unknown as typeof globalThis.fetch;
}

function mockFetchStatus(status: number, body: unknown = { error: 'x' }) {
  globalThis.fetch = vi.fn().mockResolvedValue({
    ok: false,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as unknown as Response) as unknown as typeof globalThis.fetch;
}

beforeEach(async () => {
  tempDir = await mkdtemp(join(tmpdir(), 'crismo-cli-test-'));
  realCredsDir = process.env.CRISMO_CREDENTIALS_DIR;
  process.env.CRISMO_CREDENTIALS_DIR = tempDir;
  originalFetch = globalThis.fetch;
  consoleLogs.length = 0;
  consoleErrs.length = 0;
  exitCode = null;

  vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
    consoleLogs.push(args.map((a) => String(a)).join(' '));
  });
  vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
    consoleErrs.push(args.map((a) => String(a)).join(' '));
  });
  vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
    exitCode = code ?? 0;
    throw new Error(`__process_exit_${code ?? 0}__`);
  }) as never);
});

afterEach(async () => {
  vi.restoreAllMocks();
  if (originalFetch) globalThis.fetch = originalFetch;
  if (realCredsDir === undefined) delete process.env.CRISMO_CREDENTIALS_DIR;
  else process.env.CRISMO_CREDENTIALS_DIR = realCredsDir;
  await rm(tempDir, { recursive: true, force: true });
});

describe('auth profile add', () => {
  it('round-trips /tenants/me, derives slug, and persists', async () => {
    mockFetchOk({ id: 'Tnt0Test', displayName: "Fabian's Workspace", name: 'fabian' });
    await run('auth', 'profile', 'add', '--key', KEY_FABIAN);

    expect(consoleErrs).toEqual([]);
    expect(consoleLogs.join('\n')).toContain('Added profile "fabians-workspace"');
    expect(consoleLogs.join('\n')).toContain("Fabian's Workspace");

    const store = await loadStore();
    expect(store.current).toBe('fabians-workspace');
    expect(store.profiles['fabians-workspace'].tenantId).toBe('Tnt0Test');
  });

  it('refreshes existing profile in place when same tenantId', async () => {
    mockFetchOk({ id: 'Tnt0Test', displayName: 'ACME', name: 'acme' });
    await run('auth', 'profile', 'add', '--key', KEY_FABIAN);

    const NEW_KEY = 'crismo_Tnt0Test_NEW1234567890123456789012345678901234';
    mockFetchOk({ id: 'Tnt0Test', displayName: 'ACME (renamed)', name: 'acme' });
    await run('auth', 'profile', 'add', '--key', NEW_KEY);

    expect(consoleLogs.join('\n')).toContain('Refreshed profile "acme"');

    const store = await loadStore();
    expect(Object.keys(store.profiles)).toEqual(['acme']);
    expect(store.profiles.acme.apiKey).toBe(NEW_KEY);
    expect(store.profiles.acme.tenantName).toBe('ACME (renamed)');
  });

  it('disambiguates slug for a different tenant with the same display name', async () => {
    mockFetchOk({ id: 'Tnt0Test', displayName: 'ACME', name: 'acme' });
    await run('auth', 'profile', 'add', '--key', KEY_FABIAN);

    mockFetchOk({ id: 'acme0001', displayName: 'ACME', name: 'acme' });
    await run('auth', 'profile', 'add', '--key', KEY_ACME);

    const store = await loadStore();
    expect(Object.keys(store.profiles).sort()).toEqual(['acme', 'acme-production']);
    expect(store.profiles.acme.tenantId).toBe('Tnt0Test');
    expect(store.profiles['acme-production'].tenantId).toBe('acme0001');
  });

  it('exits with "Invalid API key" on 401', async () => {
    mockFetchStatus(401);
    await run('auth', 'profile', 'add', '--key', KEY_FABIAN);

    expect(consoleErrs.some((l) => l.includes('Invalid API key'))).toBe(true);
    expect(exitCode).toBe(1);
    const store = await loadStore();
    expect(store.profiles).toEqual({}); // nothing persisted
  });

  it('exits with permission error on 403', async () => {
    mockFetchStatus(403);
    await run('auth', 'profile', 'add', '--key', KEY_FABIAN);

    expect(consoleErrs.some((l) => l.includes('lacks permission'))).toBe(true);
    expect(exitCode).toBe(1);
  });

  it('rejects keys not starting with crismo_', async () => {
    await run('auth', 'profile', 'add', '--key', 'wrong_prefix_xxx');
    expect(consoleErrs.some((l) => l.includes('must start with "crismo_"'))).toBe(true);
    expect(exitCode).toBe(1);
  });

  it('rejects --as <slug> with bad characters', async () => {
    mockFetchOk({ id: 'Tnt0Test', displayName: 'X', name: 'x' });
    await run('auth', 'profile', 'add', '--key', KEY_FABIAN, '--as', 'Has Spaces');
    expect(consoleErrs.some((l) => l.includes('must match'))).toBe(true);
    expect(exitCode).toBe(1);
  });

  it('--skip-validation does NOT call the network and falls back to key prefix', async () => {
    const fetchSpy = vi.fn();
    globalThis.fetch = fetchSpy as unknown as typeof globalThis.fetch;

    await run('auth', 'profile', 'add', '--key', KEY_OTHER, '--skip-validation');

    expect(fetchSpy).not.toHaveBeenCalled();
    const store = await loadStore();
    expect(store.profiles.other999.tenantId).toBe('other999');
  });

  it('--as overrides the auto-derived slug', async () => {
    mockFetchOk({ id: 'Tnt0Test', displayName: 'Whatever', name: 'whatever' });
    await run('auth', 'profile', 'add', '--key', KEY_FABIAN, '--as', 'my-slug');
    const store = await loadStore();
    expect(store.profiles['my-slug'].tenantId).toBe('Tnt0Test');
  });
});

describe('auth profile use', () => {
  it('switches the active profile', async () => {
    mockFetchOk({ id: 'Tnt0Test', displayName: 'A', name: 'a' });
    await run('auth', 'profile', 'add', '--key', KEY_FABIAN);
    mockFetchOk({ id: 'acme0001', displayName: 'B', name: 'b' });
    await run('auth', 'profile', 'add', '--key', KEY_ACME);

    await run('auth', 'profile', 'use', 'a');
    const store = await loadStore();
    expect(store.current).toBe('a');
  });

  it('errors on unknown slug', async () => {
    await run('auth', 'profile', 'use', 'nope');
    expect(consoleErrs.some((l) => l.includes('does not exist'))).toBe(true);
    expect(exitCode).toBe(1);
  });
});

describe('auth profile list', () => {
  it('returns JSON with apiKey redacted', async () => {
    mockFetchOk({ id: 'Tnt0Test', displayName: 'A', name: 'a' });
    await run('auth', 'profile', 'add', '--key', KEY_FABIAN);

    consoleLogs.length = 0;
    await run('auth', 'profile', 'list', '--json');
    const out = consoleLogs.join('\n');
    expect(out).toContain('"keyPrefix"');
    expect(out).not.toContain(KEY_FABIAN); // full key never leaked
  });

  it('shows "No profiles" when empty', async () => {
    await run('auth', 'profile', 'list');
    expect(consoleLogs.some((l) => l.includes('No profiles'))).toBe(true);
  });
});

describe('auth profile remove', () => {
  it('removes the active profile and clears current (no auto-promotion)', async () => {
    mockFetchOk({ id: 'Tnt0Test', displayName: 'A', name: 'a' });
    await run('auth', 'profile', 'add', '--key', KEY_FABIAN);
    mockFetchOk({ id: 'acme0001', displayName: 'B', name: 'b' });
    await run('auth', 'profile', 'add', '--key', KEY_ACME);

    // 'b' was added last → active. Remove without arg.
    await run('auth', 'profile', 'remove');

    const store = await loadStore();
    expect(store.current).toBeNull();
    expect(Object.keys(store.profiles)).toEqual(['a']);
    expect(consoleLogs.some((l) => l.includes('was active'))).toBe(true);
  });

  it('removes a non-active profile without touching current', async () => {
    mockFetchOk({ id: 'Tnt0Test', displayName: 'A', name: 'a' });
    await run('auth', 'profile', 'add', '--key', KEY_FABIAN);
    mockFetchOk({ id: 'acme0001', displayName: 'B', name: 'b' });
    await run('auth', 'profile', 'add', '--key', KEY_ACME);

    await run('auth', 'profile', 'remove', 'a');
    const store = await loadStore();
    expect(store.current).toBe('b');
    expect(Object.keys(store.profiles)).toEqual(['b']);
  });
});

describe('auth profile rename', () => {
  it('renames a slug and preserves identity', async () => {
    mockFetchOk({ id: 'Tnt0Test', displayName: 'Some Name', name: 's' });
    await run('auth', 'profile', 'add', '--key', KEY_FABIAN);

    await run('auth', 'profile', 'rename', 'some-name', 'fabian-prod');
    const store = await loadStore();
    expect(store.profiles['fabian-prod'].tenantId).toBe('Tnt0Test');
    expect(store.profiles['some-name']).toBeUndefined();
    expect(store.current).toBe('fabian-prod');
  });

  it('rejects rename onto an existing slug', async () => {
    mockFetchOk({ id: 'Tnt0Test', displayName: 'A', name: 'a' });
    await run('auth', 'profile', 'add', '--key', KEY_FABIAN);
    mockFetchOk({ id: 'acme0001', displayName: 'B', name: 'b' });
    await run('auth', 'profile', 'add', '--key', KEY_ACME);

    await run('auth', 'profile', 'rename', 'a', 'b');
    expect(consoleErrs.some((l) => l.includes('already exists'))).toBe(true);
    expect(exitCode).toBe(1);
  });
});

describe('legacy commands', () => {
  it('set-key prints a deprecation hint pointing at profile add', async () => {
    await run('auth', 'set-key', KEY_FABIAN);
    expect(consoleLogs.some((l) => l.includes('deprecated'))).toBe(true);
    expect(consoleLogs.some((l) => l.includes('profile add'))).toBe(true);
  });

  it('set-key still persists credentials (backwards compat)', async () => {
    await run('auth', 'set-key', KEY_FABIAN);
    const store = await loadStore();
    expect(Object.values(store.profiles)[0].apiKey).toBe(KEY_FABIAN);
  });

  it('status reports "Not authenticated" when no profile exists', async () => {
    await run('auth', 'status');
    expect(consoleLogs.some((l) => l.includes('Not authenticated'))).toBe(true);
  });

  it('status shows active profile + tenant when authenticated', async () => {
    mockFetchOk({ id: 'Tnt0Test', displayName: 'My Workspace', name: 'mw' });
    await run('auth', 'profile', 'add', '--key', KEY_FABIAN);

    consoleLogs.length = 0;
    await run('auth', 'status');
    const out = consoleLogs.join('\n');
    expect(out).toContain('Active profile: my-workspace');
    expect(out).toContain('My Workspace');
    expect(out).toContain('Tnt0Test');
  });
});

describe('auth set-endpoint (WP1 / S4)', () => {
  async function addProfile() {
    mockFetchOk({ id: 'Tnt0Test', displayName: 'ACME', name: 'acme' });
    await run('auth', 'profile', 'add', '--key', KEY_FABIAN);
    consoleLogs.length = 0;
    consoleErrs.length = 0;
  }

  it('rejects a plain-http remote endpoint and saves nothing', async () => {
    await addProfile();
    await run('auth', 'set-endpoint', 'http://evil.example');
    expect(exitCode).toBe(1);
    expect(consoleErrs.join('\n')).toMatch(/https/);
    const store = await loadStore();
    expect(store.profiles[store.current!].endpoint).toBeNull();
  });

  it('accepts a loopback http endpoint (local emulator)', async () => {
    await addProfile();
    await run('auth', 'set-endpoint', 'http://localhost:5001');
    expect(exitCode).toBeNull();
    const store = await loadStore();
    expect(store.profiles[store.current!].endpoint).toBe('http://localhost:5001');
  });

  it('warns but saves a non-Crismo https host', async () => {
    await addProfile();
    await run('auth', 'set-endpoint', 'https://proxy.example.com/');
    expect(exitCode).toBeNull();
    expect(consoleErrs.join('\n')).toMatch(/not a Crismo domain/);
    const store = await loadStore();
    expect(store.profiles[store.current!].endpoint).toBe('https://proxy.example.com');
  });
});
