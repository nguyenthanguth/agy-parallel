import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtemp, mkdir, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TokenGuard, loggedInEmail, tokenPath } from '../TokenGuard.js';

let root: string;
let home: string;
let guard: TokenGuard;

const token = (refresh = 'r1', email = 'a@example.com') =>
  JSON.stringify({ token: { access_token: 'x', refresh_token: refresh, expiry: '2026-12-03T00:00:00Z' }, id_token_email: email });

async function putToken(text: string, mtime?: Date) {
  await mkdir(join(home, '.gemini', 'antigravity-cli'), { recursive: true });
  await writeFile(tokenPath(home), text);
  if (mtime) await utimes(tokenPath(home), mtime, mtime);
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'agyp-token-'));
  home = join(root, 'homes', 'acc2');
  guard = new TokenGuard(join(root, 'state'));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('loggedInEmail()', () => {
  it('reads the account from the token file, and is null without a usable token', async () => {
    expect(await loggedInEmail(home)).toBeNull();
    await putToken('not json');
    expect(await loggedInEmail(home)).toBeNull();
    await putToken(token('r1', 'me@example.com'));
    expect(await loggedInEmail(home)).toBe('me@example.com');
  });
});

describe('TokenGuard.backup()', () => {
  it('copies a usable token', async () => {
    await putToken(token());
    expect(await guard.backup('acc2', home)).toBe(true);
    expect(await readFile(guard.backupPath('acc2'), 'utf8')).toBe(token());
  });

  it('copies nothing when the token file is missing, empty or has no refresh token', async () => {
    expect(await guard.backup('acc2', home)).toBe(false);
    await putToken('');
    expect(await guard.backup('acc2', home)).toBe(false);
    await putToken(JSON.stringify({ token: { access_token: 'x' } }));
    expect(await guard.backup('acc2', home)).toBe(false);
    expect(existsSync(guard.backupPath('acc2'))).toBe(false);
  });

  it('does not copy again when the backup is already newer than the file, and does when the file is newer', async () => {
    await putToken(token('r1'), new Date('2026-12-02T10:00:00Z'));
    expect(await guard.backup('acc2', home)).toBe(true);
    expect(await guard.backup('acc2', home)).toBe(false);
    await putToken(token('r2'), new Date(Date.now() + 60_000));
    expect(await guard.backup('acc2', home)).toBe(true);
    expect(await readFile(guard.backupPath('acc2'), 'utf8')).toBe(token('r2'));
  });
});

describe('TokenGuard.restoreIfMissing()', () => {
  it('puts the backup back when the token file has vanished', async () => {
    await putToken(token());
    await guard.backup('acc2', home);
    await rm(tokenPath(home));
    expect(await guard.restoreIfMissing('acc2', home)).toBe(true);
    expect(await readFile(tokenPath(home), 'utf8')).toBe(token());
  });

  it('never overwrites a token file that is there', async () => {
    await putToken(token('r1'));
    await guard.backup('acc2', home);
    await putToken(token('r2'));
    expect(await guard.restoreIfMissing('acc2', home)).toBe(false);
    expect(await readFile(tokenPath(home), 'utf8')).toBe(token('r2'));
  });

  it('does nothing without a usable backup', async () => {
    expect(await guard.restoreIfMissing('acc2', home)).toBe(false);
    await mkdir(join(root, 'state', 'acc2'), { recursive: true });
    await writeFile(guard.backupPath('acc2'), 'garbage');
    expect(await guard.restoreIfMissing('acc2', home)).toBe(false);
    expect(existsSync(tokenPath(home))).toBe(false);
  });
});
