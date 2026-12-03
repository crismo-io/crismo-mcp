import type { Command } from 'commander';
import { CrismoCloudClient } from '@crismo/cloud';

// ══════════════════════════════════════════════════════════
// PROCESS ATTRIBUTES
// ══════════════════════════════════════════════════════════

export function registerAttrCommands(program: Command): void {
  const attr = program.command('attr').alias('attrs').description('Process attribute management');

  // List attribute definitions
  attr.command('list')
    .description('List all attribute definitions')
    .option('--json', 'Output as JSON')
    .action(async (opts: { json?: boolean }) => {
      try {
        const client = await CrismoCloudClient.fromCredentials();
        const r = await client.request<any>('GET', '/attributes');
        if (opts.json) { console.log(JSON.stringify(r, null, 2)); return; }
        const attrs = r.attributes || [];
        if (attrs.length === 0) { console.log('No attribute definitions'); return; }
        for (const a of attrs) {
          const req = a.required ? ' (required)' : '';
          const selectOpts = a.options ? ` [${a.options.join(', ')}]` : '';
          const vt = a.valueType === 'dictionary' ? ` value=dict:${a.sourceDictionaryId || '?'}(${a.selection || 'single'})` : '';
          const tgt = a.scope === 'dictionary' && a.targetDictionaryId ? ` → dict:${a.targetDictionaryId}` : '';
          console.log(`  ${a.id}  ${a.name}  type=${a.type}  scope=${a.scope}${vt}${tgt}${req}${selectOpts}`);
        }
      } catch (e: any) { console.error('Error:', e.message); process.exit(1); }
    });

  // Create attribute definition
  attr.command('create')
    .description('Create an attribute definition')
    .requiredOption('--name <name>', 'Attribute name')
    .option('--type <type>', 'Type: text, number, select, date, url, boolean', 'text')
    .option('--scope <scope>', 'Scope: element, process, or dictionary', 'element')
    .option('--description <desc>', 'Description')
    .option('--options <opts>', 'Comma-separated options (for select type)')
    .option('--required', 'Mark as required')
    .option('--value-type <valueType>', 'Value type: local or dictionary', 'local')
    .option('--target-dictionary <dictId>', 'Target dictionary ID (required when scope=dictionary)')
    .option('--source-dictionary <dictId>', 'Source dictionary ID (required when value-type=dictionary)')
    .option('--selection <mode>', 'Selection mode: single or multiple (when value-type=dictionary)', 'single')
    .option('--json', 'Output as JSON')
    .action(async (opts: { name: string; type?: string; scope?: string; description?: string; options?: string; required?: boolean; valueType?: string; targetDictionary?: string; sourceDictionary?: string; selection?: string; json?: boolean }) => {
      try {
        const client = await CrismoCloudClient.fromCredentials();
        const r = await client.createAttribute({
          name: opts.name,
          localType: opts.type,
          scope: opts.scope as any,
          description: opts.description,
          options: opts.options?.split(',').map(s => s.trim()),
          required: opts.required,
          valueType: opts.valueType as any,
          targetDictionary: opts.targetDictionary,
          sourceDictionary: opts.sourceDictionary,
          selection: opts.selection as any,
        }) as any;
        if (opts.json) { console.log(JSON.stringify(r, null, 2)); return; }
        console.log(`✓ Created "${opts.name}" (${r.id})`);
      } catch (e: any) { console.error('Error:', e.message); process.exit(1); }
    });

  // Delete attribute definition
  attr.command('delete')
    .description('Delete an attribute definition and all its values')
    .argument('<id>', 'Attribute definition ID')
    .action(async (id: string) => {
      try {
        const client = await CrismoCloudClient.fromCredentials();
        await client.request<any>('DELETE', `/attributes/${id}`);
        console.log('✓ Deleted');
      } catch (e: any) { console.error('Error:', e.message); process.exit(1); }
    });

  // Get element attributes
  attr.command('get')
    .description('Get attribute values for a diagram element')
    .argument('<diagramId>', 'Diagram ID')
    .argument('<elementId>', 'Element ID')
    .option('--json', 'Output as JSON')
    .action(async (diagramId: string, elementId: string, opts: { json?: boolean }) => {
      try {
        const client = await CrismoCloudClient.fromCredentials();
        const r = await client.request<any>('GET', `/diagrams/${diagramId}/elements/${elementId}/attributes`);
        if (opts.json) { console.log(JSON.stringify(r, null, 2)); return; }
        const values = r.values || [];
        if (values.length === 0) { console.log('No attributes set'); return; }
        for (const v of values) {
          const val = v.dictionaryEntryIds?.length
            ? `dict:[${v.dictionaryEntryIds.join(', ')}]`
            : v.localValue ?? '(empty)';
          console.log(`  ${v.attributeId}  = ${val}`);
        }
      } catch (e: any) { console.error('Error:', e.message); process.exit(1); }
    });

  // Set element attribute
  attr.command('set')
    .description('Set an attribute value on a diagram element')
    .argument('<diagramId>', 'Diagram ID')
    .argument('<elementId>', 'Element ID')
    .requiredOption('--attr <attributeId>', 'Attribute definition ID')
    .option('--value <value>', 'Attribute value')
    .option('--dict-entries <ids>', 'Comma-separated dictionary entry IDs')
    .action(async (diagramId: string, elementId: string, opts: { attr: string; value?: string; dictEntries?: string }) => {
      try {
        const client = await CrismoCloudClient.fromCredentials();
        const r = await client.setElementAttribute(diagramId, elementId, {
          attributeId: opts.attr,
          value: opts.value,
          dictionaryEntryIds: opts.dictEntries?.split(',').map(s => s.trim()),
        }) as any;
        console.log(`✓ Set attribute ${opts.attr} on ${elementId} (${r.valueId})`);
      } catch (e: any) { console.error('Error:', e.message); process.exit(1); }
    });

  // Delete element attribute value
  attr.command('unset')
    .description('Remove an attribute value from a diagram element')
    .argument('<diagramId>', 'Diagram ID')
    .argument('<elementId>', 'Element ID')
    .requiredOption('--attr <attrId>', 'Attribute definition ID')
    .action(async (diagramId: string, elementId: string, opts: { attr: string }) => {
      try {
        const client = await CrismoCloudClient.fromCredentials();
        await client.request<any>('DELETE', `/diagrams/${diagramId}/elements/${elementId}/attributes/${opts.attr}`);
        console.log(`✓ Removed attribute ${opts.attr} from ${elementId}`);
      } catch (e: any) { console.error('Error:', e.message); process.exit(1); }
    });

  // ── Dictionary-scoped attributes ───────────────────────

  // Get attributes on a dictionary entry
  attr.command('get-entry')
    .description('Get attribute values for a dictionary entry')
    .argument('<dictId>', 'Dictionary ID')
    .argument('<entryId>', 'Entry ID')
    .option('--json', 'Output as JSON')
    .action(async (dictId: string, entryId: string, opts: { json?: boolean }) => {
      try {
        const client = await CrismoCloudClient.fromCredentials();
        const r = await client.request<any>('GET', `/dictionaries/${dictId}/entries/${entryId}/attributes`);
        if (opts.json) { console.log(JSON.stringify(r, null, 2)); return; }
        const values = r.values || [];
        if (values.length === 0) { console.log('No attributes set'); return; }
        for (const v of values) {
          const val = v.dictionaryEntryIds?.length
            ? `dict:[${v.dictionaryEntryIds.join(', ')}]`
            : v.localValue ?? '(empty)';
          console.log(`  ${v.attributeId}  = ${val}`);
        }
      } catch (e: any) { console.error('Error:', e.message); process.exit(1); }
    });

  // Set attribute on a dictionary entry
  attr.command('set-entry')
    .description('Set an attribute value on a dictionary entry')
    .argument('<dictId>', 'Dictionary ID')
    .argument('<entryId>', 'Entry ID')
    .requiredOption('--attr <attributeId>', 'Attribute definition ID')
    .option('--value <value>', 'Attribute value')
    .option('--dict-entries <ids>', 'Comma-separated dictionary entry IDs (for dictionary value type)')
    .action(async (dictId: string, entryId: string, opts: { attr: string; value?: string; dictEntries?: string }) => {
      try {
        const client = await CrismoCloudClient.fromCredentials();
        const r = await client.setEntryAttribute(dictId, entryId, {
          attributeId: opts.attr,
          value: opts.value,
          dictionaryEntryIds: opts.dictEntries?.split(',').map(s => s.trim()),
        }) as any;
        console.log(`✓ Set attribute ${opts.attr} on entry ${entryId} (${r.valueId})`);
      } catch (e: any) { console.error('Error:', e.message); process.exit(1); }
    });

  // Remove attribute from a dictionary entry
  attr.command('unset-entry')
    .description('Remove an attribute value from a dictionary entry')
    .argument('<dictId>', 'Dictionary ID')
    .argument('<entryId>', 'Entry ID')
    .requiredOption('--attr <attrId>', 'Attribute definition ID')
    .action(async (dictId: string, entryId: string, opts: { attr: string }) => {
      try {
        const client = await CrismoCloudClient.fromCredentials();
        await client.request<any>('DELETE', `/dictionaries/${dictId}/entries/${entryId}/attributes/${opts.attr}`);
        console.log(`✓ Removed attribute ${opts.attr} from entry ${entryId}`);
      } catch (e: any) { console.error('Error:', e.message); process.exit(1); }
    });
}

