import type { Command } from 'commander';
import { readFile } from 'fs/promises';
import { CrismoCloudClient } from '@crismo/cloud';
import type { PatchInput } from '@crismo/cloud';

/**
 * Register the `create` command.
 *
 * Usage: crismo create --name <name> --patch <file-or-stdin> [--json]
 *
 * Creates a new diagram in Crismo Cloud from a patch.
 */
export function registerCreateCommand(program: Command): void {
  program
    .command('create')
    .description('Create a new diagram in Crismo Cloud')
    .requiredOption('--name <name>', 'Name for the new diagram')
    .requiredOption(
      '--patch <path>',
      'Path to the JSON patch file (or - for stdin)',
    )
    .option('--json', 'Output result as JSON')
    .option('--engine <engine>', 'Patch engine: moddle (default) or headless')
    .action(
      async (opts: {
        name: string;
        patch: string;
        json?: boolean;
        engine?: string;
      }) => {
        try {
          // Read input file
          let fileContent: string;
          if (opts.patch === '-') {
            const chunks: Buffer[] = [];
            for await (const chunk of process.stdin) {
              chunks.push(chunk);
            }
            fileContent = Buffer.concat(chunks).toString('utf-8');
          } else {
            fileContent = await readFile(opts.patch, 'utf-8');
          }

          const patch: any = opts.engine === 'xml' ? fileContent : JSON.parse(fileContent);

          const client = await CrismoCloudClient.fromCredentials();
          const result = await client.createDiagram(
            opts.name,
            patch,
            opts.engine,
          );

          if (opts.json) {
            console.log(JSON.stringify(result, null, 2));
            return;
          }

          if (result.success) {
            console.log(`✓ Created diagram "${result.name}"`);
            console.log(`  ID: ${result.diagramId}`);

            if (result.applied) {
              const parts: string[] = [];
              if (result.applied.added.length > 0)
                parts.push(
                  `+${result.applied.added.length} added (${result.applied.added.join(', ')})`,
                );
              if (result.applied.removed.length > 0)
                parts.push(`-${result.applied.removed.length} removed`);
              if (result.applied.reconnected > 0)
                parts.push(`↔${result.applied.reconnected} reconnected`);
              if (result.applied.renamed > 0)
                parts.push(`✎${result.applied.renamed} renamed`);
              if (parts.length > 0) {
                console.log(`  Applied: ${parts.join(', ')}`);
              }
            }

            if (result.dsl) {
              console.log('');
              console.log(result.dsl);
            }
          } else {
            console.error('✗ Failed to create diagram');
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
          console.error(
            `Error: ${err instanceof Error ? err.message : String(err)}`,
          );
          process.exit(1);
        }
      },
    );
}
