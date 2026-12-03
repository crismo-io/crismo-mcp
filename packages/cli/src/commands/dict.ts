import type { Command } from 'commander';
import { CrismoCloudClient } from '@crismo/cloud';

export function registerDictCommands(program: Command): void {
  const dict = program.command('dict').description('Dictionary management');

  dict.command('list')
    .description('List all dictionaries')
    .option('--json', 'Output as JSON')
    .action(async (opts: { json?: boolean }) => {
      try {
        const client = await CrismoCloudClient.fromCredentials();
        const r = await client.request<any>('GET', '/dictionaries');
        if (opts.json) { console.log(JSON.stringify(r, null, 2)); return; }
        for (const d of r.dictionaries || []) {
          console.log(`  ${d.id}  ${d.name} (${d.entryCount || 0} entries)`);
        }
      } catch (e: any) { console.error('Error:', e.message); process.exit(1); }
    });

  dict.command('get')
    .description('Get a dictionary with entries')
    .argument('<id>', 'Dictionary ID')
    .option('--json', 'Output as JSON')
    .action(async (id: string, opts: { json?: boolean }) => {
      try {
        const client = await CrismoCloudClient.fromCredentials();
        const d = await client.request<any>('GET', `/dictionaries/${id}`);
        const entries = await client.request<any>('GET', `/dictionaries/${id}/entries`);
        if (opts.json) { console.log(JSON.stringify({ ...d, entries: entries.entries }, null, 2)); return; }
        console.log(`${d.name} — ${d.description || ''}`);
        for (const e of entries.entries || []) {
          console.log(`  • ${e.term}: ${e.definition || '(no definition)'}`);
        }
      } catch (e: any) { console.error('Error:', e.message); process.exit(1); }
    });

  dict.command('create')
    .description('Create a dictionary')
    .requiredOption('--name <name>', 'Dictionary name')
    .option('--description <desc>', 'Description')
    .action(async (opts: { name: string; description?: string }) => {
      try {
        const client = await CrismoCloudClient.fromCredentials();
        const r = await client.createDictionary(opts) as any;
        console.log(`✓ Created "${opts.name}" (${r.id})`);
      } catch (e: any) { console.error('Error:', e.message); process.exit(1); }
    });

  dict.command('delete')
    .description('Delete a dictionary and all entries')
    .argument('<id>', 'Dictionary ID')
    .action(async (id: string) => {
      try {
        const client = await CrismoCloudClient.fromCredentials();
        await client.request<any>('DELETE', `/dictionaries/${id}`);
        console.log('✓ Deleted');
      } catch (e: any) { console.error('Error:', e.message); process.exit(1); }
    });

  dict.command('entries')
    .description('List entries in a dictionary')
    .argument('<dictId>', 'Dictionary ID')
    .option('--json', 'Output as JSON')
    .action(async (dictId: string, opts: { json?: boolean }) => {
      try {
        const client = await CrismoCloudClient.fromCredentials();
        const r = await client.request<any>('GET', `/dictionaries/${dictId}/entries`);
        if (opts.json) { console.log(JSON.stringify(r, null, 2)); return; }
        for (const e of r.entries || []) {
          const usage = e.usageCount ? ` (${e.usageCount} usages)` : '';
          console.log(`  ${e.id}  ${e.term}${usage}`);
        }
      } catch (e: any) { console.error('Error:', e.message); process.exit(1); }
    });

  dict.command('add-entry')
    .description('Add an entry to a dictionary')
    .argument('<dictId>', 'Dictionary ID')
    .requiredOption('--term <term>', 'Entry term')
    .option('--definition <def>', 'Definition')
    .option('--synonyms <syns>', 'Comma-separated synonyms')
    .action(async (dictId: string, opts: { term: string; definition?: string; synonyms?: string }) => {
      try {
        const client = await CrismoCloudClient.fromCredentials();
        const r = await client.addDictionaryEntry(dictId, {
          term: opts.term, definition: opts.definition,
          synonyms: opts.synonyms?.split(',').map(s => s.trim()),
        }) as any;
        console.log(`✓ Added "${opts.term}" (${r.id})`);
      } catch (e: any) { console.error('Error:', e.message); process.exit(1); }
    });

  dict.command('update-entry')
    .description('Update an entry in place (only the flags you pass are changed)')
    .argument('<dictId>', 'Dictionary ID')
    .argument('<entryId>', 'Entry ID')
    .option('--term <term>', 'New term')
    .option('--definition <def>', 'New definition')
    .option('--synonyms <syns>', 'Comma-separated synonyms (replaces the whole list)')
    .action(async (
      dictId: string,
      entryId: string,
      opts: { term?: string; definition?: string; synonyms?: string },
    ) => {
      try {
        const client = await CrismoCloudClient.fromCredentials();
        // Pass only what was supplied. `--definition ""` is a legitimate way to
        // clear a definition, so test for undefined rather than truthiness.
        await client.updateDictionaryEntry(dictId, entryId, {
          ...(opts.term !== undefined ? { term: opts.term } : {}),
          ...(opts.definition !== undefined ? { definition: opts.definition } : {}),
          ...(opts.synonyms !== undefined
            ? { synonyms: opts.synonyms.split(',').map(s => s.trim()).filter(Boolean) }
            : {}),
        });
        const changed = [
          opts.term !== undefined && 'term',
          opts.definition !== undefined && 'definition',
          opts.synonyms !== undefined && 'synonyms',
        ].filter(Boolean).join(', ');
        console.log(`✓ Updated ${entryId} (${changed})`);
      } catch (e: any) { console.error('Error:', e.message); process.exit(1); }
    });

  dict.command('delete-entry')
    .description('Delete an entry')
    .argument('<dictId>', 'Dictionary ID')
    .argument('<entryId>', 'Entry ID')
    .action(async (dictId: string, entryId: string) => {
      try {
        const client = await CrismoCloudClient.fromCredentials();
        await client.request<any>('DELETE', `/dictionaries/${dictId}/entries/${entryId}`);
        console.log('✓ Deleted');
      } catch (e: any) { console.error('Error:', e.message); process.exit(1); }
    });

  dict.command('search')
    .description('Search entries by prefix')
    .argument('<dictId>', 'Dictionary ID')
    .requiredOption('--query <q>', 'Search prefix')
    .action(async (dictId: string, opts: { query: string }) => {
      try {
        const client = await CrismoCloudClient.fromCredentials();
        const r = await client.request<any>('GET', `/dictionaries/${dictId}/search?q=${encodeURIComponent(opts.query)}`);
        for (const e of r.entries || []) {
          console.log(`  ${e.term}: ${e.definition || ''}`);
        }
        if (!r.entries?.length) console.log('  No matches');
      } catch (e: any) { console.error('Error:', e.message); process.exit(1); }
    });

  dict.command('link')
    .description('Link a diagram element to a dictionary entry')
    .argument('<diagramId>', 'Diagram ID')
    .argument('<elementId>', 'Element ID')
    .requiredOption('--entry <entryId>', 'Entry ID')
    .requiredOption('--dict <dictId>', 'Dictionary ID')
    .action(async (diagramId: string, elementId: string, opts: { entry: string; dict: string }) => {
      try {
        const client = await CrismoCloudClient.fromCredentials();
        await client.linkElementToEntry(diagramId, elementId, {
          entryId: opts.entry, dictionaryId: opts.dict,
        });
        console.log(`✓ Linked ${elementId} → ${opts.entry}`);
      } catch (e: any) { console.error('Error:', e.message); process.exit(1); }
    });

  dict.command('unlink')
    .description('Unlink a diagram element from an entry')
    .argument('<diagramId>', 'Diagram ID')
    .argument('<elementId>', 'Element ID')
    .requiredOption('--entry <entryId>', 'Entry ID')
    .action(async (diagramId: string, elementId: string, opts: { entry: string }) => {
      try {
        const client = await CrismoCloudClient.fromCredentials();
        await client.request<any>('DELETE', `/diagrams/${diagramId}/elements/${elementId}/links/${opts.entry}`);
        console.log(`✓ Unlinked ${elementId}`);
      } catch (e: any) { console.error('Error:', e.message); process.exit(1); }
    });

  dict.command('usages')
    .description('Show where a dictionary entry is used')
    .argument('<dictId>', 'Dictionary ID')
    .argument('<entryId>', 'Entry ID')
    .option('--json', 'Output as JSON')
    .action(async (dictId: string, entryId: string, opts: { json?: boolean }) => {
      try {
        const client = await CrismoCloudClient.fromCredentials();
        const r = await client.request<any>('GET', `/dictionaries/${dictId}/entries/${entryId}/usages`);
        if (opts.json) { console.log(JSON.stringify(r, null, 2)); return; }
        if (!r.usages?.length) { console.log('Not used anywhere'); return; }
        console.log(`Used in ${r.totalCount} places:`);
        for (const u of r.usages) {
          console.log(`  ${u.diagramName} (${u.diagramId})`);
          for (const el of u.elements) {
            console.log(`    • ${el.elementName}`);
          }
        }
      } catch (e: any) { console.error('Error:', e.message); process.exit(1); }
    });
}
