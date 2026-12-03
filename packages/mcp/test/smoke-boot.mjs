#!/usr/bin/env node
// @ts-check
/**
 * Hermetic pack-and-boot smoke test for @crismo-io/mcp.
 *
 * Reproduces a real publish OFFLINE (no registry, no secrets, no external HTTP)
 * and asserts the three regression classes that have actually shipped:
 *
 *   A. INSTALLABILITY  — the published tarball installs from a clean dir.
 *      (0.4.0 shipped a `@crismo/cloud: workspace:*` dep → uninstallable.)
 *   B. BOOT            — the server starts and completes the MCP `initialize`
 *      handshake and returns its tool list.
 *      (a broken bundle → "Server disconnected".)
 *   C. ENV-KEY AUTH    — with CRISMO_API_KEY in the environment and NO on-disk
 *      credentials, the server uses the env key (makes an HTTP call to
 *      CRISMO_API_URL) rather than falling back to disk and reporting
 *      "no credentials found".
 *      (0.4.x dropped buildClient() → every env-key host broke.)
 *
 * Flow:
 *   build → scripts/mcp-pack.mjs (staged publishable pkg) → `npm pack` →
 *   `npm install <tarball>` into a throwaway dir → spawn the installed bin with
 *   CRISMO_API_KEY set + CRISMO_API_URL pointed at a local 401 stub +
 *   CRISMO_CREDENTIALS_DIR pointed at an EMPTY dir → drive JSON-RPC over stdio.
 *
 * Exit 0 = all assertions pass. Non-zero = a regression is present.
 */
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, '..', '..', '..');
const mcpDir = resolve(__dirname, '..');

const EXPECTED_TOOLS = ['crismo_auth_status', 'crismo_attr_create', 'crismo_dict_create'];
const MIN_TOOL_COUNT = 50;          // a truncated bundle should fail loudly
const MIN_TOOLS_REACHING_API = 20;  // self-check: the sweep must not be vacuous
const STEP_TIMEOUT_MS = 20_000;

function log(s) { process.stderr.write(`${s}\n`); }
function die(s) { log(`\n  ✗ ${s}\n`); process.exit(1); }
function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', ...opts });
  if (r.status !== 0) die(`\`${cmd} ${args.join(' ')}\` failed:\n${r.stderr || r.stdout}`);
  return r.stdout.trim();
}

