import type { Command } from 'commander';
import { CrismoCloudClient } from '@crismo/cloud';

/**
 * Register the `link` command.
 *
 * Usage: crismo link <diagramId> --element <elementId> --to <targetDiagramId>
 *
 * Creates a process link. Direction is auto-detected from element type:
 *   StartEvent → upstream
 *   EndEvent → downstream
 *   SubProcess → drilldown
 */
export function registerLinkCommand(program: Command): void {
  program
    .command('link')
    .description('Link a diagram element to another diagram')
    .argument('<id>', 'Source diagram ID')
    .requiredOption('--element <elementId>', 'Element ID to link (StartEvent, EndEvent, or SubProcess)')
    .requiredOption('--to <targetId>', 'Target diagram ID')
    .option('--json', 'Output as JSON')
    .action(async (id: string, opts: { element: string; to: string; json?: boolean }) => {
      try {
        const client = await CrismoCloudClient.fromCredentials();
        const result = await client.request<any>(
          'POST',
          `/diagrams/${encodeURIComponent(id)}/links`,
          { elementId: opts.element, targetDiagramId: opts.to },
        );

        if (opts.json) {
          console.log(JSON.stringify(result, null, 2));
          return;
        }

        if (result.success) {
          const arrow = result.direction === 'upstream' ? '←' :
                        result.direction === 'downstream' ? '→' :
                        result.direction === 'drilldown' ? '↓' : '?';
          console.log(`✓ Linked ${opts.element} ${arrow} ${result.direction} → ${opts.to}`);
        } else {
          console.error(`✗ ${result.error}`);
          process.exit(1);
        }
      } catch (err) {
        console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
        process.exit(1);
      }
    });
}

/**
 * Register the `unlink` command.
 *
 * Usage: crismo unlink <diagramId> --element <elementId>
 */
export function registerUnlinkCommand(program: Command): void {
  program
    .command('unlink')
    .description('Remove a process link from a diagram element')
    .argument('<id>', 'Diagram ID')
    .requiredOption('--element <elementId>', 'Element ID to unlink')
    .option('--json', 'Output as JSON')
    .action(async (id: string, opts: { element: string; json?: boolean }) => {
      try {
        const client = await CrismoCloudClient.fromCredentials();
        const result = await client.request<any>(
          'DELETE',
          `/diagrams/${encodeURIComponent(id)}/links/${encodeURIComponent(opts.element)}`,
        );

        if (opts.json) {
          console.log(JSON.stringify(result, null, 2));
          return;
        }

        if (result.success) {
          console.log(`✓ Unlinked ${opts.element}`);
        } else {
          console.error(`✗ ${result.error}`);
          process.exit(1);
        }
      } catch (err) {
        console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
        process.exit(1);
      }
    });
}
