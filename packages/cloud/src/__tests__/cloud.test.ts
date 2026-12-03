import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtemp, rm } from 'fs/promises';
import { join } from 'path';
import { tmpdir } from 'os';
import {
  saveCredentials,
  loadCredentials,
  clearCredentials,
  parseKeyPrefix,
  getBaseUrl,
  getDefaultEndpoint,
  resolveEndpoint,
} from '../auth.js';
import { CrismoCloudClient } from '../client.js';

describe('auth', () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'crismo-cloud-test-'));
  });

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  describe('saveCredentials / loadCredentials / clearCredentials', () => {
    it('should round-trip credentials through save and load', async () => {
      const apiKey = 'crismo_abc12345_abcdefghijklmnopqrstuvwxyz1234';
      const environment = 'production' as const;

      await saveCredentials(apiKey, environment, tempDir);
      const loaded = await loadCredentials(tempDir);

      expect(loaded).not.toBeNull();
      expect(loaded!.apiKey).toBe(apiKey);
      expect(loaded!.environment).toBe(environment);
    });

    it('should return null when no credentials exist', async () => {
      const loaded = await loadCredentials(tempDir);
      expect(loaded).toBeNull();
    });

    // ── env-var auth ────────────────────────────────────────────────────
    // Hosted MCP configs (Claude Desktop, Smithery) inject CRISMO_API_KEY and
    // never write a credentials.json. Losing this path answers "No Crismo
    // Cloud credentials found" to every one of them — which has shipped three
    // times (0.4.x, 0.5.0, 0.6.x). These are the behavioural counterpart to
    // credential-resolution-guard.test.ts, which only enforces WHERE the
    // lookup lives.
    describe('environment credentials', () => {
      const ENV_KEYS = ['CRISMO_API_KEY', 'CRISMO_ENVIRONMENT', 'CRISMO_API_URL'] as const;
      let saved: Record<string, string | undefined>;

      beforeEach(() => {
        saved = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
        for (const k of ENV_KEYS) delete process.env[k];
      });

      afterEach(() => {
        for (const k of ENV_KEYS) {
          if (saved[k] === undefined) delete process.env[k];
          else process.env[k] = saved[k]!;
        }
      });

      it('resolves CRISMO_API_KEY with an EMPTY credentials dir', async () => {
        process.env.CRISMO_API_KEY = 'crismo_envtenant_envsecret000000000000000000';

        const loaded = await loadCredentials(tempDir);

        expect(loaded).not.toBeNull();
        expect(loaded!.apiKey).toBe('crismo_envtenant_envsecret000000000000000000');
        expect(loaded!.environment).toBe('production');   // default
      });

      it('honours CRISMO_ENVIRONMENT and CRISMO_API_URL', async () => {
        process.env.CRISMO_API_KEY = 'crismo_envtenant_envsecret000000000000000000';
        process.env.CRISMO_ENVIRONMENT = 'staging';
        process.env.CRISMO_API_URL = 'https://api-preview.example.run.app';

        const loaded = await loadCredentials(tempDir);

        expect(loaded!.environment).toBe('staging');
        expect(loaded!.endpoint).toBe('https://api-preview.example.run.app');
      });

      it('prefers the env var over an on-disk profile', async () => {
        await saveCredentials('crismo_disk1234_diskdiskdiskdiskdiskdiskdisk', 'production', tempDir);
        process.env.CRISMO_API_KEY = 'crismo_envtenant_envsecret000000000000000000';

        const loaded = await loadCredentials(tempDir);

        expect(loaded!.apiKey).toBe('crismo_envtenant_envsecret000000000000000000');
      });

      it('falls back to disk when the env var is absent or blank', async () => {
        await saveCredentials('crismo_disk1234_diskdiskdiskdiskdiskdiskdisk', 'production', tempDir);
        process.env.CRISMO_API_KEY = '   ';   // whitespace is not a credential

        const loaded = await loadCredentials(tempDir);

        expect(loaded!.apiKey).toBe('crismo_disk1234_diskdiskdiskdiskdiskdiskdisk');
      });
    });

    it('should save staging credentials', async () => {
      const apiKey = 'crismo_staging1_abcdefghijklmnopqrstuvwxyz1234';

      await saveCredentials(apiKey, 'staging', tempDir);
      const loaded = await loadCredentials(tempDir);

      expect(loaded).not.toBeNull();
      expect(loaded!.environment).toBe('staging');
    });

    it('should clear credentials', async () => {
      const apiKey = 'crismo_abc12345_abcdefghijklmnopqrstuvwxyz1234';

      await saveCredentials(apiKey, 'production', tempDir);
      let loaded = await loadCredentials(tempDir);
      expect(loaded).not.toBeNull();

      await clearCredentials(tempDir);
      loaded = await loadCredentials(tempDir);
      expect(loaded).toBeNull();
    });

    it('should not throw when clearing non-existent credentials', async () => {
      await expect(clearCredentials(tempDir)).resolves.not.toThrow();
    });

    it('should overwrite existing credentials', async () => {
      await saveCredentials('crismo_key1_old', 'production', tempDir);
      await saveCredentials('crismo_key2_new', 'staging', tempDir);

      const loaded = await loadCredentials(tempDir);
      expect(loaded!.apiKey).toBe('crismo_key2_new');
      expect(loaded!.environment).toBe('staging');
    });
  });

  describe('parseKeyPrefix', () => {
    it('should return first 15 chars + ...', () => {
      const key = 'crismo_abc12345_abcdefghijklmnopqrstuvwxyz1234';
      const prefix = parseKeyPrefix(key);
      expect(prefix).toBe('crismo_abc12345...');
      expect(prefix).toHaveLength(18);
    });

    it('should handle short keys gracefully', () => {
      const prefix = parseKeyPrefix('short');
      expect(prefix).toBe('short...');
    });
  });

  describe('getBaseUrl / resolveEndpoint precedence', () => {
    const ENV_KEY = 'CRISMO_API_URL';
    let savedEnv: string | undefined;

    beforeEach(() => {
      savedEnv = process.env[ENV_KEY];
      delete process.env[ENV_KEY];
    });

    afterEach(() => {
      if (savedEnv === undefined) delete process.env[ENV_KEY];
      else process.env[ENV_KEY] = savedEnv;
    });

    it('returns staging default when called with environment string', () => {
      const url = getBaseUrl('staging');
      expect(url).toBe(getDefaultEndpoint('staging'));
      expect(resolveEndpoint('staging')).toEqual({
        url: getDefaultEndpoint('staging'),
        source: 'default',
      });
    });

    it('returns production default when called with environment string', () => {
      const url = getBaseUrl('production');
      expect(url).toBe(getDefaultEndpoint('production'));
      expect(url).toMatch(/^https:\/\//);
    });

    it('credentials.endpoint overrides built-in default', () => {
      const creds = {
        apiKey: 'crismo_test_xxx',
        environment: 'production' as const,
        endpoint: 'https://custom.example.com',
      };
      const resolved = resolveEndpoint(creds);
      expect(resolved.url).toBe('https://custom.example.com');
      expect(resolved.source).toBe('override');
      expect(getBaseUrl(creds)).toBe('https://custom.example.com');
    });

    it('strips trailing slash from override', () => {
      const creds = {
        apiKey: 'crismo_test_xxx',
        environment: 'production' as const,
        endpoint: 'https://custom.example.com//',
      };
      expect(getBaseUrl(creds)).toBe('https://custom.example.com');
    });

    it('CRISMO_API_URL env var beats credentials.endpoint', () => {
      process.env[ENV_KEY] = 'https://env.example.com';
      const creds = {
        apiKey: 'crismo_test_xxx',
        environment: 'production' as const,
        endpoint: 'https://override.example.com',
      };
      const resolved = resolveEndpoint(creds);
      expect(resolved.url).toBe('https://env.example.com');
      expect(resolved.source).toBe('env');
    });

    it('CRISMO_API_URL env var beats environment default', () => {
      process.env[ENV_KEY] = 'https://env.example.com';
      const resolved = resolveEndpoint('staging');
      expect(resolved.url).toBe('https://env.example.com');
      expect(resolved.source).toBe('env');
    });

    it('empty endpoint is treated as no override', () => {
      const creds = {
        apiKey: 'crismo_test_xxx',
        environment: 'staging' as const,
        endpoint: '',
      };
      const resolved = resolveEndpoint(creds);
      expect(resolved.source).toBe('default');
      expect(resolved.url).toBe(getDefaultEndpoint('staging'));
    });

    it('whitespace-only env var is ignored', () => {
      process.env[ENV_KEY] = '   ';
      expect(resolveEndpoint('production').source).toBe('default');
    });

    it('saveCredentials persists endpoint override', async () => {
      await saveCredentials(
        'crismo_endpoint_test_xxxxxxxxxxxxxxxxxxxx',
        'production',
        tempDir,
        'https://custom.example.com',
      );
      const loaded = await loadCredentials(tempDir);
      expect(loaded?.endpoint).toBe('https://custom.example.com');
    });

    it('saveCredentials with no endpoint omits the field', async () => {
      await saveCredentials(
        'crismo_no_endpoint_xxxxxxxxxxxxxxxxxxxx',
        'production',
        tempDir,
      );
      const loaded = await loadCredentials(tempDir);
      expect(loaded).not.toBeNull();
      expect(loaded!.endpoint).toBeUndefined();
    });
  });
});

