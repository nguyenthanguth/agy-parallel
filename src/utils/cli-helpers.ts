import { AgyParallelError } from './errors.js';

export function handleError(err: unknown): never {
  if (err instanceof AgyParallelError) {
    process.stderr.write(`agyp: ${err.message}\n`);
    process.exit(err.exitCode);
  }
  if (err instanceof Error) {
    process.stderr.write(`agyp: unexpected error: ${err.message}\n`);
  } else {
    process.stderr.write(`agyp: unknown error\n`);
  }
  process.exit(1);
}
