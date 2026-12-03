import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtemp, rm, readFile, writeFile, mkdir } from 'fs/promises';
import { join } from 'path';
import { tmpdir } from 'os';
import {
  loadStore,
  saveStore,
  migrate,
  getActive,
  setActive,
  findProfileByTenantId,
  addOrRefreshProfile,
  removeProfile,
  renameProfile,
  saveCredentials,
  loadCredentials,
} from '../auth.js';
import { parseTenantPrefix, slugify, disambiguateSlug } from '../util/parse-key.js';
import type { V2Credentials } from '../types.js';

const KEY_FABIAN = 'crismo_Tnt0Test_0123456789abcdef0123456789abcdef';
const KEY_ACME = 'crismo_acme0001_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const KEY_OTHER = 'crismo_other999_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';

describe('parseTenantPrefix', () => {
  it('extracts the tenant segment from a standard key', () => {
    expect(parseTenantPrefix(KEY_FABIAN)).toBe('Tnt0Test');
    expect(parseTenantPrefix(KEY_ACME)).toBe('acme0001');
  });

  it('handles keys missing the crismo_ prefix', () => {
    expect(parseTenantPrefix('foo_bar_baz')).toBe('foo');
  });

  it('handles keys with no second underscore', () => {
    expect(parseTenantPrefix('crismo_lonelyKey')).toBe('lonelyKey');
  });
});

describe('slugify', () => {
  const cases: [string, string][] = [
    ["Fabian's Workspace", 'fabians-workspace'],
    ['ACME Inc.', 'acme-inc'],
    ['Signavio Import POC', 'signavio-import-poc'],
    ['Müller GmbH', 'muller-gmbh'],
    ['  spaces  ', 'spaces'],
    ['---', 'tenant'],
    ['工程团队', 'tenant'],
    ['café', 'cafe'],
    ['Already-Slug', 'already-slug'],
  ];
  for (const [input, expected] of cases) {
    it(`"${input}" → "${expected}"`, () => {
      expect(slugify(input)).toBe(expected);
    });
  }
});

describe('disambiguateSlug', () => {
  it('returns the slug unchanged when not taken', () => {
    expect(disambiguateSlug('acme', 'production', new Set())).toBe('acme');
  });
  it('appends environment suffix on first collision', () => {
    expect(disambiguateSlug('acme', 'staging', new Set(['acme']))).toBe('acme-staging');
  });
  it('falls back to numeric suffix on second collision', () => {
    expect(
      disambiguateSlug('acme', 'production', new Set(['acme', 'acme-production'])),
    ).toBe('acme-2');
  });
  it('skips occupied numeric suffixes', () => {
    expect(
      disambiguateSlug(
        'acme',
        'production',
        new Set(['acme', 'acme-production', 'acme-2', 'acme-3']),
      ),
    ).toBe('acme-4');
  });
});

describe('migrate (v1 → v2)', () => {
  it('migrates a v1 single-credential file to a single-profile v2 store', () => {
    const v1 = { apiKey: KEY_FABIAN, environment: 'production' as const };
    const out = migrate(v1);
    expect(out.version).toBe(2);
    expect(out.current).toBe('default');
    expect(out.profiles.default.apiKey).toBe(KEY_FABIAN);
    expect(out.profiles.default.environment).toBe('production');
    expect(out.profiles.default.tenantId).toBe('Tnt0Test');
    expect(out.profiles.default.endpoint).toBeNull();
  });

  it('preserves endpoint override during migration', () => {
    const v1 = {
      apiKey: KEY_FABIAN,
      environment: 'staging' as const,
      endpoint: 'https://custom.example.com',
    };
    const out = migrate(v1);
    expect(out.profiles.default.endpoint).toBe('https://custom.example.com');
    expect(out.profiles.default.environment).toBe('staging');
  });

  it('passes a v2 store through normalisation unchanged', () => {
    const v2: V2Credentials = {
      version: 2,
      current: 'foo',
      profiles: {
        foo: {
          slug: 'foo',
          apiKey: KEY_ACME,
          environment: 'production',
          endpoint: null,
          tenantId: 'acme0001',
          tenantName: 'ACME',
          addedAt: '2026-01-01T00:00:00Z',
          lastUsedAt: null,
        },
      },
    };
    expect(migrate(v2)).toEqual(v2);
  });

  it('returns an empty store for unknown / corrupt input', () => {
    expect(migrate(null).profiles).toEqual({});
    expect(migrate({}).current).toBeNull();
    expect(migrate({ version: 99 }).profiles).toEqual({});
  });

  it('clears `current` if it points to a missing profile', () => {
    const broken: V2Credentials = {
      version: 2,
      current: 'gone',
      profiles: {},
    };
    expect(migrate(broken).current).toBeNull();
  });
});

