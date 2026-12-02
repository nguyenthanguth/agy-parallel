import { describe, it, expect } from 'vitest';
import { parseExecArgs } from '../args.js';

describe('parseExecArgs()', () => {
  it('passes agy arguments through untouched', () => {
    expect(parseExecArgs(['-p', 'Create x.txt', '--dangerously-skip-permissions'])).toEqual({
      agyArgs: ['-p', 'Create x.txt', '--dangerously-skip-permissions'],
    });
  });

  it('takes --dir before, between and after agy arguments', () => {
    expect(parseExecArgs(['--dir', 'D:\\wt1', '-p', 'x']).dir).toBe('D:\\wt1');
    expect(parseExecArgs(['-p', 'x', '--dir', 'D:\\wt1']).agyArgs).toEqual(['-p', 'x']);
    expect(parseExecArgs(['--dir=D:\\wt1', 'usage']).dir).toBe('D:\\wt1');
  });

  it('hands everything after a lone -- to agy, even a --dir', () => {
    expect(parseExecArgs(['--dir', 'D:\\wt1', '--', '--dir', 'x'])).toEqual({
      dir: 'D:\\wt1',
      agyArgs: ['--dir', 'x'],
    });
  });

  it('refuses --dir without a folder', () => {
    expect(() => parseExecArgs(['--dir'])).toThrow(/--dir needs a folder/);
    expect(() => parseExecArgs(['--dir='])).toThrow(/--dir needs a folder/);
  });
});
