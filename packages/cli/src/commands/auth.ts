import type { Command } from 'commander';
import {
  saveCredentials,
  loadCredentials,
  clearCredentials,
  parseKeyPrefix,
  resolveEndpoint,
  validateEndpoint,
  getDefaultEndpoint,
  loadStore,
  saveStore,
  getActive,
  setActive,
  findProfileByTenantId,
  addOrRefreshProfile,
  removeProfile,
  renameProfile,
  parseTenantPrefix,
  CrismoCloudClient,
} from '@crismo/cloud';
import type { Profile } from '@crismo/cloud';

/**
 * Register the `auth` command group.
 *
 * Subcommands:
 *   crismo auth status                                  show active profile + tenant
 *   crismo auth profile add --key <k> [--env] [--as] [--skip-validation]
 *   crismo auth profile use    <slug>
 *   crismo auth profile list                            list all profiles
 *   crismo auth profile show   [<slug>]                 default: active
 *   crismo auth profile remove [<slug>]                 default: active
 *   crismo auth profile rename <old> <new>
 *   crismo auth set-env <env>                           mutate active profile's env
 *   crismo auth set-endpoint <url> [--reset]            mutate active profile's endpoint
 *   crismo auth clear                                   wipe the credentials file
 *   crismo auth set-key <key>                           DEPRECATED — use profile add
 *
 * Endpoint resolution precedence (highest first):
 *   1. CRISMO_API_URL env var
 *   2. profile.endpoint
 *   3. Built-in default for the environment
 */
