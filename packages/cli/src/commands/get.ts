import type { Command } from 'commander';
import { CrismoCloudClient } from '@crismo/cloud';

/**
 * Register the `get` command.
 *
 * Usage: crismo get <id> [--json] [--dsl]
 *
 * Fetches a diagram from Crismo Cloud and prints its XML.
 * The LLM reads XML for spatial context (positions, lanes, flows).
 * With --dsl, prints compact DSL instead.
 * With --json, prints the full response.
 */
export function registerGetCommand(program: Command): void {
  program
    .command('get')
    .description('Get a diagram from Crismo Cloud (returns XML)')
    .argument('<id>', 'Diagram ID')
    .option('--dsl', 'Output compact DSL instead of XML')
    .option('--attrs', 'Output DSL annotated with element attribute values (implies --dsl)')
    .option('--json', 'Output full JSON response')
    .action(async (id: string, opts: { dsl?: boolean; attrs?: boolean; json?: boolean }) => {
      try {
        const client = await CrismoCloudClient.fromCredentials();

        if (opts.attrs) {
          const result = await client.getDiagramWithAttributes(id);
          if (opts.json) {
            console.log(JSON.stringify(result, null, 2));
          } else {
            console.log(result.annotatedDsl);
          }
          return;
        }

        const diagram = await client.getDiagram(id);
        if (opts.json) {
          console.log(JSON.stringify(diagram, null, 2));
        } else if (opts.dsl) {
          console.log(diagram.dsl);
        } else {
          console.log(diagram.xml || diagram.dsl);
        }
      } catch (err) {
        console.error(
          `Error: ${err instanceof Error ? err.message : String(err)}`,
        );
        process.exit(1);
      }
    });
}
