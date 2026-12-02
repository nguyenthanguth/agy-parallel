import { AgyParallelError } from '../utils/errors.js';
import { handleError } from '../utils/cli-helpers.js';
import { WindowsContext } from '../windows/runner.js';
import { winLogin, winPick, winUsage } from './windows.js';

function needWindows(command: string): void {
  if (process.platform !== 'win32') throw new AgyParallelError('ERR_WINDOWS_ONLY', { command });
}

export async function loginCommand(name: string, opts: { sandbox?: boolean }): Promise<void> {
  try {
    needWindows('login');
    process.exit(await winLogin(new WindowsContext(), name, opts.sandbox === true));
  } catch (err) {
    handleError(err);
  }
}

export async function usageCommand(name?: string): Promise<void> {
  try {
    needWindows('usage');
    await winUsage(new WindowsContext(), name);
  } catch (err) {
    handleError(err);
  }
}

export async function pickCommand(): Promise<void> {
  try {
    needWindows('pick');
    await winPick(new WindowsContext());
  } catch (err) {
    handleError(err);
  }
}
