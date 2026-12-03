import type { Command } from 'commander';
import { CrismoCloudClient } from '@crismo/cloud';

export function registerMilestoneCommands(program: Command): void {
  const ms = program.command('milestone').alias('ms').description('Milestone/checkpoint management');

  ms.command('list')
    .description('List milestones for a diagram')
    .argument('<diagramId>', 'Diagram ID')
    .option('--json', 'Output as JSON')
    .action(async (diagramId: string, opts: { json?: boolean }) => {
      try {
        const client = await CrismoCloudClient.fromCredentials();
        const r = await client.request<any>('GET', `/diagrams/${diagramId}/milestones`);
        if (opts.json) { console.log(JSON.stringify(r, null, 2)); return; }
        for (const m of r.milestones || []) {
          const counts = m.changeSummary?.counts;
          const changes = counts?.total ? ` (${[
            counts.added && `+${counts.added}`,
            counts.removed && `-${counts.removed}`,
            counts.changed && `~${counts.changed}`,
          ].filter(Boolean).join(' ')})` : '';
          console.log(`  v${m.versionNumber}  ${m.id}  "${m.label}"${changes}  [${m.triggerType}]`);
        }
        if (!r.milestones?.length) console.log('  No milestones');
      } catch (e: any) { console.error('Error:', e.message); process.exit(1); }
    });

  ms.command('create')
    .description('Create a checkpoint of the current diagram state')
    .argument('<diagramId>', 'Diagram ID')
    .option('--label <label>', 'Milestone label')
    .option('--description <desc>', 'Description')
    .action(async (diagramId: string, opts: { label?: string; description?: string }) => {
      try {
        const client = await CrismoCloudClient.fromCredentials();
        const r = await client.createMilestone(diagramId, {
          label: opts.label, description: opts.description, triggerType: 'manual',
        }) as any;
        const counts = r.changeSummary?.counts;
        const changes = counts?.total ? ` — ${counts.total} changes` : ' — initial';
        console.log(`✓ Created v${r.versionNumber} "${r.label}"${changes}`);
        console.log(`  ID: ${r.id}`);
      } catch (e: any) { console.error('Error:', e.message); process.exit(1); }
    });

  ms.command('get')
    .description('Get milestone details (includes BPMN XML)')
    .argument('<diagramId>', 'Diagram ID')
    .argument('<milestoneId>', 'Milestone ID')
    .option('--xml', 'Output raw BPMN XML')
    .option('--json', 'Output as JSON')
    .action(async (diagramId: string, milestoneId: string, opts: { xml?: boolean; json?: boolean }) => {
      try {
        const client = await CrismoCloudClient.fromCredentials();
        const r = await client.request<any>('GET', `/diagrams/${diagramId}/milestones/${milestoneId}`);
        if (opts.xml) { console.log(r.bpmnXml); return; }
        if (opts.json) { console.log(JSON.stringify(r, null, 2)); return; }
        console.log(`  Version: ${r.versionNumber}`);
        console.log(`  Label: ${r.label}`);
        console.log(`  Trigger: ${r.triggerType}`);
        if (r.description) console.log(`  Description: ${r.description}`);
        const c = r.changeSummary?.counts;
        if (c?.total) console.log(`  Changes: +${c.added} -${c.removed} ~${c.changed} ↔${c.layoutChanged}`);
      } catch (e: any) { console.error('Error:', e.message); process.exit(1); }
    });

  ms.command('restore')
    .description('Restore diagram to a milestone (creates backup first)')
    .argument('<diagramId>', 'Diagram ID')
    .argument('<milestoneId>', 'Milestone ID')
    .action(async (diagramId: string, milestoneId: string) => {
      try {
        const client = await CrismoCloudClient.fromCredentials();
        const r = await client.request<any>('POST', `/diagrams/${diagramId}/milestones/${milestoneId}/restore`);
        console.log(`✓ Restored to v${r.restoredToVersion}`);
        console.log(`  Backup saved: ${r.backupMilestoneId}`);
      } catch (e: any) { console.error('Error:', e.message); process.exit(1); }
    });

  ms.command('compare')
    .description('Compare two milestones')
    .argument('<diagramId>', 'Diagram ID')
    .argument('<fromId>', 'From milestone ID')
    .argument('<toId>', 'To milestone ID')
    .option('--json', 'Output as JSON')
    .action(async (diagramId: string, fromId: string, toId: string, opts: { json?: boolean }) => {
      try {
        const client = await CrismoCloudClient.fromCredentials();
        const r = await client.request<any>('GET', `/diagrams/${diagramId}/milestones/compare?from=${fromId}&to=${toId}`);
        if (opts.json) { console.log(JSON.stringify(r, null, 2)); return; }
        console.log(`  Comparing v${r.from.versionNumber} "${r.from.label}" → v${r.to.versionNumber} "${r.to.label}"`);
        const d = r.diff;
        if (d.added?.length) d.added.forEach((e: any) => console.log(`    + ${e.type}: ${e.name || e.id}`));
        if (d.removed?.length) d.removed.forEach((e: any) => console.log(`    - ${e.type}: ${e.name || e.id}`));
        if (d.changed?.length) d.changed.forEach((e: any) => console.log(`    ~ ${e.name || e.id}: ${e.changeDetails}`));
        if (!d.counts?.total) console.log('    No structural changes');
      } catch (e: any) { console.error('Error:', e.message); process.exit(1); }
    });

  ms.command('delete')
    .description('Delete a milestone')
    .argument('<diagramId>', 'Diagram ID')
    .argument('<milestoneId>', 'Milestone ID')
    .action(async (diagramId: string, milestoneId: string) => {
      try {
        const client = await CrismoCloudClient.fromCredentials();
        await client.request<any>('DELETE', `/diagrams/${diagramId}/milestones/${milestoneId}`);
        console.log('✓ Deleted');
      } catch (e: any) { console.error('Error:', e.message); process.exit(1); }
    });
}
