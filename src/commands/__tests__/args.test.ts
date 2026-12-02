import { describe, it, expect } from 'vitest';
import { parseExecArgs } from '../args.js';

describe('parseExecArgs()', () => {
  it('passes agy arguments through untouched', () => {
    expect(parseExecArgs(['-p', 'Create x.txt', '--dangerously-skip-permissions'])).toEqual({
      sandbox: false,
      grants: [],
      agyArgs: ['-p', 'Create x.txt', '--dangerously-skip-permissions'],
    });
  });

  it('takes --dir before, between and after agy arguments', () => {
    expect(parseExecArgs(['--dir', 'D:\\wt1', '-p', 'x']).dir).toBe('D:\\wt1');
    expect(parseExecArgs(['-p', 'x', '--dir', 'D:\\wt1']).agyArgs).toEqual(['-p', 'x']);
    expect(parseExecArgs(['--dir=D:\\wt1', 'usage']).dir).toBe('D:\\wt1');
  });

  it('collects every --grant', () => {
    expect(parseExecArgs(['--grant', 'D:\\a', '-p', 'x', '--grant=D:\\b']).grants).toEqual(['D:\\a', 'D:\\b']);
  });

  it('hands everything after a lone -- to agy, even a --dir', () => {
    expect(parseExecArgs(['--dir', 'D:\\wt1', '--', '--dir', 'x'])).toEqual({
      dir: 'D:\\wt1',
      sandbox: false,
      grants: [],
      agyArgs: ['--dir', 'x'],
    });
  });

  it('takes --sandbox anywhere and does not pass it to agy', () => {
    expect(parseExecArgs(['--sandbox', '-p', 'x'])).toMatchObject({ sandbox: true, agyArgs: ['-p', 'x'] });
    expect(parseExecArgs(['-p', 'x', '--sandbox']).sandbox).toBe(true);
    expect(parseExecArgs(['--', '--sandbox']).agyArgs).toEqual(['--sandbox']);
  });

  it('refuses --dir without a folder', () => {
    expect(() => parseExecArgs(['--dir'])).toThrow(/--dir needs a folder/);
    expect(() => parseExecArgs(['--grant='])).toThrow(/--grant needs a folder/);
  });
});
