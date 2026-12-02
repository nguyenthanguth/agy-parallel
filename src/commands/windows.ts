import { existsSync } from 'node:fs';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { loggedInEmail, tokenPath } from '../core/TokenGuard.js';
import { formatUsageTable, parseUsage, pickProfile, type PickCandidate, type UsageRow } from '../core/Usage.js';
import { AgyParallelError } from '../utils/errors.js';
import { agyInstallDir, containerName, findAgy, nugetPackagesDir } from '../windows/container.js';
import { helperCall } from '../windows/helper.js';
import { removeContainer, runAgy, WindowsContext } from '../windows/runner.js';
import { parseExecArgs } from './args.js';

const URL_RE = /https:\/\/accounts\.google\.com\/\S+/;

/** `agyp exec <name> [--dir <path>] [agy args...]` on Windows: agy inside the profile's AppContainer, here in this terminal. */
export async function winExec(ctx: WindowsContext, name: string, rest: string[]): Promise<number> {
  const a = parseExecArgs(rest);
  const r = await runAgy(ctx, name, a.agyArgs, { dir: a.dir, grants: a.grants, stdio: 'inherit', track: true });
  return r.code;
}

/** Open a URL in the default browser from outside the container (rundll32 takes the URL as one argument, no shell). */
function openBrowser(url: string): void {
  spawn('rundll32', ['url.dll,FileProtocolHandler', url], { detached: true, stdio: 'ignore' }).unref();
}

/**
 * `agyp login <name>`. agy cannot open a browser from inside the container, so it is started in print mode, which prints
 * the sign-in URL and waits 60 seconds for the authorization code pasted into this terminal. The URL is copied to
 * HOME\login-url.txt and opened in the default browser from here, outside the container.
 */
export async function winLogin(ctx: WindowsContext, name: string): Promise<number> {
  const home = await ctx.iso.prepareWindows(name);
  const email = await loggedInEmail(home);
  if (email) {
    process.stdout.write(`${name} is already logged in as ${email}. To sign in as another account: agyp remove ${name} --yes, then agyp login ${name}.\n`);
    return 0;
  }
  let opened = false;
  let seen = '';
  process.stdout.write('Sign in with the account for this profile, then paste the code agy asks for here. You have 60 seconds.\n');
  // agy prints the URL on one of its two output streams; look at both.
  const watch = (chunk: string): void => {
    seen += chunk;
    const m = opened ? null : URL_RE.exec(seen);
    if (!m || !/[\r\n]/.test(seen.slice(seen.indexOf(m[0]) + m[0].length))) return;
    opened = true;
    const file = join(home, 'login-url.txt');
    void writeFile(file, m[0] + '\n', 'utf8');
    const browser = process.env.AGYP_NO_BROWSER !== '1';
    if (browser) openBrowser(m[0]);
    process.stdout.write(`\nagyp: ${browser ? 'opened the sign-in page in your browser; ' : ''}the URL is also in ${file}\n`);
  };
  const r = await runAgy(ctx, name, ['-p', 'Reply with the single word OK.'], {
    stdio: ['inherit', 'pipe', 'pipe'],
    onStdout: chunk => {
      process.stdout.write(chunk);
      watch(chunk);
    },
    onStderr: chunk => {
      process.stderr.write(chunk);
      watch(chunk);
    },
  });
  if (!(await loggedInEmail(home))) {
    process.stderr.write(`agyp: ${name} is still not logged in (agy gave up after 60 seconds, or the code was wrong). Run agyp login ${name} again.\n`);
    return r.code || 1;
  }
  process.stdout.write(`\n${name} is logged in as ${await loggedInEmail(home)}.\n`);
  return 0;
}

async function usageOf(ctx: WindowsContext, name: string): Promise<UsageRow> {
  const r = await runAgy(ctx, name, ['usage', '--json'], { stdio: ['ignore', 'pipe', 'pipe'] }).catch(() => null);
  return { name, quota: r && r.code === 0 ? parseUsage(r.stdout) : null };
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
  process.stdout.write('NAME'.padEnd(12) + 'ACCOUNT'.padEnd(34) + 'JOBS\n');
  for (const h of homes) {
    const email = h.loggedIn ? ((await loggedInEmail(ctx.iso.homeDir(h.name))) ?? 'yes') : 'not logged in';
    const jobs = (await ctx.jobs.running(h.name)).length;
    process.stdout.write(h.name.padEnd(12) + email.padEnd(34) + jobs + '\n');
  }
}

/** `agyp remove <name> --yes` on Windows: the container, its ACEs on the granted folders, then the profile. */
export async function winRemove(ctx: WindowsContext, name: string): Promise<void> {
  await removeContainer(ctx, name);
  await ctx.iso.remove(name);
}

/**
 * Windows checks for one profile: the container exists, it holds the grants, the token is there (or there is a backup
 * to restore it from), and no run of agy outside the container ever used this HOME (its log would show the keyring
 * answering, which would also have deleted the token file; see README).
 */
export async function winDiagnose(ctx: WindowsContext, name: string): Promise<string[]> {
  const issues: string[] = [];
  const container = containerName(name);
  const home = ctx.iso.homeDir(name);
  const found = await helperCall(['find', container]);
  if (found.code !== 0) {
    issues.push(`container ${container} does not exist (it is created by the next agyp exec ${name})`);
    return issues;
  }
  const agy = findAgy();
  const wants = [
    ...(agy ? [`rx=${agyInstallDir(agy)}`] : []),
    `f=${home}`,
    ...(existsSync(nugetPackagesDir(ctx.realHome)) ? [`m=${nugetPackagesDir(ctx.realHome)}`] : []),
  ];
  const check = await helperCall(['check', container, ...wants]);
  if ((await helperCall(['winsta', container, 'check'])).stdout.startsWith('missing')) {
    issues.push(`container ${container} may not create desktops (agy's command tool fails with CreateDesktop: Access is denied; the next agyp exec grants it again)`);
  }
  for (const line of check.stdout.split(/\r?\n/)) {
    if (line.startsWith('missing ')) issues.push(`container ${container} has no access to ${line.slice(8)}`);
  }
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
      issues.push(`${f}: agy ran with this HOME outside the container and used the Windows credential store (it can delete this profile's token file)`);
    }
  }
  return issues;
}
