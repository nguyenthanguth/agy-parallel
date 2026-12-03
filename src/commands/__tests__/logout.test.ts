import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { tokenPath } from '../../core/TokenGuard.js';
import { WindowsContext } from '../../windows/runner.js';
import { winLogout } from '../windows.js';

let root: string;
let ctx: WindowsContext;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'agyp-logout-'));
  await mkdir(join(root, 'real'));
  ctx = new WindowsContext(join(root, '.agy-parallel'), join(root, 'real'));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

async function loggedIn(name: string): Promise<{ token: string; backup: string; history: string }> {
  const home = await ctx.iso.prepareWindows(name);
  const token = tokenPath(home);
  const backup = ctx.guard.backupPath(name);
  const history = join(home, '.gemini', 'antigravity-cli', 'conversations', 'one.pb');
  for (const f of [token, backup, history]) {
    await mkdir(dirname(f), { recursive: true });
    await writeFile(f, '{}');
  }
  return { token, backup, history };
}

describe('winLogout()', () => {
  it("deletes the login file and agyp's backup of it, so no later run puts it back, and keeps the history", async () => {
    const f = await loggedIn('acc2');
    expect(await winLogout(ctx, 'acc2')).toBe(true);
    expect(existsSync(f.token)).toBe(false);
    expect(existsSync(f.backup)).toBe(false);
    expect(await ctx.guard.restoreIfMissing('acc2', ctx.iso.homeDir('acc2'))).toBe(false);
    expect(existsSync(f.history)).toBe(true);
  });

  it('says false for a profile that was not logged in, and refuses a missing profile', async () => {
    await ctx.iso.prepareWindows('acc3');
    expect(await winLogout(ctx, 'acc3')).toBe(false);
    await expect(winLogout(ctx, 'nobody')).rejects.toThrow(/nobody/);
  });

  it('is refused while a job of the profile runs, and changes nothing', async () => {
    const f = await loggedIn('acc4');
    const release = await ctx.jobs.register('acc4', root);
    try {
      await expect(winLogout(ctx, 'acc4')).rejects.toThrow(/1 job/);
      expect(existsSync(f.token)).toBe(true);
      expect(existsSync(f.backup)).toBe(true);
    } finally {
      await release();
    }
  });
});
