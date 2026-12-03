/**
 * Drift guard: no consumer may hand-build a mutating request body.
 *
 * THE BUG THIS PREVENTS
 * ---------------------
 * CLI and MCP each called `client.request(method, path, body)` directly for
 * the same 16 mutating operations — two independent copies of every wire
 * contract. Four had drifted from what the API destructures:
 *
 *   dict_link_element  sent `dictId`       API reads `dictionaryId`  -> 400
 *   attr_set_element   sent `dictEntries`  API reads `dictionaryEntryIds`
 *   attr_set_entry     sent `dictEntries`  API reads `dictionaryEntryIds`
 *   share_create       sent snapshot/comments/flags/access/anonymousComments
 *                      API reads snapshotMode/commentsEnabled/flagsEnabled/
 *                                accessMode/allowAnonymousComments
 *
 * Three of those returned `success: true` while persisting nothing, because
 * the API coerces missing fields to null and never validates that anything
 * was supplied. They were invisible to any caller that did not read the value
 * back — including the "verified live" check on the original ticket, which
 * used the CLI, i.e. the copy that happened to be correct.
 *
 * Two more operations (`vc_add_segment`, `attr_create`) carried explicit
 * mapping comments, meaning this exact failure had already been hit and
 * patched twice, instance by instance. Nothing structural prevented the next
 * one. This test is that structure.
 *
 * GET/DELETE and body-less POSTs are exempt: with no body there is nothing to
 * drift. The rule is specifically about hand-built bodies.
 */
import { describe, test, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'fs';
import { join, relative, resolve } from 'path';

const PKGS = resolve(__dirname, '../../..');

function walk(dir: string, acc: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (entry === 'node_modules' || entry === 'dist' || entry === '__tests__') continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) walk(full, acc);
    else if (/\.ts$/.test(entry) && !/\.test\.ts$/.test(entry)) acc.push(full);
  }
  return acc;
}

/** `request('POST', <path>,` — a mutating call that passes a body. */
const MUTATING_WITH_BODY =
  /request<[^>]*>\(\s*['"`](?:POST|PUT|PATCH)['"`]\s*,\s*[^,)]+,/g;

describe('drift guard', () => {
  const consumers = [
    { name: 'mcp', dir: join(PKGS, 'mcp/src') },
    { name: 'cli', dir: join(PKGS, 'cli/src') },
  ];

  for (const { name, dir } of consumers) {
    test(`${name} builds no mutating request bodies by hand`, () => {
      const offenders: string[] = [];

      for (const file of walk(dir)) {
        const src = readFileSync(file, 'utf8');
        const matches = src.match(MUTATING_WITH_BODY);
        if (matches) {
          for (const m of matches) {
            offenders.push(`${relative(PKGS, file)}  ->  ${m.replace(/\s+/g, ' ').trim()}`);
          }
        }
      }

      expect(
        offenders,
        `These construct a mutating request body outside the typed client, so ` +
        `${name} can disagree with the API (and with the other consumer) and ` +
        `nothing will catch it.\n\n` +
        `Fix: add a typed method to packages/cloud/src/client.ts that owns the ` +
        `body shape, then call it here.\n\n  ` + offenders.join('\n  '),
      ).toEqual([]);
    });
  }

  test('the guard regex actually matches the pattern it forbids', () => {
    // guard against a silently-broken regex making the checks vacuous
    const sample = `await c.request<any>('POST', \`/x/\${id}\`, { foo: 1 });`;
    expect(sample.match(MUTATING_WITH_BODY)).not.toBeNull();

    const exempt = `await c.request<any>('GET', \`/x/\${id}\`);`;
    expect(exempt.match(MUTATING_WITH_BODY)).toBeNull();

    const bodyless = `await c.request<any>('POST', \`/x/\${id}/restore\`);`;
    expect(bodyless.match(MUTATING_WITH_BODY)).toBeNull();
  });
});
