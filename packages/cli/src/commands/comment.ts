import type { Command } from 'commander';
import { CrismoCloudClient } from '@crismo/cloud';

// ══════════════════════════════════════════════════════════
// DIAGRAM COMMENTS
// ══════════════════════════════════════════════════════════

export function registerCommentCommands(program: Command): void {
  const cmt = program.command('comment').alias('comments').description('Diagram comments');

  // Add a comment
  cmt.command('add')
    .description('Add a comment to a diagram')
    .argument('<diagramId>', 'Diagram ID')
    .requiredOption('--content <text>', 'Comment text (≤ 2000 chars)')
    .option('--element <id>', 'BPMN element ID (omit for general comment)')
    .option('--element-name <name>', 'Element display name (optional)')
    .option('--source <s>', "Source: 'editor' | 'import' | 'ai'", 'editor')
    .option('--type <t>', "Type: 'comment' | 'flag'", 'comment')
    .option('--parent <commentId>', 'Parent comment ID for threaded replies')
    .option('--json', 'Output as JSON')
    .action(async (diagramId: string, opts: { content: string; element?: string; elementName?: string; source?: 'editor' | 'import' | 'ai'; type?: 'comment' | 'flag'; parent?: string; json?: boolean }) => {
      try {
        const client = await CrismoCloudClient.fromCredentials();
        const r = await client.addComment(diagramId, {
          content: opts.content,
          elementId: opts.element,
          elementName: opts.elementName,
          source: opts.source,
          type: opts.type,
          parentCommentId: opts.parent,
        });
        if (opts.json) { console.log(JSON.stringify(r, null, 2)); return; }
        console.log(`✓ Comment posted: ${r.id}`);
        if (r.elementId) console.log(`  Element: ${r.elementId}`);
      } catch (e: any) { console.error('Error:', e.message); process.exit(1); }
    });

  // List comments
  cmt.command('list')
    .description('List comments on a diagram')
    .argument('<diagramId>', 'Diagram ID')
    .option('--status <s>', 'Filter: open | resolved | all', 'all')
    .option('--source <s>', 'Filter: editor | import | ai | all', 'all')
    .option('--element <id>', 'Filter to a specific element')
    .option('--limit <n>', 'Max results (default 100)', '100')
    .option('--json', 'Output as JSON')
    .action(async (diagramId: string, opts: { status?: string; source?: string; element?: string; limit?: string; json?: boolean }) => {
      try {
        const client = await CrismoCloudClient.fromCredentials();
        const r = await client.listComments(diagramId, {
          status: opts.status === 'all' ? undefined : (opts.status as 'open' | 'resolved' | undefined),
          source: opts.source === 'all' ? undefined : (opts.source as 'editor' | 'import' | 'ai' | undefined),
          element: opts.element,
          limit: opts.limit ? Number(opts.limit) : undefined,
        });
        if (opts.json) { console.log(JSON.stringify(r, null, 2)); return; }
        if (r.comments.length === 0) { console.log('No comments'); return; }
        for (const c of r.comments) {
          const el = c.elementId ? ` on ${c.elementId}` : '';
          const src = c.source !== 'editor' ? ` [${c.source}]` : '';
          const status = c.status === 'resolved' ? ' ✓' : '';
          console.log(`  ${c.id}${el}${src}${status}  ${c.authorDisplayName}: ${c.content.slice(0, 80)}${c.content.length > 80 ? '…' : ''}`);
        }
      } catch (e: any) { console.error('Error:', e.message); process.exit(1); }
    });

  // Resolve / unresolve
  cmt.command('resolve')
    .description('Resolve a comment (or --unresolve to reopen)')
    .argument('<diagramId>', 'Diagram ID')
    .argument('<commentId>', 'Comment ID')
    .option('--unresolve', 'Mark as open instead of resolved', false)
    .option('--json', 'Output as JSON')
    .action(async (diagramId: string, commentId: string, opts: { unresolve?: boolean; json?: boolean }) => {
      try {
        const client = await CrismoCloudClient.fromCredentials();
        const r = await client.resolveComment(diagramId, commentId, !opts.unresolve);
        if (opts.json) { console.log(JSON.stringify(r, null, 2)); return; }
        console.log(opts.unresolve ? '✓ Reopened' : '✓ Resolved');
      } catch (e: any) { console.error('Error:', e.message); process.exit(1); }
    });

  // Edit
  cmt.command('edit')
    .description('Edit a comment (own, within 15-min window)')
    .argument('<diagramId>', 'Diagram ID')
    .argument('<commentId>', 'Comment ID')
    .requiredOption('--content <text>', 'New comment text (≤ 2000 chars)')
    .option('--json', 'Output as JSON')
    .action(async (diagramId: string, commentId: string, opts: { content: string; json?: boolean }) => {
      try {
        const client = await CrismoCloudClient.fromCredentials();
        const r = await client.editComment(diagramId, commentId, opts.content);
        if (opts.json) { console.log(JSON.stringify(r, null, 2)); return; }
        console.log('✓ Edited');
      } catch (e: any) { console.error('Error:', e.message); process.exit(1); }
    });

  // Delete
  cmt.command('delete')
    .description('Delete a comment (own or as moderator)')
    .argument('<diagramId>', 'Diagram ID')
    .argument('<commentId>', 'Comment ID')
    .action(async (diagramId: string, commentId: string) => {
      try {
        const client = await CrismoCloudClient.fromCredentials();
        await client.deleteComment(diagramId, commentId);
        console.log('✓ Deleted');
      } catch (e: any) { console.error('Error:', e.message); process.exit(1); }
    });
}
