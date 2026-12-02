import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { containerName, prepareContainer } from '../container.js';
import { ensureHelper, helperCall } from '../helper.js';

// Runs the real helper and a real AppContainer. Off unless AGYP_IT=1 on Windows; it needs no login and no agy: the
// program run inside the container is cmd.exe.
const enabled = process.platform === 'win32' && process.env.AGYP_IT === '1';

describe.skipIf(!enabled)('AppContainer integration (AGYP_IT=1, Windows)', () => {
  const profile = `it${process.pid}`;
  const container = containerName(profile);
  let root: string;
  let work: string;
  let helper: string;

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'agyp-it-'));
    work = join(root, 'work');
    await mkdir(work);
    helper = await ensureHelper();
    await prepareContainer(profile, [{ mode: 'f', path: work }]);
  });

  afterAll(async () => {
    await helperCall(['revoke', container, work]);
    await helperCall(['winsta', container, 'revoke']);
    await helperCall(['delete', container]);
    await rm(root, { recursive: true, force: true });
  });

  const run = (cmd: string, cwd = work) =>
    spawnSync(helper, ['run', container, cwd, `C:\\Windows\\System32\\cmd.exe /c "${cmd}"`], { encoding: 'utf8' });

  it('creates the container and finds it', async () => {
    expect((await helperCall(['find', container])).code).toBe(0);
    expect((await helperCall(['find', 'agyp.does-not-exist'])).code).toBe(1);
  });

  it('grants are idempotent and checkable', async () => {
    expect((await helperCall(['grant', container, `f=${work}`])).stdout).toMatch(/^present /);
    expect((await helperCall(['check', container, `f=${work}`])).stdout).toMatch(/^present /);
    expect((await helperCall(['check', container, `f=${root}`])).stdout).toMatch(/^missing /);
  });

  it('returns the exit code of the program in the container', () => {
    expect(run('exit 7').status).toBe(7);
  });

  it('passes the output through', () => {
    expect(run('echo hello').stdout).toMatch(/hello/);
  });

  it('lets the container write in a granted folder and not outside it', () => {
    expect(run('echo x > granted.txt').status).toBe(0);
    expect(run(`echo x > ${join(root, 'outside.txt')}`).stdout + run(`echo x > ${join(root, 'outside.txt')}`).stderr).toMatch(
      /denied/i,
    );
  });

  it('runs in the folder it was given, under a drive letter that is released afterwards', () => {
    const out = run('cd').stdout.trim();
    expect(out).toMatch(/^[A-Z]:\\$/);
    expect(spawnSync('cmd.exe', ['/c', 'subst'], { encoding: 'utf8' }).stdout).not.toContain(work);
  });

  it('has no access to the Windows credential store', () => {
    const r = spawnSync(
      helper,
      ['run', container, work, 'C:\\Windows\\System32\\cmd.exe /c "cmdkey /list"'],
      { encoding: 'utf8' },
    );
    expect(r.stdout).not.toContain('gemini:antigravity');
  });
});
