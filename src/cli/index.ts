#!/usr/bin/env node
import { Command } from 'commander';
import { execCommand, listCommand, removeCommand, doctorCommand } from '../commands/exec.js';
import { loginCommand, logoutCommand, usageCommand, pickCommand } from '../commands/windows-cli.js';
import { appCommand } from '../commands/app.js';

import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const pkg = require('../../package.json');

const program = new Command();

program
  .name('agyp')
  .description('Run multiple Google accounts in agy (Google Antigravity CLI) side by side, one isolated HOME per profile')
  .version(pkg.version);

for (const name of ['exec', 'run'] as const) {
  const cmd = program
    .command(`${name} <name>`)
    .description(
      name === 'exec'
        ? 'Run agy in the isolated HOME of profile <name> (created on first use); Windows: a plain process with the profile HOME; --dir <folder> is its working folder'
        : 'Alias of exec',
    );
  cmd.allowUnknownOption(true);
  cmd.action((profile: string, _opts: unknown, c: Command) => {
    execCommand(profile, c.args.slice(1));
  });
}

program
  .command('login <name>')
  .description('Windows: sign in profile <name> in agy')
  .action(loginCommand);

program
  .command('logout <name>')
  .description('Windows: sign profile <name> out (its login file and agyp\'s backup of it); its history is kept')
  .action(logoutCommand);

program
  .command('usage [name]')
  .description('Windows: quota left (weekly, 5-hour) of each logged-in profile, or of <name>')
  .action(usageCommand);

program
  .command('pick')
  .description('Windows: print the logged-in idle profile with the most 5-hour quota left')
  .action(pickCommand);

program
  .command('app')
  .description('A page on 127.0.0.1 to see the profiles, their quota, and to sign in or remove them (Ctrl+C stops it)')
  .option('--port <n>', 'Port to listen on (default: a free one)')
  .option('--no-open', 'Print the address but do not open the browser')
  .action(appCommand);

program.command('list').alias('ls').description('List profiles and whether each is logged in').action(listCommand);

program
  .command('remove <name>')
  .alias('rm')
  .description('Delete a profile (login and history included)')
  .option('--yes', 'Confirm deletion')
  .action(removeCommand);

program
  .command('doctor')
  .description('Check every profile is properly isolated')
  .option('--fix', 'Re-create shared links and passthrough, drop a Library symlink')
  .action(doctorCommand);

program.parse();