describe('addOrRefreshProfile', () => {
  it('adds a brand-new profile and sets it active', () => {
    const store: V2Credentials = { version: 2, current: null, profiles: {} };
    const { profile, refreshed } = addOrRefreshProfile(store, {
      apiKey: KEY_FABIAN,
      environment: 'production',
      tenantId: 'Tnt0Test',
      tenantName: "Fabian's Workspace",
    });
    expect(refreshed).toBe(false);
    expect(profile.slug).toBe('fabians-workspace');
    expect(store.current).toBe('fabians-workspace');
    expect(profile.lastUsedAt).toBeNull();
  });

  it('refreshes existing profile in place when tenantId matches', () => {
    const store: V2Credentials = { version: 2, current: null, profiles: {} };
    const { profile: first } = addOrRefreshProfile(store, {
      apiKey: KEY_FABIAN,
      environment: 'staging',
      tenantId: 'Tnt0Test',
      tenantName: "Fabian's Workspace",
    });
    expect(first.slug).toBe('fabians-workspace');
    const originalAddedAt = first.addedAt;

    // Re-add with a different key + env for the same tenant
    const NEW_KEY = 'crismo_Tnt0Test_NEW1234567890123456789012345678901234';
    const { profile: refreshed, refreshed: wasRefreshed } = addOrRefreshProfile(store, {
      apiKey: NEW_KEY,
      environment: 'production',
      tenantId: 'Tnt0Test',
      tenantName: "Fabian's New Workspace Name",
    });

    expect(wasRefreshed).toBe(true);
    expect(refreshed.slug).toBe('fabians-workspace');         // slug preserved
    expect(refreshed.apiKey).toBe(NEW_KEY);                    // key updated
    expect(refreshed.environment).toBe('production');          // env updated
    expect(refreshed.tenantName).toBe("Fabian's New Workspace Name"); // name updated
    expect(refreshed.addedAt).toBe(originalAddedAt);           // addedAt preserved
    expect(refreshed.lastUsedAt).not.toBeNull();
    expect(Object.keys(store.profiles)).toHaveLength(1);       // no duplicate
  });

  it('disambiguates slug when a different tenant slugifies to the same name', () => {
    const store: V2Credentials = { version: 2, current: null, profiles: {} };
    addOrRefreshProfile(store, {
      apiKey: KEY_ACME,
      environment: 'production',
      tenantId: 'acme0001',
      tenantName: 'ACME Inc.',
    });
    addOrRefreshProfile(store, {
      apiKey: KEY_OTHER,
      environment: 'staging',
      tenantId: 'other999',
      tenantName: 'ACME Inc.',  // same display name, different tenant
    });
    expect(Object.keys(store.profiles).sort()).toEqual(['acme-inc', 'acme-inc-staging']);
    expect(store.profiles['acme-inc'].tenantId).toBe('acme0001');
    expect(store.profiles['acme-inc-staging'].tenantId).toBe('other999');
  });

  it('honours desiredSlug when provided', () => {
    const store: V2Credentials = { version: 2, current: null, profiles: {} };
    const { profile } = addOrRefreshProfile(store, {
      apiKey: KEY_ACME,
      environment: 'production',
      tenantId: 'acme0001',
      tenantName: 'Whatever',
      desiredSlug: 'my-acme',
    });
    expect(profile.slug).toBe('my-acme');
  });
});

describe('setActive / removeProfile / renameProfile', () => {
  function seed(): V2Credentials {
    const store: V2Credentials = { version: 2, current: null, profiles: {} };
    addOrRefreshProfile(store, {
      apiKey: KEY_FABIAN,
      environment: 'production',
      tenantId: 'Tnt0Test',
      tenantName: 'Fabian',
    });
    addOrRefreshProfile(store, {
      apiKey: KEY_ACME,
      environment: 'production',
      tenantId: 'acme0001',
      tenantName: 'ACME',
    });
    return store;
  }

  it('setActive switches active and updates lastUsedAt', () => {
    const store = seed();
    setActive(store, 'fabian');
    expect(store.current).toBe('fabian');
    expect(store.profiles.fabian.lastUsedAt).not.toBeNull();
  });

  it('setActive throws on unknown slug', () => {
    const store = seed();
    expect(() => setActive(store, 'nope')).toThrow(/does not exist/);
  });

  it('removeProfile of active sets current to null (no auto-promotion)', () => {
    const store = seed();
    expect(store.current).toBe('acme'); // last added is active
    const removed = removeProfile(store);
    expect(removed?.slug).toBe('acme');
    expect(store.current).toBeNull();
    expect(Object.keys(store.profiles)).toEqual(['fabian']);
  });

  it('removeProfile of non-active leaves current untouched', () => {
    const store = seed();
    setActive(store, 'fabian');
    const removed = removeProfile(store, 'acme');
    expect(removed?.slug).toBe('acme');
    expect(store.current).toBe('fabian');
  });

  it('removeProfile of unknown returns null', () => {
    const store = seed();
    expect(removeProfile(store, 'nope')).toBeNull();
  });

  it('renameProfile updates the slug and preserves identity', () => {
    const store = seed();
    setActive(store, 'fabian');
    const renamed = renameProfile(store, 'fabian', 'fabian-prod');
    expect(renamed.slug).toBe('fabian-prod');
    expect(store.profiles['fabian-prod'].tenantId).toBe('Tnt0Test');
    expect(store.profiles.fabian).toBeUndefined();
    expect(store.current).toBe('fabian-prod');
  });

  it('renameProfile rejects collisions', () => {
    const store = seed();
    expect(() => renameProfile(store, 'fabian', 'acme')).toThrow(/already exists/);
  });

  it('renameProfile rejects invalid slugs', () => {
    const store = seed();
    expect(() => renameProfile(store, 'fabian', 'Has Spaces!')).toThrow(/must match/);
  });
});

