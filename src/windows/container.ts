import { readFile, stat } from 'node:fs/promises';
import { delimiter, dirname, join, resolve, win32 } from 'node:path';
import { existsSync } from 'node:fs';
import { AgyParallelError } from '../utils/errors.js';
import { helperCall } from './helper.js';

/** The AppContainer that holds profile <name>: `agyp.<name>`. */
export const containerName = (profile: string): string => `agyp.${profile}`;

/** One argument of a Windows command line, quoted the way CommandLineToArgvW reads it back. */
export function quoteArg(arg: string): string {
  if (arg !== '' && !/[\s"]/.test(arg)) return arg;
  let out = '"';
  let backslashes = 0;
  for (const ch of arg) {
    if (ch === '\\') {
      backslashes++;
      continue;
    }
    if (ch === '"') out += '\\'.repeat(backslashes * 2 + 1) + '"';
    else out += '\\'.repeat(backslashes) + ch;
    backslashes = 0;
  }
  return out + '\\'.repeat(backslashes * 2) + '"';
}

/** The command line for CreateProcess: the program, then each argument quoted. */
export const buildCommandLine = (exe: string, args: string[]): string => [exe, ...args].map(quoteArg).join(' ');

export interface WindowsEnvOptions {
  /** The profile's HOME, for example C:\Users\me\.agy-parallel\homes\acc2. */
  home: string;
  /** The real user profile folder; the NuGet cache stays there, shared. */
  realHome: string;
  profile: string;
  /** Run in the AppContainer (--sandbox): the profile folder also holds APPDATA, LOCALAPPDATA and TEMP. */
  sandbox?: boolean;
}

/**
 * The environment agy runs with. Both modes set HOME and USERPROFILE to the profile folder (that is where agy looks for
 * its login) and `AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1`, which keeps the login in that folder's file and never in the
 * Windows credential store; and `AGY_CLI_DISABLE_AUTO_UPDATE=1`. Both variables are agy's own and may change between
 * agy versions. The NuGet package cache stays the real one (USERPROFILE moved, its default would not).
 *
 * In the AppContainer (--sandbox) everything else a program writes by default goes under the profile folder too, since
 * the container may touch nothing else. In plain mode the rest of the environment is yours.
 */
export function buildWindowsEnv(base: NodeJS.ProcessEnv, o: WindowsEnvOptions): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...base,
    HOME: o.home,
    USERPROFILE: o.home,
    NUGET_PACKAGES: base.NUGET_PACKAGES ?? nugetPackagesDir(o.realHome),
    AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '1',
    AGY_CLI_DISABLE_AUTO_UPDATE: '1',
    AGY_PARALLEL_REAL_HOME: o.realHome,
    AGY_PARALLEL_PROFILE: o.profile,
  };
  if (o.sandbox) {
    env.APPDATA = win32.join(o.home, 'AppData', 'Roaming');
    env.LOCALAPPDATA = win32.join(o.home, 'AppData', 'Local');
    env.TEMP = win32.join(o.home, 'tmp');
    env.TMP = win32.join(o.home, 'tmp');
    env.DOTNET_CLI_HOME = o.home;
  }
  return env;
}

/**
 * The guard in front of every plain-mode run: agy with a profile HOME but without the force-file variable would read
 * and could rewrite the real Windows login. Throws unless the environment is the profile's.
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

/**
 * The folder the container must be able to read to start agy: agy keeps its program in `...\agy\bin\agy.exe` and its
 * other files beside `bin`, so the folder above `bin` when the layout is that, else the folder of the exe.
 */
export function agyInstallDir(agyExe: string): string {
  const dir = dirname(agyExe);
  return /[\\/]bin$/i.test(dir) ? dirname(dir) : dir;
}

/**
 * For a git worktree (`.git` is a file reading `gitdir: <main>/.git/worktrees/<name>`), the main repository's `.git`
 * folder, which the container needs to write to for status, add and commit. Null for a plain clone or a non-git folder.
 */
export async function gitCommonDir(dir: string): Promise<string | null> {
  const dotGit = join(dir, '.git');
  const st = await stat(dotGit).catch(() => null);
  if (!st?.isFile()) return null;
  const m = /^gitdir:\s*(.+?)\s*$/m.exec(await readFile(dotGit, 'utf8'));
  if (!m) return null;
  const gitdir = resolve(dir, m[1]);
  const common = await readFile(join(gitdir, 'commondir'), 'utf8').then(
    s => resolve(gitdir, s.trim()),
    () => null,
  );
  return common;
}

/** One folder access the container needs: rx read and run, m modify, f full control. */
export interface Grant {
  mode: 'rx' | 'm' | 'f';
  path: string;
}

/**
 * Make sure the container exists and has every grant (idempotent; the helper skips what is already there), and may
 * create desktops: agy runs each command it is asked to on a desktop of its own, and the container cannot start one
 * without an ACE on the window station (it lasts until you log off).
 */
export async function prepareContainer(profile: string, grants: Grant[]): Promise<void> {
  const name = containerName(profile);
  const sid = await helperCall(['sid', name]);
  if (sid.code !== 0) throw new Error(`creating container ${name} failed: ${sid.stderr.trim()}`);
  const station = await helperCall(['winsta', name]);
  if (station.code !== 0) throw new Error(`granting container ${name} the window station failed: ${station.stderr.trim()}`);
  const todo = grants.filter(g => existsSync(g.path));
  if (todo.length === 0) return;
  const r = await helperCall(['grant', name, ...todo.map(g => `${g.mode}=${g.path}`)]);
  if (r.code !== 0) throw new Error(`granting access to container ${name} failed: ${r.stderr.trim()}`);
}
