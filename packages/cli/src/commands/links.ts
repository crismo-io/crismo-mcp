import type { Command } from 'commander';
import { CrismoCloudClient } from '@crismo/cloud';

/**
 * Register the `links` command.
 *
 * Usage: crismo links <id> [--json]
 *
 * Lists all process links for a diagram.
 */
export function registerLinksCommand(program: Command): void {
  program
    .command('links')
    .description('List process links for a diagram')
    .argument('<id>', 'Diagram ID')
    .option('--json', 'Output as JSON')
    .action(async (id: string, opts: { json?: boolean }) => {
      try {
        const client = await CrismoCloudClient.fromCredentials();
        const result = await client.request<any>('GET', `/diagrams/${encodeURIComponent(id)}/links`);

        if (opts.json) {
          console.log(JSON.stringify(result, null, 2));
          return;
        }

        const links = result.links || [];
        if (links.length === 0) {
          console.log('No links');
          return;
        }

        for (const link of links) {
          const arrow = link.direction === 'upstream' ? '←' :
                        link.direction === 'downstream' ? '→' :
                        link.direction === 'drilldown' ? '↓' :
                        link.direction === 'parent' ? '↑' : '?';
          console.log(`  ${arrow} ${link.elementId} ${link.direction} → ${link.linkedDiagramName} (${link.linkedDiagramId})`);
        }
      } catch (err) {
        console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
        process.exit(1);
      }
    });
}
