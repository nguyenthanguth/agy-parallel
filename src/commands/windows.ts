import { existsSync } from 'node:fs';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { spawn, spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { loggedInEmail, tokenPath } from '../core/TokenGuard.js';
import { formatUsageTable, parseUsage, pickProfile, type PickCandidate, type UsageRow } from '../core/Usage.js';
import { AgyParallelError } from '../utils/errors.js';
import { agyInstallDir, containerName, findAgy, nugetPackagesDir } from '../windows/container.js';
import { helperCall } from '../windows/helper.js';
import { removeContainer, runAgy, WindowsContext } from '../windows/runner.js';
import { parseExecArgs } from './args.js';

const URL_RE = /https:\/\/accounts\.google\.com\/\S+/;

/**
 * `agyp exec <name> [--sandbox] [--dir <path>] [agy args...]` on Windows: agy here in this terminal, as a plain process
 * with the profile's HOME, or with --sandbox inside the profile's AppContainer.
 */
export async function winExec(ctx: WindowsContext, name: string, rest: string[]): Promise<number> {
  const a = parseExecArgs(rest);
  const r = await runAgy(ctx, name, a.agyArgs, { dir: a.dir, grants: a.grants, sandbox: a.sandbox, stdio: 'inherit', track: true });
  return r.code;
}

/** Open a URL in the default browser (rundll32 takes the URL as one argument, no shell). */
function openBrowser(url: string): void {
  spawn('rundll32', ['url.dll,FileProtocolHandler', url], { detached: true, stdio: 'ignore' }).unref();
}

/**
 * `agyp login <name> [--sandbox]`. Plain mode starts agy's own interactive screen, which opens the sign-in page in the
 * browser itself, shows the URL in case it cannot, and has no time limit. In the AppContainer agy cannot open a browser,
 * so it is started in print mode, which prints the sign-in URL and waits 60 seconds for the authorization code pasted
 * into this terminal; the URL is copied to HOMElogin-url.txt and opened in the default browser from here.
 */
export async function winLogin(ctx: WindowsContext, name: string, sandbox = false): Promise<number> {
  const home = await ctx.iso.prepareWindows(name, sandbox);
  const email = await loggedInEmail(home);
  if (email) {
    process.stdout.write(`${name} is already logged in as ${email}. To sign in as another account: agyp remove ${name} --yes, then agyp login ${name}.
`);
    return 0;
  }
  if (!sandbox) {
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
    sandbox: true,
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

/** `agyp remove <name> --yes` on Windows: the container, its ACEs on the granted folders, then the profile. */
export async function winRemove(ctx: WindowsContext, name: string): Promise<void> {
  await removeContainer(ctx, name);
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
 * Windows checks for one profile: the token is there (or there is a backup to restore it from), no run of agy outside
 * agyp ever used this HOME without the force-file variable (its log would show the keyring answering, which would also
 * have deleted the token file; see README), and, when the profile was ever run with --sandbox, that its container
 * exists and holds its grants.
 */
export async function winDiagnose(ctx: WindowsContext, name: string): Promise<string[]> {
  const issues: string[] = [];
  const container = containerName(name);
  const home = ctx.iso.homeDir(name);
  // No helper (no csc.exe) means no container was ever made here.
  const found = await helperCall(['find', container]).catch(() => ({ code: 1, stdout: '', stderr: '' }));
  if (found.code === 0) {
    const agy = findAgy();
    const wants = [
      ...(agy ? [`rx=${agyInstallDir(agy)}`] : []),
      `f=${home}`,
      ...(existsSync(nugetPackagesDir(ctx.realHome)) ? [`m=${nugetPackagesDir(ctx.realHome)}`] : []),
    ];
    const check = await helperCall(['check', container, ...wants]);
    if ((await helperCall(['winsta', container, 'check'])).stdout.startsWith('missing')) {
      issues.push(`container ${container} may not create desktops (the next --sandbox run grants it again)`);
    }
    for (const line of check.stdout.split(/\r?\n/)) {
      if (line.startsWith('missing ')) issues.push(`container ${container} has no access to ${line.slice(8)}`);
    }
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
      issues.push(`${f}: agy ran with this HOME without AGY_CLI_FORCE_FILE_TOKEN_STORAGE and used the Windows credential store (it can delete this profile's token file)`);
    }
  }
  return issues;
}
