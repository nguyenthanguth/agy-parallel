import { existsSync } from 'node:fs';
import { readdir, readFile, rm } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { loggedInEmail, tokenPath } from '../core/TokenGuard.js';
import { formatUsageTable, parseUsage, pickProfile, profileModel, usageProblem, type PickCandidate, type UsageRow } from '../core/Usage.js';
import { AgyParallelError } from '../utils/errors.js';
import { findAgy } from '../windows/env.js';
import { runAgy, WindowsContext } from '../windows/runner.js';
import { parseExecArgs } from './args.js';

/**
 * `agyp exec <name> [--dir <path>] [agy args...]` on Windows: agy here in this terminal, as a plain process with the
 * profile's HOME.
 */
export async function winExec(ctx: WindowsContext, name: string, rest: string[]): Promise<number> {
  const a = parseExecArgs(rest);
  const r = await runAgy(ctx, name, a.agyArgs, { dir: a.dir, stdio: 'inherit', track: true });
  return r.code;
}

/**
 * `agyp login <name>`: agy's own interactive screen, which opens the sign-in page in the browser itself, shows the URL
 * in case it cannot, and has no time limit.
 */
export async function winLogin(ctx: WindowsContext, name: string): Promise<number> {
  const home = await ctx.iso.prepareWindows(name);
  const email = await loggedInEmail(home);
  if (email) {
    process.stdout.write(`${name} is already logged in as ${email}. To sign in as another account: agyp remove ${name} --yes, then agyp login ${name}.
`);
    return 0;
  }
  process.stdout.write(`Sign in with the account for this profile in the page agy opens, then leave agy with /exit.
`);
  const r = await runAgy(ctx, name, [], { stdio: 'inherit' });
  const now = await loggedInEmail(home);
  if (!now) {
    process.stderr.write(`agyp: ${name} is still not logged in. Run agyp login ${name} again.
`);
    return r.code || 1;
  }
  process.stdout.write(`
${name} is logged in as ${now}.
`);
  return 0;
}

export async function usageOf(ctx: WindowsContext, name: string): Promise<UsageRow> {
  const r = await runAgy(ctx, name, ['usage', '--json'], { stdio: ['ignore', 'pipe', 'pipe'] }).catch(
    (err: Error) => ({ code: 1, stdout: '', stderr: err.message }),
  );
  const quota = r.code === 0 ? parseUsage(r.stdout) : null;
  const model = await profileModel(join(ctx.iso.homeDir(name), '.gemini', 'antigravity-cli'));
  return quota ? { name, quota, model } : { name, quota: null, model, note: usageProblem(r.stderr + '\n' + r.stdout) };
}

/** Put back the login file of every profile that lost it, so usage and pick see the profile as logged in. */
async function restoreLogins(ctx: WindowsContext): Promise<void> {
  for (const h of await ctx.iso.list()) await ctx.guard.restoreIfMissing(h.name, ctx.iso.homeDir(h.name));
}

async function loggedInProfiles(ctx: WindowsContext, only?: string): Promise<string[]> {
  await restoreLogins(ctx);
  const all = (await ctx.iso.list()).filter(h => h.loggedIn).map(h => h.name);
  if (!only) return all;
  ctx.iso.assertValidName(only);
  if (!(await ctx.iso.exists(only))) throw new AgyParallelError('ERR_HOME_NOT_FOUND', { name: only });
  return [only];
}

/** `agyp usage [name]`: a table of the quota left of each logged-in profile. Profiles run side by side. */
export async function winUsage(ctx: WindowsContext, only?: string): Promise<void> {
  const names = await loggedInProfiles(ctx, only);
  if (names.length === 0) {
    process.stdout.write('No profile is logged in. Sign in with: agyp login <name>\n');
    return;
  }
  const rows = await Promise.all(names.map(n => usageOf(ctx, n)));
  process.stdout.write(formatUsageTable(rows));
}

/** `agyp pick`: print the name of the logged-in idle profile with the most 5-hour quota left. */
export async function winPick(ctx: WindowsContext): Promise<void> {
  await restoreLogins(ctx);
  const profiles = await ctx.iso.list();
  const candidates: PickCandidate[] = await Promise.all(
    profiles.map(async p => {
      const running = (await ctx.jobs.running(p.name)).length > 0;
      const quota = p.loggedIn && !running ? (await usageOf(ctx, p.name)).quota : null;
      return { name: p.name, loggedIn: p.loggedIn, running, quota };
    }),
  );
  const pick = pickProfile(candidates);
  if (!pick) throw new AgyParallelError('ERR_NO_FREE_PROFILE');
  process.stdout.write(pick + '\n');
}

