import type { Command } from 'commander';
import { readFile } from 'fs/promises';
import { basename } from 'path';
import { CrismoCloudClient } from '@crismo/cloud';
import type { PatchInput } from '@crismo/cloud';

/**
 * Register the `import` command.
 *
 * Usage: crismo import <file.bpmn> [--name <name>] [--json]
 *
 * Straightforward BPMN import: reads a .bpmn/.xml file (or stdin) and creates a
 * diagram from its raw XML (engine=xml). Activity sizes are normalized to the
 * standard 100×80 on the client. `--name` defaults to the file name.
 */
export function registerImportCommand(program: Command): void {
  program
    .command('import')
    .description('Import a BPMN diagram from a .bpmn/.xml file')
    .argument('<file>', 'Path to the .bpmn/.xml file (or - for stdin)')
    .option('--name <name>', 'Name for the new diagram (defaults to the file name)')
    .option('--json', 'Output result as JSON')
    .action(async (file: string, opts: { name?: string; json?: boolean }) => {
      try {
        let xml: string;
        if (file === '-') {
          const chunks: Buffer[] = [];
          for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
          xml = Buffer.concat(chunks).toString('utf-8');
        } else {
          xml = await readFile(file, 'utf-8');
        }

        const name =
          opts.name ??
          (file !== '-'
            ? basename(file).replace(/\.(bpmn|xml)$/i, '')
            : 'Imported diagram');

        const client = await CrismoCloudClient.fromCredentials();
        // engine=xml: the raw XML string is sent as-is (see cloud client).
        const result = await client.createDiagram(
          name,
          xml as unknown as PatchInput,
          'xml',
        );

        if (opts.json) {
          console.log(JSON.stringify(result, null, 2));
          return;
        }
        if (result.success) {
          console.log(`✓ Imported "${result.name}"`);
          console.log(`  ID: ${result.diagramId}`);
          if (result.dsl) {
            console.log('');
            console.log(result.dsl);
          }
        } else {
          console.error('✗ Failed to import diagram');
          if (result.errors) {
            for (const e of result.errors) {
              console.error(
                `  ${e.rule}${e.elementId ? ` (${e.elementId})` : ''}: ${e.message}`,
              );
            }
          }
          process.exit(1);
        }
      } catch (err) {
        console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
        process.exit(1);
      }
    });
}
