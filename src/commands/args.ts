export interface ExecArgs {
  /** The folder agy works in and may write to (`--dir`). */
  dir?: string;
  /** Run in the AppContainer (`--sandbox`) instead of as a plain process. */
  sandbox: boolean;
  /** More folders the container may write to (`--grant`, repeatable; with `--sandbox`). */
  grants: string[];
  /** Everything else, for agy as it is. */
  agyArgs: string[];
}

/**
 * Split the arguments after the profile name into agyp's own (`--sandbox`, `--dir <path>`, `--dir=<path>`, `--grant <path>`) and agy's.
 * They may stand anywhere; a lone `--` ends agyp's options and everything after it goes to agy.
 */
export function parseExecArgs(args: string[]): ExecArgs {
  const out: ExecArgs = { sandbox: false, grants: [], agyArgs: [] };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--') {
      out.agyArgs.push(...args.slice(i + 1));
      break;
    }
    if (a === '--sandbox') {
      out.sandbox = true;
      continue;
    }
    const eq = /^--(dir|grant)=(.*)$/.exec(a);
    const flag = eq ? eq[1] : a === '--dir' ? 'dir' : a === '--grant' ? 'grant' : null;
    if (!flag) {
      out.agyArgs.push(a);
      continue;
    }
    const value = eq ? eq[2] : args[++i];
    if (value === undefined || value === '') throw new Error(`--${flag} needs a folder`);
    if (flag === 'dir') out.dir = value;
    else out.grants.push(value);
  }
  return out;
}