describe('loadStore / saveStore round-trip', () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'crismo-cloud-profiles-test-'));
  });

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  it('returns an empty store when file does not exist', async () => {
    const store = await loadStore(tempDir);
    expect(store).toEqual({ version: 2, current: null, profiles: {} });
  });

  it('round-trips a multi-profile store', async () => {
    const store: V2Credentials = { version: 2, current: null, profiles: {} };
    addOrRefreshProfile(store, {
      apiKey: KEY_FABIAN,
      environment: 'production',
      tenantId: 'Tnt0Test',
      tenantName: 'Fabian',
    });
    addOrRefreshProfile(store, {
      apiKey: KEY_ACME,
      environment: 'staging',
      tenantId: 'acme0001',
      tenantName: 'ACME',
    });

    await saveStore(store, tempDir);
    const loaded = await loadStore(tempDir);
    expect(loaded.version).toBe(2);
    expect(loaded.current).toBe('acme');
    expect(Object.keys(loaded.profiles).sort()).toEqual(['acme', 'fabian']);
    expect(loaded.profiles.acme.environment).toBe('staging');
  });

  it('migrates a v1 file on read without rewriting until next save', async () => {
    // Manually write a v1-shape file
    await mkdir(tempDir, { recursive: true });
    await writeFile(
      join(tempDir, 'credentials.json'),
      JSON.stringify({ apiKey: KEY_FABIAN, environment: 'production' }),
      'utf-8',
    );

    const store = await loadStore(tempDir);
    expect(store.version).toBe(2);
    expect(store.current).toBe('default');
    expect(store.profiles.default.apiKey).toBe(KEY_FABIAN);

    // Disk file is still v1 until saveStore is called
    const onDisk = JSON.parse(
      await readFile(join(tempDir, 'credentials.json'), 'utf-8'),
    );
    expect(onDisk.version).toBeUndefined();

    // After saveStore, it's v2
    await saveStore(store, tempDir);
    const onDiskAfter = JSON.parse(
      await readFile(join(tempDir, 'credentials.json'), 'utf-8'),
    );
    expect(onDiskAfter.version).toBe(2);
  });

  it('survives a corrupt credentials file by treating as empty', async () => {
    await mkdir(tempDir, { recursive: true });
    await writeFile(join(tempDir, 'credentials.json'), 'not json {{{', 'utf-8');
    const store = await loadStore(tempDir);
    expect(store.profiles).toEqual({});
  });
});

describe('getActive / findProfileByTenantId', () => {
  it('getActive returns null when no current', () => {
    const store: V2Credentials = { version: 2, current: null, profiles: {} };
    expect(getActive(store)).toBeNull();
  });

  it('findProfileByTenantId scans all profiles', () => {
    const store: V2Credentials = { version: 2, current: null, profiles: {} };
    addOrRefreshProfile(store, {
      apiKey: KEY_FABIAN,
      environment: 'production',
      tenantId: 'Tnt0Test',
      tenantName: 'Fabian',
    });
    addOrRefreshProfile(store, {
      apiKey: KEY_ACME,
      environment: 'production',
      tenantId: 'acme0001',
      tenantName: 'ACME',
    });
    expect(findProfileByTenantId(store, 'acme0001')?.slug).toBe('acme');
    expect(findProfileByTenantId(store, 'no-such-tenant')).toBeNull();
  });
});

describe('legacy shims (saveCredentials / loadCredentials)', () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'crismo-cloud-shim-test-'));
  });

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  it('saveCredentials creates a default profile on first call', async () => {
    await saveCredentials(KEY_FABIAN, 'production', tempDir);
    const store = await loadStore(tempDir);
    expect(store.current).toBe('default');
    expect(store.profiles.default.apiKey).toBe(KEY_FABIAN);
    expect(store.profiles.default.tenantId).toBe('Tnt0Test');
  });

  it('saveCredentials with the same tenant key refreshes in place', async () => {
    await saveCredentials(KEY_FABIAN, 'production', tempDir);
    const NEW = 'crismo_Tnt0Test_NEW1234567890123456789012345678901234';
    await saveCredentials(NEW, 'staging', tempDir);

    const store = await loadStore(tempDir);
    expect(Object.keys(store.profiles)).toHaveLength(1);
    expect(store.profiles.default.apiKey).toBe(NEW);
    expect(store.profiles.default.environment).toBe('staging');
  });

  it('loadCredentials returns the active profile in legacy shape', async () => {
    await saveCredentials(KEY_FABIAN, 'production', tempDir);
    const creds = await loadCredentials(tempDir);
    expect(creds).toEqual({ apiKey: KEY_FABIAN, environment: 'production' });
  });
});
