import { spawn, type StdioOptions } from 'node:child_process';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { existsSync } from 'node:fs';
import { IsolatedHome } from '../core/IsolatedHome.js';
import { RunningJobs } from '../core/RunningJobs.js';
import { TokenGuard } from '../core/TokenGuard.js';
import { AgyParallelError } from '../utils/errors.js';
import {
  agyInstallDir,
  assertProfileEnv,
  buildCommandLine,
  containerName,
  findAgy,
  gitCommonDir,
  nugetPackagesDir,
  prepareContainer,
  type Grant,
} from './container.js';
import { ensureHelper, helperCall } from './helper.js';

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

  grantLog(profile: string): string {
    return join(this.dataDir, 'state', profile, 'grants.json');
  }

  stateDir(profile: string): string {
    return join(this.dataDir, 'state', profile);
  }
}

export interface RunOptions {
  /** Working folder of agy. With sandbox it is also the folder the container may write to (full control, recursive). Default: the current folder. */
  dir?: string;
  /** Run in the profile's AppContainer instead of as a plain process. */
  sandbox?: boolean;
  /** More folders to give the container full control of (sandbox only). */
  grants?: string[];
  stdio: StdioOptions;
  /** Count this run as a job of the profile (for `agyp pick`). */
  track?: boolean;
  onStdout?: (chunk: string) => void;
  onStderr?: (chunk: string) => void;
}

export interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

async function recordGrants(ctx: WindowsContext, profile: string, paths: string[]): Promise<void> {
  const file = ctx.grantLog(profile);
  const known: string[] = await readFile(file, 'utf8').then(
    s => JSON.parse(s) as string[],
    () => [],
  );
  const all = [...new Set([...known, ...paths])].sort();
  if (all.length === known.length) return;
  await mkdir(ctx.stateDir(profile), { recursive: true });
  await writeFile(file, JSON.stringify(all, null, 2), 'utf8');
}

/**
 * Run agy as profile <name>. By default as a plain process of yours with the profile's HOME and USERPROFILE and the
 * force-file variable (so its login is the profile's file, not the Windows credential store); with `sandbox` inside
 * the profile's AppContainer, which is created and given what it needs (once; the helper skips what is already
 * granted). A lost login file is put back before the run and a copy of it kept afterwards.
 */
export async function runAgy(ctx: WindowsContext, name: string, agyArgs: string[], o: RunOptions): Promise<RunResult> {
  const sandbox = o.sandbox === true;
  if (!sandbox && (o.grants ?? []).length > 0) throw new AgyParallelError('ERR_GRANT_NEEDS_SANDBOX');
  const home = await ctx.iso.prepareWindows(name, sandbox);
  const agy = findAgy();
  if (!agy) throw new AgyParallelError('ERR_AGY_NOT_FOUND');

  const dir = o.dir ? resolve(o.dir) : process.cwd();
  if (o.dir && !existsSync(dir)) throw new AgyParallelError('ERR_DIR_NOT_FOUND', { dir });
  const env = ctx.iso.buildEnv(name, process.env, 'win32', sandbox);
  assertProfileEnv(env, home, name);
  const helper = sandbox ? await ensureHelper() : null;
  if (sandbox) {
    const grants: Grant[] = [
      { mode: 'rx', path: agyInstallDir(agy) },
      { mode: 'f', path: home },
      { mode: 'm', path: nugetPackagesDir(ctx.realHome) },
    ];
    const writable = [...(o.dir ? [dir] : []), ...(o.grants ?? []).map(g => resolve(g))];
    if (o.dir) {
      const common = await gitCommonDir(dir);
      if (common) writable.push(common);
    }
    for (const w of writable) grants.push({ mode: 'f', path: w });
    await prepareContainer(name, grants);
    await recordGrants(ctx, name, writable);
  }

  if (await ctx.guard.restoreIfMissing(name, home)) {
    process.stderr.write(`agyp: the login file of ${name} was missing; put back the copy kept after its last run\n`);
  }
  const release = o.track ? await ctx.jobs.register(name, dir) : async () => {};
  try {
    return await new Promise<RunResult>((resolveRun, reject) => {
      const child = helper
        ? spawn(helper, ['run', containerName(name), dir, buildCommandLine(agy, agyArgs)], {
            stdio: o.stdio,
            env,
            windowsHide: true,
          })
        : spawn(agy, agyArgs, { stdio: o.stdio, env, cwd: dir });
      let stdout = '';
      let stderr = '';
      child.stdout?.on('data', (d: Buffer) => {
        stdout += d;
        o.onStdout?.(d.toString());
      });
      child.stderr?.on('data', (d: Buffer) => {
        stderr += d;
        o.onStderr?.(d.toString());
      });
      child.on('error', reject);
      child.on('close', code => resolveRun({ code: code ?? 1, stdout, stderr }));
    });
  } finally {
    await release();
    await ctx.guard.backup(name, home).catch(() => false);
  }
}

/** Delete the container of a profile and take its ACEs off every folder it was granted. */
export async function removeContainer(ctx: WindowsContext, name: string): Promise<void> {
  const container = containerName(name);
  const granted: string[] = await readFile(ctx.grantLog(name), 'utf8').then(
    s => JSON.parse(s) as string[],
    () => [],
  );
  const toRevoke = granted.filter(p => existsSync(p));
  if (toRevoke.length > 0) await helperCall(['revoke', container, ...toRevoke]);
  await helperCall(['winsta', container, 'revoke']);
  await helperCall(['delete', container]);
  await rm(ctx.stateDir(name), { recursive: true, force: true });
  await ctx.jobs.clear(name);
}
