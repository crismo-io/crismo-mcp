import type { Command } from 'commander';
import { readFile } from 'fs/promises';
import { CrismoCloudClient } from '@crismo/cloud';
import type { PatchInput } from '@crismo/cloud';

/**
 * Register the `patch` command.
 *
 * Usage: crismo patch <id> --patch <file-or-stdin> [--message <text>] [--json]
 *
 * Applies a JSON patch to a diagram via the Crismo Cloud API.
 */
export function registerPatchCommand(program: Command): void {
  program
    .command('patch')
    .description('Apply a JSON patch to a diagram in Crismo Cloud')
    .argument('<id>', 'Diagram ID to patch')
    .requiredOption('--patch <path>', 'Path to the JSON patch file (or - for stdin)')
    .option('--message <text>', 'Commit message for the change')
    .option('--json', 'Output result as JSON')
    .option('--engine <engine>', 'Patch engine: moddle (default) or headless')
    .action(
      async (
        id: string,
        opts: {
          patch: string;
          message?: string;
          json?: boolean;
          engine?: string;
        },
      ) => {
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

          // For XML engine, pass raw XML string; otherwise parse as JSON patch
          const patch: any = opts.engine === 'xml' ? fileContent : JSON.parse(fileContent);

          const client = await CrismoCloudClient.fromCredentials();
          const result = await client.patchDiagram(
            id,
            patch,
            opts.message,
            opts.engine,
          );

          if (opts.json) {
            console.log(JSON.stringify(result, null, 2));
            return;
          }

          if (result.success) {
            const parts: string[] = [];
            if (result.applied) {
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
            }
            console.log(
              `✓ Patch applied: ${parts.join(', ') || 'no changes'}`,
            );

            if (result.validation) {
              const v = result.validation;
              if (v.errors > 0 || v.warnings > 0 || v.overlaps > 0) {
                console.log(
                  `  Validation: ${v.errors} error(s), ${v.warnings} warning(s), ${v.overlaps} overlap(s)`,
                );
              }
            }

            if (result.dsl) {
              console.log('');
              console.log(result.dsl);
            }
          } else {
            console.error('✗ Patch failed');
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
