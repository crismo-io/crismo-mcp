import type { Command } from 'commander';
import { createInterface } from 'node:readline/promises';

/**
 * Commands that delete or overwrite data in the workspace (WP5 of the MCP/API
 * hardening plan). Each asks for confirmation unless `--yes` is passed. When
 * stdin is not a terminal (scripts, agents) nothing can answer the prompt, so
 * the command refuses and says to add `--yes` — it never deletes silently.
 *
 * Paths are space-separated command names below the root (`vc delete`).
 */
export const DESTRUCTIVE_COMMANDS: Record<string, string> = {
  'delete': 'Delete diagram',
  'unlink': 'Remove the process link from',
  'vc delete': 'Delete value chain (and its segments)',
  'vc delete-segment': 'Delete segment',
  'vc unlink-diagram': 'Unlink diagram from segment',
  'dict delete': 'Delete dictionary (and all its entries)',
  'dict delete-entry': 'Delete dictionary entry',
  'dict unlink': 'Remove dictionary link from',
  'attr delete': 'Delete attribute definition (and all its values)',
  'attr unset': 'Remove attribute value from',
  'attr unset-entry': 'Remove attribute value from entry',
  'share deactivate': 'Deactivate share link',
  'share delete': 'Delete share link',
  'milestone restore': 'Restore diagram to milestone (replaces the current version)',
  'milestone delete': 'Delete milestone',
  'comment delete': 'Delete comment',
};

function pathOf(cmd: Command): string {
  const parts: string[] = [];
  for (let c: Command | null = cmd; c && c.parent; c = c.parent) parts.unshift(c.name());
  return parts.join(' ');
}

function walk(cmd: Command, visit: (c: Command) => void): void {
  visit(cmd);
  for (const sub of cmd.commands) walk(sub, visit);
}

export type Asker = (question: string) => Promise<string>;

const ttyAsk: Asker = async (question) => {
  const rl = createInterface({ input: process.stdin, output: process.stderr });
  try { return await rl.question(question); } finally { rl.close(); }
};

/**
 * Add `-y, --yes` and a confirmation step to every destructive command.
 * Call after all commands are registered.
 */
export function guardDestructiveCommands(
  program: Command,
  opts: { isTTY?: () => boolean; ask?: Asker } = {},
): string[] {
  const isTTY = opts.isTTY ?? (() => Boolean(process.stdin.isTTY));
  const ask = opts.ask ?? ttyAsk;
  const guarded: string[] = [];
  walk(program, (cmd) => {
    const p = pathOf(cmd);
    const what = DESTRUCTIVE_COMMANDS[p];
    if (!what || cmd.commands.length) return;
    cmd.option('-y, --yes', 'Do not ask for confirmation');
    cmd.hook('preAction', async (_this, action) => {
      if (action.opts().yes) return;
      const target = action.args.join(' ');
      if (!isTTY()) {
        console.error(`Error: "crismo ${p}" changes data and needs confirmation. Re-run with --yes to proceed.`);
        process.exit(1);
      }
      const answer = (await ask(`${what} ${target}? [y/N] `)).trim().toLowerCase();
      if (answer !== 'y' && answer !== 'yes') {
        console.error('Aborted.');
        process.exit(1);
      }
    });
    guarded.push(p);
  });
  return guarded;
}
