/**
 * WP5: commands that delete or overwrite workspace data ask first, or need
 * --yes. Without a terminal (agents, scripts) they refuse instead of deleting.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Command } from 'commander';
import { registerDeleteCommand } from '../commands/delete.js';
import { registerLinkCommand, registerUnlinkCommand } from '../commands/link.js';
import { registerVcCommands } from '../commands/vc.js';
import { registerDictCommands } from '../commands/dict.js';
import { registerAttrCommands, registerShareCommands } from '../commands/attrs-share.js';
import { registerMilestoneCommands } from '../commands/milestone.js';
import { registerCommentCommands } from '../commands/comment.js';
import { guardDestructiveCommands, DESTRUCTIVE_COMMANDS } from '../commands/confirm.js';

function build(opts: Parameters<typeof guardDestructiveCommands>[1]) {
  const program = new Command();
  program.exitOverride();
  registerDeleteCommand(program);
  registerLinkCommand(program);
  registerUnlinkCommand(program);
  registerVcCommands(program);
  registerDictCommands(program);
  registerAttrCommands(program);
  registerShareCommands(program);
  registerMilestoneCommands(program);
  registerCommentCommands(program);
  const guarded = guardDestructiveCommands(program, opts);
  return { program, guarded };
}

let fetchMock: ReturnType<typeof vi.fn>;
let exitCode: number | null;
beforeEach(() => {
  exitCode = null;
  process.env.CRISMO_API_KEY = 'crismo_t_test';
  process.env.CRISMO_API_URL = 'https://api.test.invalid';
  fetchMock = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ success: true, diagramId: 'd1' }), text: async () => '{}' }));
  vi.stubGlobal('fetch', fetchMock);
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(process, 'exit').mockImplementation(((c?: number) => { exitCode = c ?? 0; throw new Error(`__exit_${c}__`); }) as never);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  delete process.env.CRISMO_API_KEY;
  delete process.env.CRISMO_API_URL;
});

async function run(program: Command, ...argv: string[]) {
  try { await program.parseAsync(['node', 'crismo', ...argv]); } catch (e) {
    if (!(e instanceof Error) || !/^__exit_/.test(e.message)) throw e;
  }
}

describe('destructive CLI commands', () => {
  it('every listed destructive command exists and is guarded', () => {
    const { guarded } = build({ isTTY: () => false });
    expect(guarded.sort()).toEqual(Object.keys(DESTRUCTIVE_COMMANDS).sort());
  });

  it('without a terminal and without --yes: refuses, sends nothing', async () => {
    const { program } = build({ isTTY: () => false });
    await run(program, 'delete', 'd1');
    expect(exitCode).toBe(1);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('with --yes: runs without asking', async () => {
    const ask = vi.fn(async () => 'n');
    const { program } = build({ isTTY: () => true, ask });
    await run(program, 'delete', 'd1', '--yes');
    expect(ask).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect((fetchMock.mock.calls[0] as any[])[1].method).toBe('DELETE');
  });

  it('in a terminal: "n" aborts, "y" proceeds', async () => {
    const no = build({ isTTY: () => true, ask: async () => 'n' });
    await run(no.program, 'dict', 'delete', 'x1');
    expect(fetchMock).not.toHaveBeenCalled();

    const yes = build({ isTTY: () => true, ask: async () => 'y' });
    await run(yes.program, 'dict', 'delete', 'x1');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
