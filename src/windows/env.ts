import { delimiter, join, win32 } from 'node:path';
import { existsSync } from 'node:fs';
import { AgyParallelError } from '../utils/errors.js';

export interface WindowsEnvOptions {
  /** The profile's HOME, for example C:\Users\me\.agy-parallel\homes\acc2. */
  home: string;
  /** The real user profile folder; the NuGet cache stays there, shared. */
  realHome: string;
  profile: string;
}

/**
 * The environment agy runs with: HOME and USERPROFILE set to the profile folder (that is where agy looks for its login)
 * and `AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1`, which keeps the login in that folder's file and never in the Windows
 * credential store; and `AGY_CLI_DISABLE_AUTO_UPDATE=1`. Both variables are agy's own and may change between agy
 * versions. The NuGet package cache stays the real one (USERPROFILE moved, its default would not). The rest of the
 * environment is yours.
 */
export function buildWindowsEnv(base: NodeJS.ProcessEnv, o: WindowsEnvOptions): NodeJS.ProcessEnv {
  return {
    ...base,
    HOME: o.home,
    USERPROFILE: o.home,
    NUGET_PACKAGES: base.NUGET_PACKAGES ?? nugetPackagesDir(o.realHome),
    AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '1',
    AGY_CLI_DISABLE_AUTO_UPDATE: '1',
    AGY_PARALLEL_REAL_HOME: o.realHome,
    AGY_PARALLEL_PROFILE: o.profile,
  };
}

/**
 * The guard in front of every run: agy with a profile HOME but without the force-file variable would read and could
 * rewrite the real Windows login. Throws unless the environment is the profile's.
 */
export function assertProfileEnv(env: NodeJS.ProcessEnv, home: string, profile: string): void {
  const need = (ok: boolean, what: string): void => {
    if (!ok) throw new AgyParallelError('ERR_UNSAFE_ENV', { name: profile, what });
  };
  need(env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE === '1', 'AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1');
  need(env.HOME === home, `HOME=${home}`);
  need(env.USERPROFILE === home, `USERPROFILE=${home}`);
}

export const nugetPackagesDir = (realHome: string): string => win32.join(realHome, '.nuget', 'packages');

/** First agy.exe on PATH, or null. */
export function findAgy(env: NodeJS.ProcessEnv = process.env): string | null {
  for (const dir of (env.PATH ?? env.Path ?? '').split(delimiter)) {
    if (!dir) continue;
    const exe = join(dir, 'agy.exe');
    if (existsSync(exe)) return exe;
  }
  return null;
}
