import { mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

/** True when a process with this pid exists (EPERM means it exists but is not ours). */
export function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/**
 * Which profiles have a job running. Each job is a file `<dataDir>/running/<profile>/<pid>` named after the pid of the
 * agyp process that runs it, so several jobs on one profile do not collide and a job that died without cleaning up is
 * recognised by its pid no longer existing.
 */
export class RunningJobs {
  constructor(
    private dataDir: string,
    private alive: (pid: number) => boolean = pidAlive,
  ) {}

  private dir(profile: string): string {
    return join(this.dataDir, 'running', profile);
  }

  /** Record a job of this process on the profile; the returned function removes the record. */
  async register(profile: string, workDir: string, pid: number = process.pid): Promise<() => Promise<void>> {
    const file = join(this.dir(profile), String(pid));
    await mkdir(this.dir(profile), { recursive: true });
    await writeFile(file, JSON.stringify({ pid, workDir, startedAt: new Date().toISOString() }), 'utf8');
    return () => rm(file, { force: true });
  }

  /** Pids of the live jobs on the profile; the files of dead ones are deleted on the way. */
  async running(profile: string): Promise<number[]> {
    let names: string[];
    try {
      names = await readdir(this.dir(profile));
    } catch {
      return [];
    }
    const live: number[] = [];
    for (const n of names) {
      const pid = Number(n);
      if (!Number.isInteger(pid) || pid <= 0) continue;
      if (this.alive(pid)) live.push(pid);
      else await rm(join(this.dir(profile), n), { force: true });
    }
    return live.sort((a, b) => a - b);
  }

  /** Delete every record of the profile (used when the profile is removed). */
  async clear(profile: string): Promise<void> {
    await rm(this.dir(profile), { recursive: true, force: true });
  }
}