describe('CrismoCloudClient', () => {
  it('should construct with apiKey and default environment', () => {
    const client = new CrismoCloudClient('crismo_test_key');
    expect(client).toBeInstanceOf(CrismoCloudClient);
  });

  it('should construct with apiKey and staging environment', () => {
    const client = new CrismoCloudClient('crismo_test_key', 'staging');
    expect(client).toBeInstanceOf(CrismoCloudClient);
  });

  it('should construct with apiKey and production environment', () => {
    const client = new CrismoCloudClient('crismo_test_key', 'production');
    expect(client).toBeInstanceOf(CrismoCloudClient);
  });
});

describe('CrismoCloudClient.request — timeout & retry', () => {
  const okResponse = (data: unknown) =>
    ({
      ok: true,
      status: 200,
      json: async () => data,
      text: async () => JSON.stringify(data),
    }) as unknown as Response;

  const errResponse = (status: number) =>
    ({
      ok: false,
      status,
      json: async () => ({}),
      text: async () => `error ${status}`,
    }) as unknown as Response;

  const abortError = () => {
    const e = new Error('aborted');
    e.name = 'AbortError';
    return e;
  };

  let originalFetch: typeof globalThis.fetch;

  beforeEach(() => {
    originalFetch = globalThis.fetch;
    vi.useFakeTimers();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('retries once on a transient 503 and then succeeds', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(errResponse(503))
      .mockResolvedValueOnce(okResponse([{ id: 'd1' }]));
    globalThis.fetch = fetchMock as unknown as typeof globalThis.fetch;

    const client = new CrismoCloudClient('crismo_test_key');
    const p = client.listDiagrams();
    await vi.runAllTimersAsync(); // flush backoff delay
    const result = await p;

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(result).toEqual([{ id: 'd1' }]);
  });

  it('retries on a timeout (AbortError) and then succeeds', async () => {
    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(abortError())
      .mockResolvedValueOnce(okResponse({ ok: true }));
    globalThis.fetch = fetchMock as unknown as typeof globalThis.fetch;

    const client = new CrismoCloudClient('crismo_test_key');
    const p = client.request('GET', '/auth/status');
    await vi.runAllTimersAsync();
    const result = await p;

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(result).toEqual({ ok: true });
  });

  it('throws a clean timeout error after exhausting retries', async () => {
    const fetchMock = vi.fn().mockRejectedValue(abortError());
    globalThis.fetch = fetchMock as unknown as typeof globalThis.fetch;

    const client = new CrismoCloudClient('crismo_test_key');
    const p = client.listDiagrams();
    // Attach a rejection handler up front so the flushed rejection isn't
    // treated as unhandled while timers advance.
    const settled = p.catch((e: Error) => e);
    await vi.runAllTimersAsync();
    const err = await settled;

    // 1 initial + 2 retries = 3 attempts
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect((err as Error).message).toMatch(/timed out/i);
    expect((err as Error).message).toMatch(/3 attempts/);
  });

  it('does NOT retry on a non-transient 404 and surfaces the status', async () => {
    const fetchMock = vi.fn().mockResolvedValue(errResponse(404));
    globalThis.fetch = fetchMock as unknown as typeof globalThis.fetch;

    const client = new CrismoCloudClient('crismo_test_key');
    await expect(client.listDiagrams()).rejects.toThrow(/404/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('passes an AbortSignal to fetch on every attempt', async () => {
    const fetchMock = vi.fn().mockResolvedValue(okResponse([]));
    globalThis.fetch = fetchMock as unknown as typeof globalThis.fetch;

    const client = new CrismoCloudClient('crismo_test_key');
    await client.listDiagrams();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const opts = fetchMock.mock.calls[0][1] as RequestInit;
    expect(opts.signal).toBeInstanceOf(AbortSignal);
  });
});