// ══════════════════════════════════════════════════════════
// SHARING
// ══════════════════════════════════════════════════════════

export function registerShareCommands(program: Command): void {
  const share = program.command('share').description('Diagram sharing');

  // Create share link
  share.command('create')
    .description('Create a share link for a diagram')
    .argument('<diagramId>', 'Diagram ID')
    .option('--title <title>', 'Share title')
    .option('--snapshot', 'Snapshot mode (frozen at current state)', false)
    .option('--no-comments', 'Disable comments')
    .option('--no-flags', 'Disable element flags')
    .option('--access <mode>', 'Access mode: public (anyone) or authenticated (signed-in only)', 'public')
    .option('--anonymous-comments', 'Allow anonymous comments (Teams feature)', false)
    .option('--json', 'Output as JSON')
    .action(async (diagramId: string, opts: { title?: string; snapshot?: boolean; comments?: boolean; flags?: boolean; access?: string; anonymousComments?: boolean; json?: boolean }) => {
      try {
        const client = await CrismoCloudClient.fromCredentials();
        const r = await client.createShare(diagramId, {
          title: opts.title,
          snapshotMode: opts.snapshot ? 'snapshot' : undefined,
          commentsEnabled: opts.comments === false ? false : undefined,
          flagsEnabled: opts.flags === false ? false : undefined,
          accessMode: opts.access as any,
          allowAnonymousComments: opts.anonymousComments ? true : undefined,
        }) as any;
        if (opts.json) { console.log(JSON.stringify(r, null, 2)); return; }
        console.log(`✓ Share created`);
        console.log(`  URL:  ${r.url}`);
        console.log(`  Slug: ${r.slug}`);
        console.log(`  ID:   ${r.shareId}`);
      } catch (e: any) { console.error('Error:', e.message); process.exit(1); }
    });

  // List shares for a diagram
  share.command('list')
    .description('List share links for a diagram')
    .argument('<diagramId>', 'Diagram ID')
    .option('--json', 'Output as JSON')
    .action(async (diagramId: string, opts: { json?: boolean }) => {
      try {
        const client = await CrismoCloudClient.fromCredentials();
        const r = await client.request<any>('GET', `/diagrams/${diagramId}/shares`);
        if (opts.json) { console.log(JSON.stringify(r, null, 2)); return; }
        const shares = r.shares || [];
        if (shares.length === 0) { console.log('No shares'); return; }
        for (const s of shares) {
          const status = s.status === 'active' ? '●' : '○';
          const views = s.viewCount ? ` (${s.viewCount} views)` : '';
          console.log(`  ${status} ${s.id}  ${s.slug}  ${s.title || '(untitled)'}  [${s.snapshotMode || 'live'}]${views}`);
        }
      } catch (e: any) { console.error('Error:', e.message); process.exit(1); }
    });

  // Get share details
  share.command('get')
    .description('Get share link details')
    .argument('<shareId>', 'Share ID')
    .option('--json', 'Output as JSON')
    .action(async (shareId: string, opts: { json?: boolean }) => {
      try {
        const client = await CrismoCloudClient.fromCredentials();
        const r = await client.request<any>('GET', `/shares/${shareId}`);
        if (opts.json) { console.log(JSON.stringify(r, null, 2)); return; }
        console.log(`  Title:    ${r.title || '(untitled)'}`);
        console.log(`  Slug:     ${r.slug}`);
        console.log(`  Status:   ${r.status}`);
        console.log(`  Mode:     ${r.snapshotMode || 'live'}`);
        console.log(`  Comments: ${r.commentsEnabled ? 'enabled' : 'disabled'}`);
        console.log(`  Views:    ${r.viewCount || 0}`);
        console.log(`  Diagram:  ${r.sourceDiagramId}`);
      } catch (e: any) { console.error('Error:', e.message); process.exit(1); }
    });

  // Deactivate share
  share.command('deactivate')
    .description('Deactivate a share link (keeps it but stops access)')
    .argument('<shareId>', 'Share ID')
    .action(async (shareId: string) => {
      try {
        const client = await CrismoCloudClient.fromCredentials();
        await client.request<any>('POST', `/shares/${shareId}/deactivate`);
        console.log('✓ Deactivated');
      } catch (e: any) { console.error('Error:', e.message); process.exit(1); }
    });

  // Delete share
  share.command('delete')
    .description('Delete a share link permanently')
    .argument('<shareId>', 'Share ID')
    .action(async (shareId: string) => {
      try {
        const client = await CrismoCloudClient.fromCredentials();
        await client.request<any>('DELETE', `/shares/${shareId}`);
        console.log('✓ Deleted');
      } catch (e: any) { console.error('Error:', e.message); process.exit(1); }
    });
}
