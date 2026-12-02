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
  const header = ['PROFILE', 'WEEKLY', '5-HOUR', '5H RESETS', 'WEEKLY RESETS'];
  const body = rows.map(r => [
    r.name,
    pct(r.quota?.weekly ?? null),
    pct(r.quota?.fiveHour ?? null),
    local(r.quota?.fiveHourReset ?? null),
    local(r.quota?.weeklyReset ?? null),
  ]);
  const widths = header.map((h, i) => Math.max(h.length, ...body.map(r => r[i].length)));
  return [header, ...body].map(r => r.map((c, i) => c.padEnd(widths[i])).join('  ').trimEnd()).join('\n') + '\n';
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
