import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));

/** The compiled helper, next to the compiled sources: dist/native/agyp-ac.exe. */
export const helperExePath = (): string => join(here, '..', 'native', 'agyp-ac.exe');

/** The helper's C# source, in the package: native/agyp-ac.cs. */
export const helperSourcePath = (): string => join(here, '..', '..', 'native', 'agyp-ac.cs');

/** csc.exe of .NET Framework 4, which ships with Windows (64-bit first), or null where it is not there. */
export function findCsc(env: NodeJS.ProcessEnv = process.env): string | null {
  const windir = env.WINDIR ?? env.SystemRoot ?? 'C:\\Windows';
  for (const fw of ['Framework64', 'Framework']) {
    const csc = join(windir, 'Microsoft.NET', fw, 'v4.0.30319', 'csc.exe');
    if (existsSync(csc)) return csc;
  }
  return null;
}

/** Compile native/agyp-ac.cs into dist/native/agyp-ac.exe. Called by `npm run build`, and on first use if the exe is missing. */
export async function compileHelper(): Promise<string> {
  const csc = findCsc();
  if (!csc) throw new Error('csc.exe (.NET Framework 4, part of Windows) was not found, so the helper cannot be built');
  const out = helperExePath();
  await mkdir(dirname(out), { recursive: true });
  const r = spawnSync(csc, ['-nologo', '-target:exe', '-platform:x64', '-optimize+', `-out:${out}`, helperSourcePath()], {
    encoding: 'utf8',
  });
  if (r.status !== 0) throw new Error(`building the helper failed:\n${r.stdout}${r.stderr}`);
  return out;
}

/** The helper's path, compiling it first when it has not been built yet. */
export async function ensureHelper(): Promise<string> {
  const exe = helperExePath();
  return existsSync(exe) ? exe : compileHelper();
}

/** Run a helper command and collect its output (sid, delete, grant, revoke). */
export async function helperCall(args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  const exe = await ensureHelper();
  return new Promise((resolve, reject) => {
    const child = spawn(exe, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', d => (stdout += d));
    child.stderr.on('data', d => (stderr += d));
    child.on('error', reject);
    child.on('close', code => resolve({ code: code ?? 1, stdout, stderr }));
  });
}