async function main() {
  // 1. Build the package (idempotent; CI may have already built).
  log('• building @crismo-io/mcp …');
  // `@crismo-io/mcp...` (trailing ellipsis) = the package AND its dependencies.
  // Without it, pnpm builds only packages/mcp — and tsup then fails to bundle
  // @crismo/cloud, whose dist/ does not exist in a clean checkout:
  //   ✘ Could not resolve "@crismo/cloud" … "./dist/index.js" was not found
  // That made this script unrunnable from a fresh clone, which is one reason
  // it survived so long without ever executing in CI.
  run('pnpm', ['--filter', '@crismo-io/mcp...', 'build'], { cwd: repoRoot });

  // 2. Stage the publishable package via the SAME transform the real publish uses.
  log('• staging publishable package via scripts/mcp-pack.mjs …');
  const stage = run('node', [join(repoRoot, 'scripts', 'mcp-pack.mjs')]).split('\n').pop();

  // 3. npm pack the staged dir → a real tarball.
  log('• npm pack …');
  const tgzName = run('npm', ['pack', '--silent'], { cwd: stage }).split('\n').pop();
  const tarball = join(stage, tgzName);

  // 4. Install the tarball into a clean, isolated dir (Assertion A).
  const consumer = mkdtempSync(join(tmpdir(), 'mcp-consumer-'));
  log(`• installing tarball into clean dir ${consumer} …`);
  run('npm', ['init', '-y'], { cwd: consumer });
  run('npm', ['install', '--no-audit', '--no-fund', tarball], { cwd: consumer });
  const binPath = join(consumer, 'node_modules', '.bin', 'crismo-mcp');

  // 5. Local 401 stub so the env-key auth path is observable WITHOUT a real key
  //    and WITHOUT hitting the internet.
  const stub = createServer((_req, res) => {
    res.writeHead(401, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: 'stub: invalid api key' }));
  });
  await new Promise((r) => stub.listen(0, '127.0.0.1', r));
  const stubPort = stub.address().port;

  // 6. Boot the installed server with env-key auth + empty creds dir.
  const emptyCreds = mkdtempSync(join(tmpdir(), 'mcp-nocreds-'));
  log(`• booting server (CRISMO_API_KEY set, creds dir empty, API → 127.0.0.1:${stubPort}) …`);
  const srv = spawn(binPath, [], {
    env: {
      ...process.env,
      // The stub answers 401 on purpose: never report that to Sentry.
      CRISMO_TELEMETRY: '0',
      CRISMO_API_KEY: 'STUBTENANT_fakekey0000000000',
      CRISMO_API_URL: `http://127.0.0.1:${stubPort}`,
      CRISMO_ENVIRONMENT: 'production',
      CRISMO_CREDENTIALS_DIR: emptyCreds,
    },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let stderr = '';
  srv.stderr.on('data', (d) => { stderr += d.toString(); });

  // newline-delimited JSON-RPC reader, resolves a promise per response id
  const pending = new Map();
  let buf = '';
  srv.stdout.on('data', (chunk) => {
    buf += chunk.toString();
    let nl;
    while ((nl = buf.indexOf('\n')) !== -1) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      let msg;
      try { msg = JSON.parse(line); } catch { continue; }
      if (msg.id != null && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
    }
  });
  const send = (obj) => srv.stdin.write(JSON.stringify(obj) + '\n');
  const rpc = (id, method, params) =>
    new Promise((resolveP, rejectP) => {
      const t = setTimeout(() => rejectP(new Error(`timeout waiting for ${method} (id ${id})`)), STEP_TIMEOUT_MS);
      pending.set(id, (m) => { clearTimeout(t); resolveP(m); });
      send({ jsonrpc: '2.0', id, method, params });
    });

  const cleanup = () => { try { srv.kill('SIGKILL'); } catch {} stub.close(); };

  try {
    // Assertion B — initialize handshake
    const init = await rpc(1, 'initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'smoke', version: '1' },
    });
    if (init?.result?.serverInfo?.name !== 'crismo')
      throw new Error(`bad initialize result: ${JSON.stringify(init)}`);
    send({ jsonrpc: '2.0', method: 'notifications/initialized' });
    log(`  ✓ B: boot + initialize (serverInfo ${init.result.serverInfo.name}@${init.result.serverInfo.version})`);

    // Assertion B(ii) — tools/list contains the expected tools
    const tools = await rpc(2, 'tools/list', {});
    const names = (tools?.result?.tools || []).map((t) => t.name);
    const missing = EXPECTED_TOOLS.filter((t) => !names.includes(t));
    if (missing.length) throw new Error(`tools/list missing: ${missing.join(', ')}`);
    if (names.length < MIN_TOOL_COUNT)
      throw new Error(`tools/list returned only ${names.length} tools (expected >= ${MIN_TOOL_COUNT}) — truncated bundle?`);
    log(`  ✓ B: tools/list (${names.length} tools, all expected present)`);

    // Assertion C — env-key auth path is taken by EVERY tool, not just one.
    //
    // WHY A SWEEP AND NOT A SAMPLE
    // ----------------------------
    // This assertion used to call exactly one tool: crismo_auth_status. That
    // tool resolves credentials through the shared entry point, so it could
    // never fail — while crismo_get_diagram and crismo_get_diagram_with_
    // attributes resolved them independently and were broken for every
    // CRISMO_API_KEY host. 0.6.2 shipped that way with a fully green pipeline
    // and reached ~138 downloads before a customer reported it.
    //
    // The round-trip check cannot catch this either: it builds its client
    // directly from API/KEY env vars, so it never exercises credential
    // resolution at all. This sweep is the only gate that does.
    //
    // Arguments are synthesised from each tool's inputSchema. We do not care
    // whether a call succeeds — CRISMO_API_URL points at a stub that 401s
    // everything — only that no tool answers "no credentials found", which
    // means it never looked at the env key at all.
    const placeholder = (schema) => {
      const args = {};
      const props = schema?.properties || {};
      for (const key of schema?.required || []) {
        const p = props[key] || {};
        if (p.type === 'number' || p.type === 'integer') args[key] = 1;
        else if (p.type === 'boolean') args[key] = false;
        else if (p.type === 'array') args[key] = [];
        else if (p.type === 'object') args[key] = {};
        else if (Array.isArray(p.enum) && p.enum.length) args[key] = p.enum[0];
        else args[key] = 'smoke-placeholder';
      }
      return args;
    };

    const lostCreds = [];
    let reachedApi = 0;
    let id = 3;
    for (const tool of tools.result.tools) {
      let res;
      try {
        res = await rpc(++id, 'tools/call', {
          name: tool.name,
          arguments: placeholder(tool.inputSchema),
        });
      } catch (e) {
        throw new Error(`${tool.name}: ${e.message}`);
      }
      const body = JSON.stringify(res?.result ?? res);
      if (/no crismo cloud credentials found/i.test(body)) lostCreds.push(tool.name);
      if (/401|invalid api key|api error|stub/i.test(body)) reachedApi++;
    }

    if (lostCreds.length)
      throw new Error(
        `env-key auth REGRESSED in ${lostCreds.length}/${names.length} tools — they fell back ` +
        `to disk credentials and will fail for every host that authenticates via ` +
        `CRISMO_API_KEY (Claude Desktop, Smithery):\n    ` + lostCreds.join('\n    '),
      );

    if (reachedApi < MIN_TOOLS_REACHING_API)
      throw new Error(
        `only ${reachedApi} tools reached CRISMO_API_URL (expected >= ${MIN_TOOLS_REACHING_API}). ` +
        `The sweep is not actually exercising the auth path, so its green is meaningless.`,
      );

    log(`  ✓ C: env-key auth path taken by all ${names.length} tools (${reachedApi} reached the stub)`);

    log('\n  ✅ MCP smoke test PASSED (installability + boot + env-key auth)\n');
    cleanup();
    process.exit(0);
  } catch (err) {
    log(`\n  ✗ ${err.message}`);
    if (stderr.trim()) log(`  server stderr:\n${stderr.trim()}`);
    cleanup();
    process.exit(1);
  }
}

main().catch((e) => die(e.stack || String(e)));
