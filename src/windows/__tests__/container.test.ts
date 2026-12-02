import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  agyInstallDir,
  buildCommandLine,
  buildWindowsEnv,
  containerName,
  gitCommonDir,
  nugetPackagesDir,
  quoteArg,
} from '../container.js';

describe('containerName()', () => {
  it('names the AppContainer after the profile', () => {
    expect(containerName('acc2')).toBe('agyp.acc2');
  });
});

describe('quoteArg() and buildCommandLine()', () => {
  it('leaves a plain argument alone', () => {
    expect(quoteArg('usage')).toBe('usage');
    expect(quoteArg('--json')).toBe('--json');
    expect(quoteArg('C:\\Users\\me\\agy.exe')).toBe('C:\\Users\\me\\agy.exe');
  });

  it('quotes an argument with spaces and an empty one', () => {
    expect(quoteArg('Create file x.txt')).toBe('"Create file x.txt"');
    expect(quoteArg('')).toBe('""');
  });

  it('escapes a quote with a backslash', () => {
    expect(quoteArg('say "hi"')).toBe('"say \\"hi\\""');
  });

  it('doubles backslashes in front of a quote and at the end of a quoted argument', () => {
    expect(quoteArg('a\\"b')).toBe('"a\\\\\\"b"');
    expect(quoteArg('C:\\my dir\\')).toBe('"C:\\my dir\\\\"');
  });

  it('joins the program and its arguments', () => {
    expect(buildCommandLine('C:\\Program Files\\agy\\agy.exe', ['-p', "Create 'x.txt'", '--dangerously-skip-permissions'])).toBe(
      '"C:\\Program Files\\agy\\agy.exe" -p "Create \'x.txt\'" --dangerously-skip-permissions',
    );
  });
});

describe('buildWindowsEnv()', () => {
  const o = { home: 'C:\\Users\\me\\.agy-parallel\\homes\\acc2', realHome: 'C:\\Users\\me', profile: 'acc2' };

  it('points every default write location at the profile home', () => {
    const env = buildWindowsEnv({ PATH: 'C:\\Windows' }, o);
    expect(env.HOME).toBe(o.home);
    expect(env.USERPROFILE).toBe(o.home);
    expect(env.APPDATA).toBe(`${o.home}\\AppData\\Roaming`);
    expect(env.LOCALAPPDATA).toBe(`${o.home}\\AppData\\Local`);
    expect(env.TEMP).toBe(`${o.home}\\tmp`);
    expect(env.TMP).toBe(`${o.home}\\tmp`);
    expect(env.DOTNET_CLI_HOME).toBe(o.home);
    expect(env.PATH).toBe('C:\\Windows');
  });

  it('shares the real NuGet package cache, or the one the caller set', () => {
    expect(buildWindowsEnv({}, o).NUGET_PACKAGES).toBe('C:\\Users\\me\\.nuget\\packages');
    expect(buildWindowsEnv({ NUGET_PACKAGES: 'D:\\pkgs' }, o).NUGET_PACKAGES).toBe('D:\\pkgs');
    expect(nugetPackagesDir('C:\\Users\\me')).toBe('C:\\Users\\me\\.nuget\\packages');
  });

  it('keeps the login in a file and the updater off, and says which profile it is', () => {
    const env = buildWindowsEnv({}, o);
    expect(env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE).toBe('1');
    expect(env.AGY_CLI_DISABLE_AUTO_UPDATE).toBe('1');
    expect(env.AGY_PARALLEL_PROFILE).toBe('acc2');
    expect(env.AGY_PARALLEL_REAL_HOME).toBe('C:\\Users\\me');
  });

  it('does not touch the environment it was given', () => {
    const base = { PATH: 'x' };
    buildWindowsEnv(base, o);
    expect(base).toEqual({ PATH: 'x' });
  });
});

describe('agyInstallDir()', () => {
  it('is the folder above bin when agy sits in ...\\agy\\bin', () => {
    expect(agyInstallDir('C:\\Users\\me\\AppData\\Local\\agy\\bin\\agy.exe')).toBe('C:\\Users\\me\\AppData\\Local\\agy');
  });

  it('is the folder of the exe otherwise', () => {
    expect(agyInstallDir('C:\\tools\\agy.exe')).toBe('C:\\tools');
  });
});

describe('gitCommonDir()', () => {
  let root: string;
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'agyp-git-'));
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it('finds the main .git of a worktree through its commondir file', async () => {
    const main = join(root, 'main', '.git');
    const gitdir = join(main, 'worktrees', 'wt1');
    await mkdir(gitdir, { recursive: true });
    await writeFile(join(gitdir, 'commondir'), '../..\n');
    const wt = join(root, 'wt1');
    await mkdir(wt);
    await writeFile(join(wt, '.git'), `gitdir: ${gitdir}\n`);
    expect(await gitCommonDir(wt)).toBe(main);
  });

  it('is null for a plain clone and for a folder that is not git', async () => {
    await mkdir(join(root, 'clone', '.git'), { recursive: true });
    expect(await gitCommonDir(join(root, 'clone'))).toBeNull();
    expect(await gitCommonDir(root)).toBeNull();
  });
});
