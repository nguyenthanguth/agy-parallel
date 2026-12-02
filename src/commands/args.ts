export interface ExecArgs {
  /** The folder agy works in (`--dir`). */
  dir?: string;
  /** Everything else, for agy as it is. */
  agyArgs: string[];
}

/**
 * Split the arguments after the profile name into agyp's own (`--dir <path>`, `--dir=<path>`) and agy's.
 * They may stand anywhere; a lone `--` ends agyp's options and everything after it goes to agy.
 */
export function parseExecArgs(args: string[]): ExecArgs {
  const out: ExecArgs = { agyArgs: [] };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--') {
      out.agyArgs.push(...args.slice(i + 1));
      break;
    }
    const eq = /^--dir=(.*)$/.exec(a);
    if (!eq && a !== '--dir') {
      out.agyArgs.push(a);
      continue;
    }
    const value = eq ? eq[1] : args[++i];
    if (value === undefined || value === '') throw new Error('--dir needs a folder');
    out.dir = value;
  }
  return out;
}