export function registerAuthCommand(program: Command): void {
  const auth = program
    .command('auth')
    .description('Manage Crismo Cloud authentication');

  // ── auth status ─────────────────────────────────────────────────────────

  auth
    .command('status')
    .description('Show current authentication status')
    .action(async () => {
      try {
        const store = await loadStore();
        const active = getActive(store);
        if (!active) {
          console.log('Not authenticated.');
          console.log('Run "crismo auth profile add --key <key>" to authenticate.');
          return;
        }
        const resolved = resolveEndpoint({
          apiKey: active.apiKey,
          environment: active.environment,
          endpoint: active.endpoint ?? undefined,
        });
        console.log(`Active profile: ${active.slug}`);
        console.log(`  Tenant:    ${active.tenantName} (${active.tenantId})`);
        console.log(`  Key:       ${parseKeyPrefix(active.apiKey)}`);
        console.log(`  Env:       ${active.environment}`);
        console.log(`  Endpoint:  ${resolved.url}${formatSourceTag(resolved.source)}`);
        if (resolved.source !== 'default') {
          console.log(`  Default:   ${getDefaultEndpoint(active.environment)}`);
        }
        if (resolved.source === 'env') {
          console.log('  (override via CRISMO_API_URL — unset the env var to revert)');
        } else if (resolved.source === 'override') {
          console.log('  (override saved in profile — clear with "crismo auth set-endpoint --reset")');
        }
        if (active.lastUsedAt) {
          console.log(`  Last used: ${formatDate(active.lastUsedAt)}`);
        }

        const others = Object.values(store.profiles)
          .filter((p) => p.slug !== active.slug)
          .map((p) => p.slug);
        if (others.length > 0) {
          console.log('');
          console.log(`Other profiles: ${others.join(', ')}`);
          console.log('  (use `crismo auth profile use <name>` to switch)');
        }
      } catch (err) {
        console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
        process.exit(1);
      }
    });

  // ── auth profile … ──────────────────────────────────────────────────────

  const profile = auth
    .command('profile')
    .description('Manage credential profiles');

  profile
    .command('add')
    .description('Add a credential profile (validates the key + fetches the tenant name)')
    .requiredOption('--key <key>', 'API key (must start with crismo_)')
    .option('--env <env>', 'Environment: staging or production', 'production')
    .option('--as <slug>', 'Override the auto-derived profile slug (new profiles only)')
    .option('--endpoint <url>', 'Custom API endpoint for this profile')
    .option('--skip-validation', 'Store without round-tripping /tenants/me (offline mode)')
    .action(async (opts: {
      key: string;
      env: string;
      as?: string;
      endpoint?: string;
      skipValidation?: boolean;
    }) => {
      try {
        if (!opts.key.startsWith('crismo_')) {
          console.error('Error: API key must start with "crismo_".');
          process.exit(1);
        }
        if (opts.env !== 'staging' && opts.env !== 'production') {
          console.error('Error: --env must be "staging" or "production".');
          process.exit(1);
        }
        if (opts.as && !/^[a-z0-9-]+$/.test(opts.as)) {
          console.error('Error: --as <slug> must match [a-z0-9-]+.');
          process.exit(1);
        }

        const env = opts.env as 'staging' | 'production';
        let tenantId: string;
        let tenantName: string;

        if (opts.skipValidation) {
          tenantId = parseTenantPrefix(opts.key);
          tenantName = tenantId;
          console.log('⚠ --skip-validation set: not contacting Crismo Cloud.');
        } else {
          const probe = new CrismoCloudClient({
            apiKey: opts.key,
            environment: env,
            endpoint: opts.endpoint,
          });
          try {
            const tenant = await probe.getTenant();
            tenantId = tenant.id;
            tenantName = tenant.displayName ?? tenant.name ?? tenant.id;
          } catch (e) {
            const msg = e instanceof Error ? e.message : String(e);
            if (msg.includes('401')) {
              console.error('Error: Invalid API key.');
            } else if (msg.includes('403')) {
              console.error('Error: Key valid but lacks permission to read tenant info.');
            } else if (msg.includes('ENOTFOUND') || msg.includes('ECONNREFUSED') || msg.includes('fetch failed')) {
              console.error(`Error: Could not reach ${env}. Wrong --env? Or use --skip-validation.`);
              console.error(`  ${msg}`);
            } else {
              console.error(`Error: ${msg}`);
            }
            process.exit(1);
          }
        }

        const store = await loadStore();
        const { profile: resolved, refreshed } = addOrRefreshProfile(store, {
          apiKey: opts.key,
          environment: env,
          endpoint: opts.endpoint ?? null,
          tenantId,
          tenantName,
          desiredSlug: opts.as,
        });
        await saveStore(store);

        if (refreshed) {
          console.log(`✓ Refreshed profile "${resolved.slug}" for "${resolved.tenantName}"`);
        } else {
          console.log(`✓ Added profile "${resolved.slug}" for "${resolved.tenantName}"`);
        }
        console.log(`  Tenant: ${resolved.tenantName} (${resolved.tenantId})`);
        console.log(`  Env:    ${resolved.environment}`);
      } catch (err) {
        console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
        process.exit(1);
      }
    });

  profile
    .command('use')
    .description('Switch the active profile')
    .argument('<slug>', 'Profile slug (see `crismo auth profile list`)')
    .action(async (slug: string) => {
      try {
        const store = await loadStore();
        if (!store.profiles[slug]) {
          console.error(`Error: profile "${slug}" does not exist.`);
          console.error('Run `crismo auth profile list` to see available profiles.');
          process.exit(1);
        }
        setActive(store, slug);
        await saveStore(store);
        const p = store.profiles[slug];
        console.log(`✓ Switched to "${slug}" — ${p.tenantName} (${p.environment})`);
      } catch (err) {
        console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
        process.exit(1);
      }
    });

  profile
    .command('list')
    .alias('ls')
    .description('List all credential profiles')
    .option('--json', 'Output as JSON (apiKey redacted)')
    .action(async (opts: { json?: boolean }) => {
      try {
        const store = await loadStore();
        const profiles = Object.values(store.profiles).sort((a, b) => {
          // active first, then by lastUsedAt desc nulls last
          if (a.slug === store.current) return -1;
          if (b.slug === store.current) return 1;
          if (a.lastUsedAt && !b.lastUsedAt) return -1;
          if (!a.lastUsedAt && b.lastUsedAt) return 1;
          return (b.lastUsedAt ?? '').localeCompare(a.lastUsedAt ?? '');
        });

        if (opts.json) {
          const out = profiles.map((p) => ({
            slug: p.slug,
            tenantId: p.tenantId,
            tenantName: p.tenantName,
            environment: p.environment,
            endpoint: p.endpoint,
            keyPrefix: parseKeyPrefix(p.apiKey),
            lastUsedAt: p.lastUsedAt,
            addedAt: p.addedAt,
            active: p.slug === store.current,
          }));
          console.log(JSON.stringify(out, null, 2));
          return;
        }

        if (profiles.length === 0) {
          console.log('No profiles. Run "crismo auth profile add --key <key>" to add one.');
          return;
        }
        const widths = {
          name: Math.max(4, ...profiles.map((p) => p.slug.length)),
          tenant: Math.max(6, ...profiles.map((p) => p.tenantName.length)),
          env: 10,
          last: 19,
        };
        const head = (s: string, w: number) => s.padEnd(w);
        console.log(
          `${head('NAME', widths.name)}  ${head('TENANT', widths.tenant)}  ${head('ENV', widths.env)}  ${head('LAST USED', widths.last)}  ACTIVE`,
        );
        for (const p of profiles) {
          const last = p.lastUsedAt ? formatDate(p.lastUsedAt) : '—';
          const active = p.slug === store.current ? '←' : '';
          console.log(
            `${head(p.slug, widths.name)}  ${head(p.tenantName, widths.tenant)}  ${head(p.environment, widths.env)}  ${head(last, widths.last)}  ${active}`,
          );
        }
      } catch (err) {
        console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
        process.exit(1);
      }
    });

  profile
    .command('show')
    .description('Show full details of a profile (defaults to active)')
    .argument('[slug]', 'Profile slug; omit for active profile')
    .option('--json', 'Output as JSON (apiKey redacted)')
    .action(async (slug: string | undefined, opts: { json?: boolean }) => {
      try {
        const store = await loadStore();
        const target: Profile | null = slug
          ? store.profiles[slug] ?? null
          : getActive(store);
        if (!target) {
          if (slug) {
            console.error(`Error: profile "${slug}" does not exist.`);
          } else {
            console.error('Error: no active profile. Run `crismo auth profile add --key <key>` first.');
          }
          process.exit(1);
        }
        const resolved = resolveEndpoint({
          apiKey: target.apiKey,
          environment: target.environment,
          endpoint: target.endpoint ?? undefined,
        });
        if (opts.json) {
          console.log(
            JSON.stringify(
              {
                slug: target.slug,
                tenantId: target.tenantId,
                tenantName: target.tenantName,
                environment: target.environment,
                endpoint: target.endpoint,
                keyPrefix: parseKeyPrefix(target.apiKey),
                resolvedEndpoint: resolved,
                addedAt: target.addedAt,
                lastUsedAt: target.lastUsedAt,
                active: target.slug === store.current,
              },
              null,
              2,
            ),
          );
          return;
        }
        console.log(`Profile: ${target.slug}${target.slug === store.current ? '  ← active' : ''}`);
        console.log(`  Tenant:    ${target.tenantName} (${target.tenantId})`);
        console.log(`  Key:       ${parseKeyPrefix(target.apiKey)}`);
        console.log(`  Env:       ${target.environment}`);
        console.log(`  Endpoint:  ${resolved.url}${formatSourceTag(resolved.source)}`);
        console.log(`  Added:     ${formatDate(target.addedAt)}`);
        console.log(`  Last used: ${target.lastUsedAt ? formatDate(target.lastUsedAt) : '—'}`);
      } catch (err) {
        console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
        process.exit(1);
      }
    });

  profile
    .command('remove')
    .alias('rm')
    .description('Remove a profile (defaults to active; clears active when removed)')
    .argument('[slug]', 'Profile slug; omit for active profile')
    .action(async (slug: string | undefined) => {
      try {
        const store = await loadStore();
        const target = slug ?? store.current;
        if (!target) {
          console.error('Error: no active profile to remove.');
          process.exit(1);
        }
        if (!store.profiles[target]) {
          console.error(`Error: profile "${target}" does not exist.`);
          process.exit(1);
        }
        const wasActive = target === store.current;
        const removed = removeProfile(store, target);
        await saveStore(store);
        console.log(`✓ Removed profile "${removed!.slug}"`);
        if (wasActive) {
          console.log('  (was active — no profile is currently active)');
          console.log('  Run `crismo auth profile use <slug>` to switch to another profile.');
        }
      } catch (err) {
        console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
        process.exit(1);
      }
    });

  profile
    .command('rename')
    .description('Rename a profile slug (does not change tenant identity)')
    .argument('<old>', 'Existing profile slug')
    .argument('<new>', 'New profile slug ([a-z0-9-]+)')
    .action(async (oldSlug: string, newSlug: string) => {
      try {
        const store = await loadStore();
        renameProfile(store, oldSlug, newSlug);
        await saveStore(store);
        console.log(`✓ Renamed "${oldSlug}" → "${newSlug}"`);
      } catch (err) {
        console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
        process.exit(1);
      }
    });

  // ── Legacy single-credential commands (kept for backwards-compat) ──────

  auth
    .command('set-key')
    .description('Store a Crismo Cloud API key (deprecated — use `auth profile add`)')
    .argument('<key>', 'API key (must start with crismo_)')
    .action(async (key: string) => {
      try {
        if (!key.startsWith('crismo_')) {
          console.error('Error: API key must start with "crismo_".');
          process.exit(1);
        }
        const store = await loadStore();
        const existing = findProfileByTenantId(store, parseTenantPrefix(key)) ?? getActive(store);
        const env = existing?.environment ?? 'production';
        await saveCredentials(key, env, undefined, existing?.endpoint ?? undefined);
        const resolved = resolveEndpoint({ apiKey: key, environment: env, endpoint: existing?.endpoint ?? undefined });
        console.log(`✓ API key stored (${parseKeyPrefix(key)})`);
        console.log(`  Environment: ${env}`);
        console.log(`  Endpoint:    ${resolved.url}${formatSourceTag(resolved.source)}`);
        console.log('');
        console.log('ℹ Tip: `crismo auth set-key` is deprecated. Use:');
        console.log('       crismo auth profile add --key <key>');
        console.log('   to validate the key + auto-name the profile after the tenant.');
      } catch (err) {
        console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
        process.exit(1);
      }
    });

  auth
    .command('clear')
    .description('Remove ALL stored credentials (every profile)')
    .action(async () => {
      try {
        await clearCredentials();
        console.log('✓ Credentials cleared.');
      } catch (err) {
        console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
        process.exit(1);
      }
    });

  auth
    .command('set-env')
    .description("Switch the active profile's environment (staging or production)")
    .argument('<env>', 'Environment: staging or production')
    .action(async (env: string) => {
      try {
        if (env !== 'staging' && env !== 'production') {
          console.error('Error: Environment must be "staging" or "production".');
          process.exit(1);
        }
        const creds = await loadCredentials();
        if (!creds) {
          console.error('Error: No active profile. Run "crismo auth profile add --key <key>" first.');
          process.exit(1);
        }
        // Preserve any explicit endpoint override across env switches
        await saveCredentials(creds.apiKey, env, undefined, creds.endpoint);
        const resolved = resolveEndpoint({ ...creds, environment: env });
        console.log(`✓ Environment set to ${env}`);
        console.log(`  Endpoint: ${resolved.url}${formatSourceTag(resolved.source)}`);
      } catch (err) {
        console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
        process.exit(1);
      }
    });

  auth
    .command('set-endpoint')
    .description("Set a custom Crismo Cloud API endpoint on the active profile")
    .argument('[url]', 'Custom API base URL (e.g. https://api.crismo.example.com)')
    .option('--reset', 'Clear the saved endpoint override and revert to the environment default')
    .action(async (url: string | undefined, opts: { reset?: boolean }) => {
      try {
        const creds = await loadCredentials();
        if (!creds) {
          console.error('Error: No active profile. Run "crismo auth profile add --key <key>" first.');
          process.exit(1);
        }

        if (opts.reset) {
          if (url) {
            console.error('Error: pass either <url> OR --reset, not both.');
            process.exit(1);
          }
          await saveCredentials(creds.apiKey, creds.environment, undefined, undefined);
          const resolved = resolveEndpoint({ ...creds, endpoint: undefined });
          console.log('✓ Endpoint override cleared.');
          console.log(`  Endpoint: ${resolved.url}${formatSourceTag(resolved.source)}`);
          if (resolved.source === 'env') {
            console.log('  Note: CRISMO_API_URL env var is still set and takes precedence.');
          }
          return;
        }

        if (!url) {
          console.error('Error: provide a URL, or use --reset to clear the override.');
          console.error('Usage: crismo auth set-endpoint <url>');
          console.error('       crismo auth set-endpoint --reset');
          process.exit(1);
        }
        let checked: { url: string; warning?: string };
        try {
          checked = validateEndpoint(url);
        } catch (e) {
          console.error(`Error: ${e instanceof Error ? e.message : String(e)}`);
          process.exit(1);
        }
        if (checked.warning) console.error(`Warning: ${checked.warning}`);
        await saveCredentials(creds.apiKey, creds.environment, undefined, checked.url);
        const resolved = resolveEndpoint({ ...creds, endpoint: checked.url });
        console.log('✓ Endpoint override saved.');
        console.log(`  Endpoint: ${resolved.url}${formatSourceTag(resolved.source)}`);
        if (resolved.source === 'env') {
          console.log('  Note: CRISMO_API_URL env var is set and takes precedence over this override.');
        }
      } catch (err) {
        console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
        process.exit(1);
      }
    });
}

function formatSourceTag(source: 'env' | 'override' | 'default'): string {
  switch (source) {
    case 'env':
      return '   [from CRISMO_API_URL]';
    case 'override':
      return '   [override]';
    case 'default':
      return '';
  }
}

function formatDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mi = String(d.getMinutes()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd} ${hh}:${mi}`;
}
