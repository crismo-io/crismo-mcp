import type { Command } from 'commander';
import { CrismoCloudClient } from '@crismo/cloud';

/**
 * Register the `list` command.
 *
 * Usage: crismo list [--json]
 */
export function registerListCommand(program: Command): void {
  program
    .command('list')
    .description('List diagrams from Crismo Cloud')
    .option('--json', 'Output as JSON')
    .action(async (opts: { json?: boolean }) => {
      try {
        const client = await CrismoCloudClient.fromCredentials();
        const diagrams = await client.listDiagrams();

        if (opts.json) {
          console.log(JSON.stringify(diagrams, null, 2));
          return;
        }

        if (diagrams.length === 0) {
          console.log('No diagrams found.');
          return;
        }

        // Header
        const idWidth = 24;
        const nameWidth = 32;
        const dateWidth = 20;
        const byWidth = 16;
        console.log(
          'ID'.padEnd(idWidth) +
            'Name'.padEnd(nameWidth) +
            'Updated'.padEnd(dateWidth) +
            'By'.padEnd(byWidth),
        );
        console.log('─'.repeat(idWidth + nameWidth + dateWidth + byWidth));

        // Rows
        for (const d of diagrams) {
          const id = d.id.length > idWidth - 2 ? d.id.substring(0, idWidth - 3) + '…' : d.id;
          const name =
            d.name.length > nameWidth - 2
              ? d.name.substring(0, nameWidth - 3) + '…'
              : d.name;
          const date = (d.updatedAt || '').substring(0, 19).replace('T', ' ') || 'N/A';
          const byVal = d.updatedBy;
          const byRaw = typeof byVal === 'object' && byVal !== null ? ((byVal as any).displayName || (byVal as any).email || 'unknown') : (String(byVal || 'unknown'));
          const by =
            byRaw.length > byWidth - 2
              ? byRaw.substring(0, byWidth - 3) + '…'
              : byRaw;
          console.log(
            id.padEnd(idWidth) +
              name.padEnd(nameWidth) +
              date.padEnd(dateWidth) +
              by.padEnd(byWidth),
          );
        }

        console.log(`\n${diagrams.length} diagram(s)`);
      } catch (err) {
        console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
        process.exit(1);
      }
    });
}
