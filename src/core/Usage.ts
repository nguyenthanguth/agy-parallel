import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

/** Quota of one model group of an account, as fractions 0..1 (null when agy did not report it). */
export interface Quota {
  weekly: number | null;
  fiveHour: number | null;
  /** ISO time the weekly quota fully refreshes, null when unused (agy reports 1970-01-01 then). */
  weeklyReset: string | null;
  fiveHourReset: string | null;
}

interface UsageJson {
  command?: {
    data?: {
      groups?: {
        name?: string;
        buckets?: { window?: string; remaining_fraction?: number; reset_time?: string }[];
      }[];
    };
  };
}

const realTime = (t: string | undefined): string | null =>
  t && !t.startsWith('1970-') && !Number.isNaN(Date.parse(t)) ? t : null;

/**
 * The quota of the Gemini group from the output of `agy usage --json`; the other group (Claude and GPT) is ignored
 * because it is the Gemini quota the agents spend. Null when the output is not usage JSON (not logged in, an error).
 */
export function parseUsage(json: string): Quota | null {
  let data: UsageJson;
  try {
    data = JSON.parse(json) as UsageJson;
  } catch {
    return null;
  }
  const groups = data.command?.data?.groups ?? [];
  const group = groups.find(g => g.name?.startsWith('Gemini')) ?? groups[0];
  if (!group) return null;
  const q: Quota = { weekly: null, fiveHour: null, weeklyReset: null, fiveHourReset: null };
  for (const b of group.buckets ?? []) {
    if (b.window === 'weekly') {
      q.weekly = b.remaining_fraction ?? null;
      q.weeklyReset = realTime(b.reset_time);
    } else if (b.window === '5h') {
      q.fiveHour = b.remaining_fraction ?? null;
      q.fiveHourReset = realTime(b.reset_time);
    }
  }
  return q;
}

export interface UsageRow {
  name: string;
  /** null when the profile is not logged in or agy gave no usage. */
  quota: Quota | null;
  /** Why there is no quota, when agy said: printed after the table. */
  note?: string;
  /** The model the profile uses (see `profileModel`); left out, the column shows "-". */
  model?: string;
}

/**
 * The model a profile uses, from its agy folder (`<home>/.gemini/antigravity-cli`): the one chosen with /model
 * (settings.json "model"), else the one its last run asked for (`model="..."` in its newest log that names one, marked
 * "(last run)"), else "agy default".
 */
export async function profileModel(cliDir: string): Promise<string> {
  try {
    const chosen = (JSON.parse(await readFile(join(cliDir, 'settings.json'), 'utf8')) as { model?: unknown }).model;
    if (typeof chosen === 'string' && chosen.trim()) return chosen.trim();
  } catch {
    // no settings, or not JSON: fall through to the logs
  }
  const logDir = join(cliDir, 'log');
  const logs = (await readdir(logDir).catch(() => [] as string[])).filter(f => f.endsWith('.log')).sort().reverse();
  for (const f of logs.slice(0, 50)) {
    const text = await readFile(join(logDir, f), 'utf8').catch(() => '');
    const used = [...text.matchAll(/model="([^"]+)"/g)].pop()?.[1];
    if (used) return `${used} (last run)`;
  }
  return 'agy default';
}

/**
 * Why `agy usage` gave no quota, in one line, from what agy wrote. An account Google has not cleared for Antigravity
 * ("Eligibility check failed") gets agy's verification link (a new one each run), to open in a browser signed in as
 * that account; anything else is agy's own first line.
 */
export function usageProblem(output: string): string | undefined {
  if (/not eligible|eligibility check failed/i.test(output)) {
    const link = /https:\/\/accounts\.google\.com\/\S+/.exec(output)?.[0];
    const verify = link
      ? `open this link in a browser signed in as this account, verify, then run agyp usage again:\n  ${link}`
      : 'run `agyp login <name>` and open the verification link agy shows';
    return `Google has not cleared this account for Antigravity yet (agy: "not eligible for Antigravity"); ${verify}`;
  }
  const first = output
    .split(/\r?\n/)
    .map(l => l.trim())
    .find(l => l.length > 0);
  return first ? first.replace(/^Error:\s*/i, '') : undefined;
}

const pct = (f: number | null): string => (f === null ? '-' : `${Math.round(f * 100)}%`);

function local(iso: string | null): string {
  if (!iso) return '-';
  const d = new Date(iso);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** The table `agyp usage` prints: profile, weekly %, 5-hour %, and when each refreshes (local time). */
export function formatUsageTable(rows: UsageRow[]): string {
  const header = ['PROFILE', 'WEEKLY', '5-HOUR', '5H RESETS', 'WEEKLY RESETS', 'MODEL'];
  const body = rows.map(r => [
    r.name,
    pct(r.quota?.weekly ?? null),
    pct(r.quota?.fiveHour ?? null),
    local(r.quota?.fiveHourReset ?? null),
    local(r.quota?.weeklyReset ?? null),
    r.model ?? '-',
  ]);
  const widths = header.map((h, i) => Math.max(h.length, ...body.map(r => r[i].length)));
  const table = [header, ...body].map(r => r.map((c, i) => c.padEnd(widths[i])).join('  ').trimEnd()).join('\n') + '\n';
  const notes = rows.filter(r => !r.quota && r.note).map(r => `${r.name}: ${r.note!.replace('<name>', r.name)}\n`);
  return notes.length ? table + '\n' + notes.join('') : table;
}

export interface PickCandidate {
  name: string;
  loggedIn: boolean;
  running: boolean;
  quota: Quota | null;
}

/**
 * The profile to give the next job: logged in, no job running, with the most 5-hour quota left. Ties go to the profile
 * with more weekly quota left, then to the smaller name. Null when no profile qualifies.
 */
export function pickProfile(candidates: PickCandidate[]): string | null {
  const free = candidates.filter(c => c.loggedIn && !c.running && c.quota?.fiveHour != null);
  free.sort(
    (a, b) =>
      (b.quota!.fiveHour! - a.quota!.fiveHour!) ||
      ((b.quota!.weekly ?? -1) - (a.quota!.weekly ?? -1)) ||
      (a.name < b.name ? -1 : a.name > b.name ? 1 : 0),
  );
  return free[0]?.name ?? null;
}
