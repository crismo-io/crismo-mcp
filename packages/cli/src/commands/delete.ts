import { Command } from 'commander';
import { CrismoCloudClient } from '@crismo/cloud';

export function registerDeleteCommand(program: Command): void {
  program
    .command('delete')
    .description('Delete a diagram from Crismo Cloud')
    .argument('<id>', 'Diagram ID to delete')
    .option('--json', 'Output result as JSON')
    .action(async (id: string, opts: { json?: boolean }) => {
      try {
        const client = await CrismoCloudClient.fromCredentials();
        const result = await client.deleteDiagram(id);

        if (opts.json) {
          console.log(JSON.stringify(result, null, 2));
        } else {
          console.log(`✓ Deleted diagram ${result.diagramId}`);
        }
      } catch (err) {
        console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
        process.exit(1);
      }
    });
}
