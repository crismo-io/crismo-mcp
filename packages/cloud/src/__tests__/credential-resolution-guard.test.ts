/**
 * Credential-resolution guard: the env-var auth path lives in ONE place.
 *
 * THE RULE
 * --------
 * `CRISMO_API_KEY` (and its companions) may be read only by the cloud auth
 * layer, inside `loadCredentials()`. Every consumer — CLI, MCP, every tool
 * handler — gets credentials by calling into that layer and never resolves
 * them itself.
 *
 * WHY: THIS HAS SHIPPED THREE TIMES
 * ---------------------------------
 * Hosted MCP configs (Claude Desktop, Smithery) authenticate by injecting
 * CRISMO_API_KEY into the server environment. They never write
 * ~/.crismo/credentials.json. So the moment a code path resolves credentials
 * from disk only, every one of those hosts gets:
 *
 *     "No Crismo Cloud credentials found."
 *
 *   0.4.x  withClient() called fromCredentials() directly, dropping the env
 *          path                                               (fixed e0bfea2)
 *   0.5.0  get_diagram diverged the same way       (per the 0.6.0 src comment)
 *   0.6.x  env logic moved back UP into mcp/server.ts's buildClient(), so:
 *            - get_diagram + get_diagram_with_attributes call
 *              CrismoCloudClient.fromCredentials() directly  -> broken
 *            - the ENTIRE CLI (59 call sites) lost env-var auth  -> broken
 *          while crismo_auth_status kept reporting healthy, because IT goes
 *          through buildClient().                                 <- CURRENT
 *
 * Published 0.6.0 had this right: resolution sat in the cloud auth layer, so
 * every caller inherited it and none could diverge. Its own source says so:
 *
 *     "This wrapper intentionally holds NO env logic of its own (duplicating
 *      it here is exactly what let get_diagram diverge and break every
 *      CRISMO_API_KEY host in 0.5.0)."
 *
 * That design exists in no commit — it shipped from an uncommitted tree, so
 * `main` silently regressed to the broken shape. This test is what makes the
 * correct design enforceable instead of foldoric.
 *
 * WHY NOTHING ELSE CATCHES IT
 * ---------------------------
 *   - `pnpm test` is `vitest --passWithNoTests` for packages/mcp: no tests.
 *   - test/smoke-boot.mjs DOES assert the env-key path with an empty creds
 *     dir, but calls 1 tool out of 56 (crismo_auth_status) — which routes
 *     through buildClient() and therefore cannot fail. And it is wired into
 *     neither CI nor release.mjs, so it never runs at all.
 *   - A sampled check cannot catch a bug that lives in the unsampled
 *     variants. This one is structural: it reads every source file.
 */
import { describe, test, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'fs';
import { join, relative, resolve } from 'path';

const PKGS = resolve(__dirname, '../../..');

/** The only file permitted to read auth environment variables. */
const SANCTIONED = 'cloud/src/auth.ts';

/** Env vars that carry credentials. Reading these IS credential resolution. */
const AUTH_ENV_VARS = ['CRISMO_API_KEY', 'CRISMO_ENVIRONMENT', 'CRISMO_API_URL'];

const READS_AUTH_ENV = new RegExp(
  `process\\.env(?:\\.(?:${AUTH_ENV_VARS.join('|')})\\b|\\[\\s*['"\`](?:${AUTH_ENV_VARS.join('|')})['"\`]\\s*\\])`,
  'g',
);

function walk(dir: string, acc: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (entry === 'node_modules' || entry === 'dist' || entry === '__tests__') continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) walk(full, acc);
    else if (/\.ts$/.test(entry) && !/\.test\.ts$/.test(entry)) acc.push(full);
  }
  return acc;
}

describe('credential-resolution guard', () => {
  test(`auth env vars are read only in ${SANCTIONED}`, () => {
    const offenders: string[] = [];

    for (const pkg of ['cloud', 'cli', 'mcp']) {
      for (const file of walk(join(PKGS, pkg, 'src'))) {
        const rel = relative(PKGS, file);
        if (rel === SANCTIONED) continue;

        const src = readFileSync(file, 'utf8');
        // strip comments: the doc block ABOVE buildClient() names the env var
        // legitimately, and flagging prose would make this guard unusable.
        const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

        for (const m of code.match(READS_AUTH_ENV) || []) {
          offenders.push(`${rel}  ->  ${m}`);
        }
      }
    }

    expect(
      offenders,
      `Credential resolution must happen ONLY in ${SANCTIONED}, inside ` +
      `loadCredentials(). These resolve it themselves, so they can diverge ` +
      `from it — and the callers that DON'T go through them silently lose ` +
      `env-var auth.\n\n` +
      `That is exactly how 0.4.x, 0.5.0 and 0.6.x each broke every host that ` +
      `authenticates via CRISMO_API_KEY, while crismo_auth_status kept ` +
      `reporting healthy.\n\n` +
      `Fix: move the env lookup into loadCredentials() and let every caller ` +
      `inherit it.\n\n  ` + offenders.join('\n  '),
    ).toEqual([]);
  });

  test('the guard detects what it forbids, and ignores prose', () => {
    // a broken regex must not make the check vacuously green
    expect('const k = process.env.CRISMO_API_KEY?.trim();'.match(READS_AUTH_ENV)).not.toBeNull();
    expect("const k = process.env['CRISMO_API_KEY'];".match(READS_AUTH_ENV)).not.toBeNull();
    expect('const e = process.env.CRISMO_ENVIRONMENT;'.match(READS_AUTH_ENV)).not.toBeNull();

    // unrelated env vars are fine (e.g. CRISMO_CREDENTIALS_DIR, used by tests)
    expect('process.env.CRISMO_CREDENTIALS_DIR'.match(READS_AUTH_ENV)).toBeNull();
    expect('process.env.CI'.match(READS_AUTH_ENV)).toBeNull();
  });
});
