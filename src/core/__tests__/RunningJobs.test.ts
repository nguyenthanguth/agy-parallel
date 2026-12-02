import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RunningJobs } from '../RunningJobs.js';

let dataDir: string;
beforeEach(async () => {
  dataDir = await mkdtemp(join(tmpdir(), 'agyp-jobs-'));
});
afterEach(async () => {
  await rm(dataDir, { recursive: true, force: true });
});

describe('RunningJobs', () => {
  it('has no jobs for a profile that never ran one', async () => {
    expect(await new RunningJobs(dataDir).running('acc2')).toEqual([]);
  });

  it('counts each registered job, sorted by pid, and forgets one when it is released', async () => {
    const jobs = new RunningJobs(dataDir, () => true);
    const releaseA = await jobs.register('acc2', 'D:\\wt1', 300);
    await jobs.register('acc2', 'D:\\wt2', 100);
    expect(await jobs.running('acc2')).toEqual([100, 300]);
    await releaseA();
    expect(await jobs.running('acc2')).toEqual([100]);
  });

  it('keeps profiles apart', async () => {
    const jobs = new RunningJobs(dataDir, () => true);
    await jobs.register('acc2', 'D:\\wt1', 100);
    expect(await jobs.running('acc3')).toEqual([]);
  });

  it('drops a job whose process is gone', async () => {
    const dead = new Set([100]);
    const jobs = new RunningJobs(dataDir, pid => !dead.has(pid));
    await jobs.register('acc2', 'D:\\wt1', 100);
    await jobs.register('acc2', 'D:\\wt2', 200);
    expect(await jobs.running('acc2')).toEqual([200]);
    dead.clear(); // the stale file is deleted, not just ignored
    expect(await jobs.running('acc2')).toEqual([200]);
  });

  it('knows this process is alive', async () => {
    const jobs = new RunningJobs(dataDir);
    await jobs.register('acc2', 'D:\\wt1');
    expect(await jobs.running('acc2')).toEqual([process.pid]);
  });

  it('clear() forgets every job of a profile', async () => {
    const jobs = new RunningJobs(dataDir, () => true);
    await jobs.register('acc2', 'D:\\wt1', 100);
    await jobs.clear('acc2');
    expect(await jobs.running('acc2')).toEqual([]);
  });
});
