import { spawn } from 'child_process';
import { homedir } from 'os';
import { join } from 'path';
import { IsolatedHome } from '../core/IsolatedHome.js';
import { AgyParallelError } from '../utils/errors.js';
import { handleError } from '../utils/cli-helpers.js';
import { WindowsContext } from '../windows/runner.js';
import { winDiagnose, winExec, winGlobalChecks, winList, winRemove } from './windows.js';

const dataDir = () => join(homedir(), '.agy-parallel');
const isolated = () => new IsolatedHome(dataDir(), homedir());

export async function execCommand(name: string, extraArgs: string[]): Promise<void> {
  try {
    if (process.platform === 'win32') {
      process.exit(await winExec(new WindowsContext(), name, extraArgs));
    }
    const iso = isolated();
    await iso.prepare(name);

    if (process.platform !== 'darwin') {
      process.stderr.write(
        'agyp: warning: account isolation is only verified on macOS; on this OS agy may still share one keyring.\n',
      );
    }

    const child = spawn('agy', extraArgs, { stdio: 'inherit', env: iso.buildEnv(name) });

    child.on('error', err => {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        handleError(new AgyParallelError('ERR_AGY_NOT_FOUND'));
      }
      handleError(err);
    });

    child.on('exit', code => process.exit(code ?? 0));
  } catch (err) {
    handleError(err);
  }
}

export async function listCommand(): Promise<void> {
  try {
    if (process.platform === 'win32') return await winList(new WindowsContext());
    const homes = await isolated().list();
    if (homes.length === 0) {
      process.stdout.write('No profiles yet. Create one with: agyp exec <name>\n');
      return;
    }
    process.stdout.write('NAME      LOGGED_IN\n');
    for (const h of homes) {
      process.stdout.write(`${h.name.padEnd(10)}${h.loggedIn ? 'yes' : 'no'}\n`);
    }
  } catch (err) {
    handleError(err);
  }
}

export async function removeCommand(name: string, opts: { yes?: boolean }): Promise<void> {
  try {
    const iso = isolated();
    if (!(await iso.exists(name))) throw new AgyParallelError('ERR_HOME_NOT_FOUND', { name });
    if (!opts.yes) throw new AgyParallelError('ERR_REMOVE_NEEDS_CONFIRM', { name });
    if (process.platform === 'win32') await winRemove(new WindowsContext(), name);
    else await iso.remove(name);
    process.stdout.write(`Removed profile '${name}'\n`);
  } catch (err) {
    handleError(err);
  }
}

export async function doctorCommand(opts: { fix?: boolean }): Promise<void> {
  try {
    const iso = isolated();
    const win = process.platform === 'win32' ? new WindowsContext() : null;
    const homes = await iso.list();
    if (homes.length === 0) {
      process.stdout.write('No profiles yet. Create one with: agyp exec <name>\n');
      return;
    }

    let bad = false;
    if (win) {
      for (const i of winGlobalChecks()) {
        bad = true;
        process.stderr.write(`ERROR: ${i}\n`);
      }
    }
    for (const { name } of homes) {
      if (opts.fix && !win) await iso.repair(name);
      const issues = win ? await winDiagnose(win, name) : await iso.diagnose(name);
      if (issues.length === 0) {
        process.stdout.write(`OK: ${name}\n`);
      } else {
        bad = true;
        for (const i of issues) process.stderr.write(`ERROR: ${name}: ${i}\n`);
      }
    }
    if (bad) process.exit(1);
  } catch (err) {
    handleError(err);
  }
}
