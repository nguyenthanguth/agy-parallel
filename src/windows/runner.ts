import { spawn, type StdioOptions } from 'node:child_process';
import { rm } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { existsSync } from 'node:fs';
import { IsolatedHome } from '../core/IsolatedHome.js';
import { RunningJobs } from '../core/RunningJobs.js';
import { TokenGuard } from '../core/TokenGuard.js';
import { AgyParallelError } from '../utils/errors.js';
import { assertProfileEnv, findAgy } from './env.js';

/** Everything a Windows run needs to find: where the profiles live and who the real user is. */
export class WindowsContext {
  readonly iso: IsolatedHome;
  readonly jobs: RunningJobs;
  readonly guard: TokenGuard;

  constructor(
    readonly dataDir: string = join(homedir(), '.agy-parallel'),
    readonly realHome: string = homedir(),
  ) {
    this.iso = new IsolatedHome(dataDir, realHome);
    this.jobs = new RunningJobs(dataDir);
    this.guard = new TokenGuard(join(dataDir, 'state'));
  }

  stateDir(profile: string): string {
    return join(this.dataDir, 'state', profile);
  }
}

export interface RunOptions {
  /** Working folder of agy. Default: the current folder. */
  dir?: string;
  stdio: StdioOptions;
  /** Count this run as a job of the profile (for `agyp pick`). */
  track?: boolean;
}

export interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

/**
 * Run agy as profile <name>: a plain process of yours with the profile's HOME and USERPROFILE and the force-file
 * variable (so its login is the profile's file, not the Windows credential store). A lost login file is put back
 * before the run and a copy of it kept afterwards.
 */
export async function runAgy(ctx: WindowsContext, name: string, agyArgs: string[], o: RunOptions): Promise<RunResult> {
  const home = await ctx.iso.prepareWindows(name);
  const agy = findAgy();
  if (!agy) throw new AgyParallelError('ERR_AGY_NOT_FOUND');

  const dir = o.dir ? resolve(o.dir) : process.cwd();
  if (o.dir && !existsSync(dir)) throw new AgyParallelError('ERR_DIR_NOT_FOUND', { dir });
  const env = ctx.iso.buildEnv(name, process.env, 'win32');
  assertProfileEnv(env, home, name);

  if (await ctx.guard.restoreIfMissing(name, home)) {
    process.stderr.write(`agyp: the login file of ${name} was missing; put back the copy kept after its last run\n`);
  }
  const release = o.track ? await ctx.jobs.register(name, dir) : async () => {};
  try {
    return await new Promise<RunResult>((resolveRun, reject) => {
      const child = spawn(agy, agyArgs, { stdio: o.stdio, env, cwd: dir });
      let stdout = '';
      let stderr = '';
      child.stdout?.on('data', (d: Buffer) => (stdout += d));
      child.stderr?.on('data', (d: Buffer) => (stderr += d));
      child.on('error', reject);
      child.on('close', code => resolveRun({ code: code ?? 1, stdout, stderr }));
    });
  } finally {
    await release();
    await ctx.guard.backup(name, home).catch(() => false);
  }
}
