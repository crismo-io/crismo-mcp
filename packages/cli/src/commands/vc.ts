import type { Command } from 'commander';
import { CrismoCloudClient } from '@crismo/cloud';

export function registerVcCommands(program: Command): void {
  const vc = program.command('vc').description('Value chain management');

  // List
  vc.command('list')
    .description('List all value chains')
    .option('--json', 'Output as JSON')
    .action(async (opts: { json?: boolean }) => {
      try {
        const client = await CrismoCloudClient.fromCredentials();
        const result = await client.request<any>('GET', '/value-chains');
        if (opts.json) { console.log(JSON.stringify(result, null, 2)); return; }
        const chains = result.valueChains || [];
        if (chains.length === 0) { console.log('No value chains'); return; }
        for (const vc of chains) {
          console.log(`  ${vc.id}  ${vc.name}  (${vc.type || 'core'}, ${vc.status || 'draft'})`);
        }
      } catch (e: any) { console.error('Error:', e.message); process.exit(1); }
    });

  // Get
  vc.command('get')
    .description('Get a value chain with segments')
    .argument('<id>', 'Value chain ID')
    .option('--json', 'Output as JSON')
    .action(async (id: string, opts: { json?: boolean }) => {
      try {
        const client = await CrismoCloudClient.fromCredentials();
        const result = await client.request<any>('GET', `/value-chains/${id}`);
        if (opts.json) { console.log(JSON.stringify(result, null, 2)); return; }
        console.log(`${result.name} (${result.type}, ${result.status})`);
        const segments = result.segments || [];
        for (const seg of segments) {
          const indent = seg.level === 'L2' ? '  ' : seg.level === 'L3' ? '    ' : seg.level === 'L4' ? '      ' : '';
          const diagrams = seg.linkedDiagramIds?.length ? ` [${seg.linkedDiagramIds.length} diagrams]` : '';
          console.log(`${indent}  ${seg.order}. ${seg.name}${diagrams}`);
        }
      } catch (e: any) { console.error('Error:', e.message); process.exit(1); }
    });

  // Create
  vc.command('create')
    .description('Create a value chain')
    .requiredOption('--name <name>', 'Name')
    .option('--description <desc>', 'Description')
    .option('--type <type>', 'Type: core or support', 'core')
    .option('--template <id>', 'Template: saas, manufacturing, hr-people, etc.')
    .option('--json', 'Output as JSON')
    .action(async (opts: { name: string; description?: string; type?: string; template?: string; json?: boolean }) => {
      try {
        const client = await CrismoCloudClient.fromCredentials();
        const result = await client.createValueChain({
          name: opts.name, description: opts.description, type: opts.type, template: opts.template,
        });
        if (opts.json) { console.log(JSON.stringify(result, null, 2)); return; }
        console.log(`✓ Created "${opts.name}" (${result.id})`);
        if (result.segments?.length) console.log(`  ${result.segments.length} segments from template`);
      } catch (e: any) { console.error('Error:', e.message); process.exit(1); }
    });

  // Update
  vc.command('update')
    .description('Update a value chain')
    .argument('<id>', 'Value chain ID')
    .option('--name <name>', 'New name')
    .option('--description <desc>', 'New description')
    .option('--status <status>', 'Status: draft, active, archived')
    .action(async (id: string, opts: { name?: string; description?: string; status?: string }) => {
      try {
        const client = await CrismoCloudClient.fromCredentials();
        const updates: any = {};
        if (opts.name) updates.name = opts.name;
        if (opts.description) updates.description = opts.description;
        if (opts.status) updates.status = opts.status;
        await client.updateValueChain(id, updates);
        console.log('✓ Updated');
      } catch (e: any) { console.error('Error:', e.message); process.exit(1); }
    });

  // Delete
  vc.command('delete')
    .description('Delete a value chain and all segments')
    .argument('<id>', 'Value chain ID')
    .action(async (id: string) => {
      try {
        const client = await CrismoCloudClient.fromCredentials();
        await client.request<any>('DELETE', `/value-chains/${id}`);
        console.log('✓ Deleted');
      } catch (e: any) { console.error('Error:', e.message); process.exit(1); }
    });

  // Duplicate
  vc.command('duplicate')
    .description('Duplicate a value chain')
    .argument('<id>', 'Value chain ID to duplicate')
    .option('--name <name>', 'Name for the copy')
    .action(async (id: string, opts: { name?: string }) => {
      try {
        const client = await CrismoCloudClient.fromCredentials();
        const result = await client.duplicateValueChain(id, opts.name);
        console.log(`✓ Duplicated → ${result.id}`);
      } catch (e: any) { console.error('Error:', e.message); process.exit(1); }
    });

  // Templates
  vc.command('templates')
    .description('List available templates')
    .action(async () => {
      try {
        const client = await CrismoCloudClient.fromCredentials();
        const result = await client.request<any>('GET', '/value-chains/templates');
        for (const t of result.templates || []) {
          console.log(`  ${t.id.padEnd(25)} ${t.name.padEnd(25)} ${t.type} (${t.segmentCount} segments)`);
        }
      } catch (e: any) { console.error('Error:', e.message); process.exit(1); }
    });

  // Segments
  vc.command('segments')
    .description('List segments for a value chain')
    .argument('<vcId>', 'Value chain ID')
    .option('--json', 'Output as JSON')
    .action(async (vcId: string, opts: { json?: boolean }) => {
      try {
        const client = await CrismoCloudClient.fromCredentials();
        const result = await client.request<any>('GET', `/value-chains/${vcId}/segments`);
        if (opts.json) { console.log(JSON.stringify(result, null, 2)); return; }
        for (const seg of result.segments || []) {
          const indent = seg.level === 'L2' ? '  ' : seg.level === 'L3' ? '    ' : '';
          const diagrams = seg.linkedDiagramIds?.length ? ` → ${seg.linkedDiagramIds.join(', ')}` : '';
          console.log(`${indent}  ${seg.name} (${seg.id})${diagrams}`);
        }
      } catch (e: any) { console.error('Error:', e.message); process.exit(1); }
    });

  // Add segment
  vc.command('add-segment')
    .description('Add a segment to a value chain')
    .argument('<vcId>', 'Value chain ID')
    .requiredOption('--name <name>', 'Segment name')
    .option('--parent <segId>', 'Parent segment ID (for nesting)')
    .option('--color <color>', 'Color: blue, green, orange, etc.', 'blue')
    .option('--level <level>', 'Level: L1, L2, L3, L4', 'L1')
    .option('--json', 'Output as JSON')
    .action(async (vcId: string, opts: { name: string; parent?: string; color?: string; level?: string; json?: boolean }) => {
      try {
        const client = await CrismoCloudClient.fromCredentials();
        const result = await client.addValueChainSegment(vcId, {
          name: opts.name, parentId: opts.parent, color: opts.color, level: opts.level,
        });
        if (opts.json) { console.log(JSON.stringify(result, null, 2)); return; }
        console.log(`✓ Added "${opts.name}" (${result.id})`);
      } catch (e: any) { console.error('Error:', e.message); process.exit(1); }
    });

  // Delete segment
  vc.command('delete-segment')
    .description('Delete a segment')
    .argument('<vcId>', 'Value chain ID')
    .argument('<segId>', 'Segment ID')
    .action(async (vcId: string, segId: string) => {
      try {
        const client = await CrismoCloudClient.fromCredentials();
        await client.request<any>('DELETE', `/value-chains/${vcId}/segments/${segId}`);
        console.log('✓ Deleted');
      } catch (e: any) { console.error('Error:', e.message); process.exit(1); }
    });

  // Link diagram
  vc.command('link-diagram')
    .description('Link a diagram to a segment')
    .argument('<vcId>', 'Value chain ID')
    .argument('<segId>', 'Segment ID')
    .requiredOption('--diagram <diagramId>', 'Diagram ID to link')
    .action(async (vcId: string, segId: string, opts: { diagram: string }) => {
      try {
        const client = await CrismoCloudClient.fromCredentials();
        await client.linkSegmentToDiagram(vcId, segId, opts.diagram);
        console.log(`✓ Linked diagram ${opts.diagram} to segment ${segId}`);
      } catch (e: any) { console.error('Error:', e.message); process.exit(1); }
    });

  // Unlink diagram
  vc.command('unlink-diagram')
    .description('Unlink a diagram from a segment')
    .argument('<vcId>', 'Value chain ID')
    .argument('<segId>', 'Segment ID')
    .requiredOption('--diagram <diagramId>', 'Diagram ID to unlink')
    .action(async (vcId: string, segId: string, opts: { diagram: string }) => {
      try {
        const client = await CrismoCloudClient.fromCredentials();
        await client.request<any>('DELETE', `/value-chains/${vcId}/segments/${segId}/link/${opts.diagram}`);
        console.log(`✓ Unlinked diagram ${opts.diagram}`);
      } catch (e: any) { console.error('Error:', e.message); process.exit(1); }
    });

  // Context
  vc.command('context')
    .description('Show value chain context for a diagram')
    .argument('<diagramId>', 'Diagram ID')
    .option('--json', 'Output as JSON')
    .action(async (diagramId: string, opts: { json?: boolean }) => {
      try {
        const client = await CrismoCloudClient.fromCredentials();
        const result = await client.request<any>('GET', `/diagrams/${diagramId}/context`);
        if (opts.json) { console.log(JSON.stringify(result, null, 2)); return; }
        const ctx = result.context;
        if (!ctx) { console.log('Diagram not linked to any value chain'); return; }
        console.log(`Value Chain: ${ctx.valueChain.name}`);
        console.log(`Segment: ${ctx.segment.name} (${ctx.segment.level})`);
        console.log(`Path: ${ctx.breadcrumb.map((b: any) => b.name).join(' → ')}`);
        if (ctx.upstream) console.log(`  ← ${ctx.upstream.name}`);
        if (ctx.downstream) console.log(`  → ${ctx.downstream.name}`);
      } catch (e: any) { console.error('Error:', e.message); process.exit(1); }
    });
}
