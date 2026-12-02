import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtemp, mkdir, readFile, rm, writeFile, lstat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { IsolatedHome } from '../IsolatedHome.js';

let root: string;
let realHome: string;
let iso: IsolatedHome;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'agyp-win-'));
  realHome = join(root, 'home');
  await mkdir(realHome, { recursive: true });
  iso = new IsolatedHome(join(root, '.agy-parallel'), realHome);
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('IsolatedHome.buildEnv() for win32', () => {
  it('builds the container environment and no D-Bus override', () => {
    const env = iso.buildEnv('acc2', { PATH: 'C:\\Windows' }, 'win32');
    expect(env.AGY_PARALLEL_PROFILE).toBe('acc2');
    expect(env.HOME).toBe(iso.homeDir('acc2'));
    expect(env.USERPROFILE).toBe(iso.homeDir('acc2'));
    expect(env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE).toBe('1');
    expect(env.DBUS_SESSION_BUS_ADDRESS).toBeUndefined();
  });
});

describe('IsolatedHome.prepareWindows()', () => {
  it('creates only the login folder by default, with no links to the real home', async () => {
    await writeFile(join(realHome, '.ssh'), 'not linked');
    const home = await iso.prepareWindows('acc2');
    expect((await lstat(join(home, '.gemini', 'antigravity-cli'))).isDirectory()).toBe(true);
    await expect(lstat(join(home, 'tmp'))).rejects.toThrow();
    await expect(lstat(join(home, '.ssh'))).rejects.toThrow();
  });

  it('with sandbox also creates the folders the container writes to', async () => {
    const home = await iso.prepareWindows('acc2', true);
    for (const d of [join('.gemini', 'antigravity-cli'), join('AppData', 'Roaming'), join('AppData', 'Local'), 'tmp']) {
      expect((await lstat(join(home, d))).isDirectory()).toBe(true);
    }
  });

  it('copies .gitconfig once and never overwrites the profile copy', async () => {
    await writeFile(join(realHome, '.gitconfig'), '[user]\n\tname = real\n');
    const home = await iso.prepareWindows('acc2');
    expect(await readFile(join(home, '.gitconfig'), 'utf8')).toBe('[user]\n\tname = real\n');
    await writeFile(join(home, '.gitconfig'), '[user]\n\tname = profile\n');
    await iso.prepareWindows('acc2');
    expect(await readFile(join(home, '.gitconfig'), 'utf8')).toBe('[user]\n\tname = profile\n');
  });

  it('works when the real home has no .gitconfig, and refuses a bad name', async () => {
    await expect(iso.prepareWindows('acc2')).resolves.toBe(iso.homeDir('acc2'));
    await expect(iso.prepareWindows('bad name')).rejects.toThrow();
  });
});
