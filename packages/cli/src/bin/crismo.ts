#!/usr/bin/env node
import { program } from 'commander';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setUserAgent } from '@crismo/cloud';

// Version lives in the published package.json (written at release time).
function cliVersion(): string {
  let dir = dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 4; i++, dir = dirname(dir)) {
    try {
      const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
      if (pkg?.name === '@crismo-io/cli' && pkg.version) return String(pkg.version);
    } catch { /* keep walking up */ }
  }
  return '0.0.0-dev';
}
setUserAgent(`crismo-cli/${cliVersion()}`);
import { registerAuthCommand } from '../commands/auth.js';
import { registerListCommand } from '../commands/list.js';
import { registerGetCommand } from '../commands/get.js';
import { registerPatchCommand } from '../commands/patch.js';
import { registerCreateCommand } from '../commands/create.js';
import { registerImportCommand } from '../commands/import.js';
import { registerDeleteCommand } from '../commands/delete.js';
import { registerLinksCommand } from '../commands/links.js';
import { registerLinkCommand, registerUnlinkCommand } from '../commands/link.js';
import { registerVcCommands } from '../commands/vc.js';
import { registerDictCommands } from '../commands/dict.js';
import { registerAttrCommands, registerShareCommands } from '../commands/attrs-share.js';
import { registerMilestoneCommands } from '../commands/milestone.js';
import { registerCommentCommands } from '../commands/comment.js';
import { guardDestructiveCommands } from '../commands/confirm.js';

program.name('crismo').description('Crismo Cloud CLI').version(cliVersion());

registerAuthCommand(program);
registerListCommand(program);
registerGetCommand(program);
registerPatchCommand(program);
registerCreateCommand(program);
registerImportCommand(program);
registerDeleteCommand(program);
registerLinksCommand(program);
registerLinkCommand(program);
registerUnlinkCommand(program);
registerVcCommands(program);
registerDictCommands(program);
registerAttrCommands(program);
registerShareCommands(program);
registerMilestoneCommands(program);
registerCommentCommands(program);
// Deleting / overwriting commands ask first, or need --yes (WP5).
guardDestructiveCommands(program);

program.parse();
