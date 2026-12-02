import { describe, it, expect } from 'vitest';
import { assertProfileEnv, buildWindowsEnv, nugetPackagesDir } from '../env.js';

describe('buildWindowsEnv()', () => {
  const o = { home: 'C:\\Users\\me\\.agy-parallel\\homes\\acc2', realHome: 'C:\\Users\\me', profile: 'acc2' };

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

  it('moves only HOME and USERPROFILE and leaves the rest of the environment yours', () => {
    const base = { PATH: 'C:\\Windows', APPDATA: 'C:\\Users\\me\\AppData\\Roaming', TEMP: 'C:\\Temp' };
    const env = buildWindowsEnv(base, o);
    expect(env.HOME).toBe(o.home);
    expect(env.USERPROFILE).toBe(o.home);
    expect(env.PATH).toBe('C:\\Windows');
    expect(env.APPDATA).toBe(base.APPDATA);
    expect(env.TEMP).toBe('C:\\Temp');
    expect(env.LOCALAPPDATA).toBeUndefined();
    expect(env.DOTNET_CLI_HOME).toBeUndefined();
  });

  it('does not touch the environment it was given', () => {
    const base = { PATH: 'x' };
    buildWindowsEnv(base, o);
    expect(base).toEqual({ PATH: 'x' });
  });
});

describe('assertProfileEnv()', () => {
  const home = 'C:\\Users\\me\\.agy-parallel\\homes\\acc2';
  const good = buildWindowsEnv({}, { home, realHome: 'C:\\Users\\me', profile: 'acc2' });

  it('accepts the environment buildWindowsEnv makes', () => {
    expect(() => assertProfileEnv(good, home, 'acc2')).not.toThrow();
  });

  it('refuses to start without the force-file variable, whatever HOME says', () => {
    const { AGY_CLI_FORCE_FILE_TOKEN_STORAGE: _drop, ...rest } = good;
    expect(() => assertProfileEnv(rest, home, 'acc2')).toThrow(/AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1/);
    expect(() => assertProfileEnv({ ...good, AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '0' }, home, 'acc2')).toThrow(/Refusing/);
  });

  it('refuses a HOME or USERPROFILE that is not the profile', () => {
    expect(() => assertProfileEnv({ ...good, HOME: 'C:\\Users\\me' }, home, 'acc2')).toThrow(/HOME=/);
    expect(() => assertProfileEnv({ ...good, USERPROFILE: 'C:\\Users\\me' }, home, 'acc2')).toThrow(/USERPROFILE=/);
  });
});
