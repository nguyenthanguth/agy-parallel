import { AgyParallelError } from './errors.js';

export function handleError(err: unknown): never {
  if (err instanceof AgyParallelError) {
    process.stderr.write(`agy-parallel: ${err.message}\n`);
    process.exit(err.exitCode);
  }
  if (err instanceof Error) {
    process.stderr.write(`agy-parallel: unexpected error: ${err.message}\n`);
  } else {
    process.stderr.write(`agy-parallel: unknown error\n`);
  }
  process.exit(1);
}
