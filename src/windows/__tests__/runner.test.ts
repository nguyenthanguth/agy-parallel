import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { copyFileSync, existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { runAgy, WindowsContext } from '../runner.js';

// The mode switch of runAgy. A copy of node.exe named agy.exe stands in for agy: it prints what it was started with.
describe.skipIf(process.platform !== 'win32')('runAgy() modes', () => {
  let root: string;
  let ctx: WindowsContext;
  let work: string;
  let oldPath: string | undefined;

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'agyp-runner-'));
    const bin = join(root, 'bin');
    work = join(root, 'work');
    await mkdir(bin);
    await mkdir(work);
    copyFileSync(process.execPath, join(bin, 'agy.exe'));
    ctx = new WindowsContext(join(root, '.agy-parallel'), join(root, 'real'));
    oldPath = process.env.PATH;
    process.env.PATH = bin + delimiter + oldPath;
  });
  afterAll(async () => {
    process.env.PATH = oldPath;
    await rm(root, { recursive: true, force: true });
  });

  const show = "console.log([process.env.HOME, process.env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE, process.env.TEMP, process.cwd()].join('|'))";

  it('runs a plain process with the profile HOME, the force-file variable and your own TEMP, in --dir', async () => {
    const r = await runAgy(ctx, 'acc2', ['-e', show], { dir: work, stdio: ['ignore', 'pipe', 'pipe'] });
    expect(r.code).toBe(0);
    const [home, force, temp, cwd] = r.stdout.trim().split('|');
    expect(home).toBe(ctx.iso.homeDir('acc2'));
    expect(force).toBe('1');
    expect(temp).toBe(process.env.TEMP);
    expect(cwd.toLowerCase()).toBe(work.toLowerCase());
  });

  it('passes the exit code of agy on', async () => {
    const r = await runAgy(ctx, 'acc2', ['-e', 'process.exit(7)'], { stdio: ['ignore', 'pipe', 'pipe'] });
    expect(r.code).toBe(7);
  });

  it('makes no container folders and records no grants in plain mode', async () => {
    await runAgy(ctx, 'plain1', ['-e', '0'], { stdio: ['ignore', 'pipe', 'pipe'] });
    expect(existsSync(join(ctx.iso.homeDir('plain1'), 'tmp'))).toBe(false);
    expect(existsSync(join(ctx.iso.homeDir('plain1'), 'AppData'))).toBe(false);
    expect(existsSync(ctx.grantLog('plain1'))).toBe(false);
  });

  it('refuses --grant without --sandbox', async () => {
    await expect(
      runAgy(ctx, 'acc2', ['-e', '0'], { grants: [work], stdio: ['ignore', 'pipe', 'pipe'] }),
    ).rejects.toThrow(/--sandbox/);
  });

  it('refuses a folder that is not there', async () => {
    await expect(
      runAgy(ctx, 'acc2', ['-e', '0'], { dir: join(root, 'nope'), stdio: ['ignore', 'pipe', 'pipe'] }),
    ).rejects.toThrow(/does not exist/);
  });
});