/** `agyp list` on Windows: profile, the account it is logged in as, and the jobs running on it. */
export async function winList(ctx: WindowsContext): Promise<void> {
  const homes = await ctx.iso.list();
  if (homes.length === 0) {
    process.stdout.write('No profiles yet. Create one with: agyp login <name>\n');
    return;
  }
  const rows: [string, string, number][] = [];
  for (const h of homes) {
    const email = h.loggedIn ? ((await loggedInEmail(ctx.iso.homeDir(h.name))) ?? 'yes') : 'not logged in';
    rows.push([h.name, email, (await ctx.jobs.running(h.name)).length]);
  }
  const nameWidth = Math.max(4, ...rows.map(r => r[0].length)) + 2;
  const emailWidth = Math.max(7, ...rows.map(r => r[1].length)) + 2;
  process.stdout.write('NAME'.padEnd(nameWidth) + 'ACCOUNT'.padEnd(emailWidth) + 'JOBS\n');
  for (const [name, email, jobs] of rows) {
    process.stdout.write(name.padEnd(nameWidth) + email.padEnd(emailWidth) + jobs + '\n');
  }
}

/**
 * `agyp logout <name>` on Windows: deletes the profile's login file and the backup agyp keeps of it (or the next run
 * would put the backup back), and keeps its history. Refused while a job of the profile runs. False when it was not
 * logged in.
 */
export async function winLogout(ctx: WindowsContext, name: string): Promise<boolean> {
  ctx.iso.assertValidName(name);
  if (!(await ctx.iso.exists(name))) throw new AgyParallelError('ERR_HOME_NOT_FOUND', { name });
  const jobs = (await ctx.jobs.running(name)).length;
  if (jobs > 0) throw new AgyParallelError('ERR_PROFILE_BUSY', { name, jobs: String(jobs), action: 'log it out' });
  const token = tokenPath(ctx.iso.homeDir(name));
  const was = existsSync(token) || existsSync(ctx.guard.backupPath(name));
  await rm(token, { force: true });
  await rm(ctx.guard.backupPath(name), { force: true });
  return was;
}

/** `agyp remove <name> --yes` on Windows: the profile, its login backup and its job records. */
export async function winRemove(ctx: WindowsContext, name: string): Promise<void> {
  await rm(ctx.stateDir(name), { recursive: true, force: true });
  await ctx.jobs.clear(name);
  await ctx.iso.remove(name);
}

/** The agy version agyp was tried with; the force-file variable it relies on is agy's own and may change. */
export const TESTED_AGY_VERSION = '1.5.22';

/** Output of `agy --version`, or null. It does not touch any login. */
function agyVersion(): string | null {
  const agy = findAgy();
  if (!agy) return null;
  const r = spawnSync(agy, ['--version'], { encoding: 'utf8' });
  return r.status === 0 ? r.stdout.trim() : null;
}

/** Windows checks that do not belong to one profile: the agy version, and that your own login is still in place. */
export function winGlobalChecks(): string[] {
  const issues: string[] = [];
  const v = agyVersion();
  if (v === null) issues.push('agy was not found on PATH');
  else if (v !== TESTED_AGY_VERSION) {
    issues.push(
      `agy is ${v}, agyp was tried with ${TESTED_AGY_VERSION}; AGY_CLI_FORCE_FILE_TOKEN_STORAGE is agy-internal and may behave differently: check that your own agy account is unchanged after a profile run`,
    );
  }
  // Report only: agyp never reads, writes or deletes the entry.
  const keys = spawnSync('cmdkey', ['/list'], { encoding: 'utf8' });
  if (keys.status !== 0 || !keys.stdout.includes('target=gemini:antigravity')) {
    issues.push(
      'your own agy login (Credential Manager target gemini:antigravity) is not there; agyp never touches it, so agy was signed out some other way',
    );
  }
  return issues;
}

/**
 * Windows checks for one profile: the token is there (or there is a backup to restore it from), and no run of agy
 * outside agyp ever used this HOME without the force-file variable (its log would show the keyring answering, which
 * would also have deleted the token file; see README).
 */
export async function winDiagnose(ctx: WindowsContext, name: string): Promise<string[]> {
  const issues: string[] = [];
  const home = ctx.iso.homeDir(name);
  if (!existsSync(tokenPath(home))) {
    const hasBackup = existsSync(ctx.guard.backupPath(name));
    issues.push(`no login token${hasBackup ? ' (a backup exists and is put back by the next agyp exec)' : ''}; sign in with agyp login ${name}`);
  }
  const logDir = join(home, '.gemini', 'antigravity-cli', 'log');
  for (const f of (await readdir(logDir).catch(() => [] as string[])).sort()) {
    const text = await readFile(join(logDir, f), 'utf8').catch(() => '');
    if (
      text.includes('keyringAuth: loaded token') &&
      !text.includes('Failed to load stored token from keyring') &&
      !text.includes('Using file-based token storage')
    ) {
      issues.push(`${f}: agy ran with this HOME without AGY_CLI_FORCE_FILE_TOKEN_STORAGE and used the Windows credential store (it can delete this profile's token file)`);
    }
  }
  return issues;
}
