#!/usr/bin/env node
// @ts-check
/**
 * End-to-end LATENCY probe for the Crismo MCP server.
 *
 * Unlike smoke-boot.mjs (which fakes the API with a local 401 stub so it can run
 * with no secrets), this drives the *real* backend through the full path a host
 * experiences:
 *
 *     MCP server (stdio) → CrismoCloudClient → HTTPS → Cloud Run `api` → Firestore
 *
 * It exists to catch the failure that actually hurt users: **Cloud Run cold
 * starts** on the `api` function (multi-second first calls / MCP "timeouts").
 * Production runs minInstances:1 so it should never go cold — this asserts that
 * stays true, and flags general API slowdowns.
 *
 * Requires a real API key in CRISMO_API_KEY (a CI secret). If unset, it SKIPS
 * (exit 0) so PRs without the secret don't fail.
 *
 * Method:
 *   1. Boot the locally-built server bin over stdio (same code that ships; we
 *      isolate API latency rather than npx-resolution time).
 *   2. initialize handshake (local — sanity only, not timed as API).
 *   3. crismo_auth_status ×1  → COLD sample (first real round trip).
 *   4. crismo_auth_status ×N  → WARM samples → p50 / p95 / max.
 *      (auth_status is read-only — safe to repeat against production.)
 *   5. Assert budgets; print a table + one machine-readable METRIC json line for
 *      trend tracking. Non-zero exit on any budget breach.
 *
 * Budgets (override via env, all ms):
 *   COLD_BUDGET_MS   (default 3000)  — first call; trips if the warm instance is gone
 *   WARM_P95_BUDGET_MS (default 1200) — steady-state; trips on API slowdown
 *   WARM_SAMPLES     (default 6)
 *
 * Target backend is whatever CRISMO_API_URL / CRISMO_ENVIRONMENT select; the key
 * itself is tenant-scoped, so point it at a dedicated CI tenant.
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, '..', '..', '..');
const mcpDir = resolve(__dirname, '..');

const COLD_BUDGET_MS = Number(process.env.COLD_BUDGET_MS || 3000);
const WARM_P95_BUDGET_MS = Number(process.env.WARM_P95_BUDGET_MS || 1200);
const WARM_SAMPLES = Number(process.env.WARM_SAMPLES || 6);
const STEP_TIMEOUT_MS = Number(process.env.STEP_TIMEOUT_MS || 30_000);

function log(s) { process.stderr.write(`${s}\n`); }
function die(s) { log(`\n  ✗ ${s}\n`); process.exit(1); }

function pct(sorted, p) {
  if (!sorted.length) return 0;
  const i = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[i];
}

if (!process.env.CRISMO_API_KEY) {
  log('• CRISMO_API_KEY not set — SKIPPING e2e latency probe (this is expected on PRs).');
  process.exit(0);
}

// Ensure the bin exists (build if needed).
const bin = join(mcpDir, 'dist', 'bin', 'crismo-mcp.js');
if (!existsSync(bin)) {
  log('• building @crismo/mcp …');
  const r = spawnSync('pnpm', ['--filter', '@crismo-io/mcp', 'build'], { cwd: repoRoot, encoding: 'utf8' });
  if (r.status !== 0) die(`build failed:\n${r.stderr || r.stdout}`);
}

const srv = spawn(process.execPath, [bin], { env: { ...process.env }, stdio: ['pipe', 'pipe', 'pipe'] });
let stderr = '';
srv.stderr.on('data', (d) => { stderr += d.toString(); });

const pending = new Map();
let buf = '';
srv.stdout.on('data', (chunk) => {
  buf += chunk.toString();
  let nl;
  while ((nl = buf.indexOf('\n')) !== -1) {
    const line = buf.slice(0, nl).trim();
    buf = buf.slice(nl + 1);
    if (!line) continue;
    let msg; try { msg = JSON.parse(line); } catch { continue; }
    if (msg.id != null && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
  }
});
const send = (obj) => srv.stdin.write(JSON.stringify(obj) + '\n');
let nextId = 1;
function rpc(method, params) {
  const id = nextId++;
  return new Promise((resolveP, rejectP) => {
    const t = setTimeout(() => rejectP(new Error(`timeout (${STEP_TIMEOUT_MS}ms) waiting for ${method}`)), STEP_TIMEOUT_MS);
    pending.set(id, (m) => { clearTimeout(t); resolveP(m); });
    send({ jsonrpc: '2.0', id, method, params });
  });
}
async function timedAuthStatus() {
  const t0 = performance.now();
  const res = await rpc('tools/call', { name: 'crismo_auth_status', arguments: {} });
  const ms = performance.now() - t0;
  const text = JSON.stringify(res?.result ?? res);
  if (/no credentials found/i.test(text)) throw new Error('auth failed — key not accepted (no credentials found).');
  if (res?.result?.isError) throw new Error(`auth_status errored: ${text}`);
  return { ms, text };
}

const cleanup = () => { try { srv.kill('SIGKILL'); } catch {} };

(async () => {
  try {
    const init = await rpc('initialize', {
      protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'latency', version: '1' },
    });
    if (init?.result?.serverInfo?.name !== 'crismo') throw new Error(`bad initialize: ${JSON.stringify(init)}`);
    send({ jsonrpc: '2.0', method: 'notifications/initialized' });

    // COLD: first real round trip
    const cold = await timedAuthStatus();
    const who = (() => { try { return JSON.parse(JSON.parse(cold.text).content[0].text); } catch { return {}; } })();
    log(`• backend reached: tenant=${who.tenantId || '?'} env=${who.environment || '?'} identity=${who.identity?.name || '?'}`);

    // WARM: steady-state
    const warm = [];
    for (let i = 0; i < WARM_SAMPLES; i++) warm.push((await timedAuthStatus()).ms);
    const sorted = [...warm].sort((a, b) => a - b);
    const p50 = pct(sorted, 50), p95 = pct(sorted, 95), max = sorted[sorted.length - 1];
    const warmMedian = p50;
    const coldGap = cold.ms - warmMedian;

    const r1 = (n) => Math.round(n);
    log('\n  latency (ms)        value     budget');
    log(`  cold (1st call)     ${String(r1(cold.ms)).padStart(6)}    ${String(COLD_BUDGET_MS).padStart(6)}`);
    log(`  warm p50            ${String(r1(p50)).padStart(6)}`);
    log(`  warm p95            ${String(r1(p95)).padStart(6)}    ${String(WARM_P95_BUDGET_MS).padStart(6)}`);
    log(`  warm max            ${String(r1(max)).padStart(6)}`);
    log(`  cold-warm gap       ${String(r1(coldGap)).padStart(6)}`);

    // machine-readable line for trend tracking / dashboards
    console.log(JSON.stringify({
      METRIC: 'mcp_e2e_latency',
      ts: new Date().toISOString(),
      tenant: who.tenantId, env: who.environment,
      cold_ms: r1(cold.ms), warm_p50_ms: r1(p50), warm_p95_ms: r1(p95), warm_max_ms: r1(max),
      cold_warm_gap_ms: r1(coldGap),
      budgets: { cold_ms: COLD_BUDGET_MS, warm_p95_ms: WARM_P95_BUDGET_MS },
    }));

    // cold-start heuristic (advisory)
    if (cold.ms > 2 * warmMedian && cold.ms > 1500) {
      log(`\n  ⚠ likely COLD START: first call ${r1(cold.ms)}ms ≫ warm median ${r1(warmMedian)}ms (the api instance was not warm).`);
    }

    const breaches = [];
    if (cold.ms > COLD_BUDGET_MS) breaches.push(`cold ${r1(cold.ms)}ms > ${COLD_BUDGET_MS}ms (warm instance likely gone / cold start)`);
    if (p95 > WARM_P95_BUDGET_MS) breaches.push(`warm p95 ${r1(p95)}ms > ${WARM_P95_BUDGET_MS}ms (API slowdown)`);
    if (breaches.length) throw new Error(`latency budget breached:\n    - ${breaches.join('\n    - ')}`);

    log('\n  ✅ MCP e2e latency within budget\n');
    cleanup();
    process.exit(0);
  } catch (err) {
    log(`\n  ✗ ${err.message}`);
    if (stderr.trim()) log(`  server stderr:\n${stderr.trim()}`);
    cleanup();
    process.exit(1);
  }
})();
