import { describe, it, expect } from 'vitest';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { formatUsageTable, parseUsage, pickProfile, profileModel, usageProblem, type Quota } from '../Usage.js';

const usageJson = (gemini: [number, string][], other: [number, string][] = [[1, '1970-01-01T00:00:00Z']]) =>
  JSON.stringify({
    command: {
      name: 'usage',
      data: {
        groups: [
          {
            name: 'Gemini Models',
            buckets: [
              { window: 'weekly', remaining_fraction: gemini[0][0], reset_time: gemini[0][1] },
              { window: '5h', remaining_fraction: gemini[1][0], reset_time: gemini[1][1] },
            ],
          },
          {
            name: 'Claude and GPT models',
            buckets: [
              { window: 'weekly', remaining_fraction: other[0][0], reset_time: other[0][1] },
              { window: '5h', remaining_fraction: other[0][0], reset_time: other[0][1] },
            ],
          },
        ],
      },
    },
  });

const q = (fiveHour: number | null, weekly: number | null = 0.5): Quota => ({
  weekly,
  fiveHour,
  weeklyReset: null,
  fiveHourReset: null,
});

describe('parseUsage()', () => {
  it('reads the Gemini group, weekly and 5-hour', () => {
    const quota = parseUsage(usageJson([[0.4955, '2026-12-09T04:44:30Z'], [0.9799, '2026-12-02T21:21:31Z']]));
    expect(quota).toEqual({
      weekly: 0.4955,
      fiveHour: 0.9799,
      weeklyReset: '2026-12-09T04:44:30Z',
      fiveHourReset: '2026-12-02T21:21:31Z',
    });
  });

  it('treats the 1970 reset time of an unused group as no reset', () => {
    const quota = parseUsage(usageJson([[1, '1970-01-01T00:00:00Z'], [1, '1970-01-01T00:00:00Z']]));
    expect(quota?.weeklyReset).toBeNull();
    expect(quota?.fiveHourReset).toBeNull();
  });

  it('is null for output that is not usage JSON', () => {
    expect(parseUsage('Error: not logged in')).toBeNull();
    expect(parseUsage('{}')).toBeNull();
  });
});

describe('formatUsageTable()', () => {
  it('prints percentages rounded, and a dash where there is no quota', () => {
    const out = formatUsageTable([
      { name: 'acc2', quota: q(0.9799, 0.4955) },
      { name: 'acc3', quota: null },
    ]);
    const lines = out.trimEnd().split('\n');
    expect(lines[0]).toMatch(/^PROFILE\s+WEEKLY\s+5-HOUR\s+5H RESETS\s+WEEKLY RESETS\s+MODEL$/);
    expect(lines[1]).toMatch(/^acc2\s+50%\s+98%/);
    expect(lines[2]).toMatch(/^acc3\s+-\s+-\s+-\s+-\s+-$/);
  });

  it('prints why a profile has no quota after the table, with its name in the advice', () => {
    const out = formatUsageTable([
      { name: 'acc2', quota: q(0.9799, 0.4955) },
      { name: 'acc4', quota: null, note: usageProblem('Error: Eligibility check failed: Your current account is not eligible for Antigravity.') },
    ]);
    expect(out).toContain('\nacc4: Google has not cleared this account for Antigravity yet');
    expect(out).toContain('run `agyp login acc4`');
  });
});

describe('usageProblem()', () => {
  it("gives agy's whole verification link for an account Google has not cleared for Antigravity", () => {
    const link =
      'https://accounts.google.com/v3/signin/continue?plt=AKgn&continue=https://developers.google.com/x&sarp=1&flowName=GlifWebSignIn&authuser';
    const note = usageProblem(
      `Error: Eligibility check failed: Your current account is not eligible for Antigravity.\n\nPlease verify your account in your browser to continue:\n${link}\n`,
    );
    expect(note).toMatch(/^Google has not cleared this account/);
    expect(note).toContain(`\n  ${link}`);
  });

  it("gives agy's own first line otherwise, without its Error: prefix, and nothing for no output", () => {
    expect(usageProblem('\nError: Please sign in to view account usage.\nmore')).toBe('Please sign in to view account usage.');
    expect(usageProblem('  \n')).toBeUndefined();
  });
});

describe('pickProfile()', () => {
  const c = (name: string, quota: Quota | null, o: { loggedIn?: boolean; running?: boolean } = {}) => ({
    name,
    quota,
    loggedIn: o.loggedIn ?? true,
    running: o.running ?? false,
  });

  it('takes the idle profile with the most 5-hour quota left', () => {
    expect(pickProfile([c('a', q(0.4)), c('b', q(0.9)), c('c', q(0.6))])).toBe('b');
  });

  it('skips a profile with a job running, however much quota it has', () => {
    expect(pickProfile([c('a', q(0.4)), c('b', q(0.9), { running: true })])).toBe('a');
  });

  it('skips profiles that are not logged in or report no quota', () => {
    expect(pickProfile([c('a', null), c('b', q(0.9), { loggedIn: false }), c('c', q(null)), c('d', q(0.1))])).toBe('d');
  });

  it('breaks a tie by the weekly quota, then by the name', () => {
    expect(pickProfile([c('a', q(0.8, 0.2)), c('b', q(0.8, 0.7))])).toBe('b');
    expect(pickProfile([c('z', q(0.8, 0.5)), c('m', q(0.8, 0.5))])).toBe('m');
  });

  it('is null when nothing qualifies', () => {
    expect(pickProfile([])).toBeNull();
    expect(pickProfile([c('a', q(0.9), { running: true })])).toBeNull();
  });
});

describe('profileModel()', () => {
  it('gives the model chosen with /model, else the last run\'s from the newest log, else agy default', async () => {
    const cli = await mkdtemp(join(tmpdir(), 'agyp-model-'));
    try {
      expect(await profileModel(cli)).toBe('agy default');
      await mkdir(join(cli, 'log'));
      await writeFile(join(cli, 'log', 'cli-20261203_100000.log'), 'x model="gemini-4-neon-low" y');
      await writeFile(join(cli, 'log', 'cli-20261203_110000.log'), 'a model="gemini-4-neon-high" b model="gemini-4-carbon-high" c');
      expect(await profileModel(cli)).toBe('gemini-4-carbon-high (last run)');
      await writeFile(join(cli, 'settings.json'), '{}');
      expect(await profileModel(cli)).toBe('gemini-4-carbon-high (last run)');
      await writeFile(join(cli, 'settings.json'), '{ "model": "Gemini 4 Neon (High)" }');
      expect(await profileModel(cli)).toBe('Gemini 4 Neon (High)');
    } finally {
      await rm(cli, { recursive: true, force: true });
    }
  });

  it('shows the model column in the usage table', () => {
    const out = formatUsageTable([{ name: 'acc2', quota: q(0.5, 0.5), model: 'Gemini 4 Neon (High)' }]);
    expect(out.split('\n')[0]).toMatch(/WEEKLY RESETS\s+MODEL$/);
    expect(out.split('\n')[1]).toMatch(/Gemini 4 Neon \(High\)$/);
  });
});
