import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import type { AddressInfo } from 'node:net';
import { createAppServer, loginCommandLine, newToken } from '../app/server.js';
import { handleError } from '../utils/cli-helpers.js';
import { WindowsContext } from '../windows/runner.js';
import { usageOf, winRemove } from './windows.js';

function openInBrowser(url: string): void {
  const [cmd, args] =
    process.platform === 'win32' ? ['explorer.exe', [url]] : [process.platform === 'darwin' ? 'open' : 'xdg-open', [url]];
  spawn(cmd, args, { stdio: 'ignore', detached: true }).on('error', () => {}).unref();
}

function openLogin(name: string): void {
  const cli = fileURLToPath(new URL('../cli/index.js', import.meta.url));
  spawn('cmd.exe', [loginCommandLine(process.execPath, cli, name)], {
    stdio: 'ignore',
    detached: true,
    windowsVerbatimArguments: true,
  })
    .on('error', () => {})
    .unref();
}

/** `agyp app [--port N] [--no-open]`: the profiles page on 127.0.0.1 until Ctrl+C. */
export async function appCommand(opts: { port?: string; open?: boolean }): Promise<void> {
  try {
    const port = opts.port === undefined ? 0 : Number(opts.port);
    if (opts.port !== undefined && !(Number.isInteger(port) && port >= 1 && port <= 65535)) {
      process.stderr.write(`agyp: --port needs a number from 1 to 65535, not ${opts.port}\n`);
      process.exitCode = 1;
      return;
    }
    const ctx = new WindowsContext();
    const windows = process.platform === 'win32';
    const token = newToken();
    const server = createAppServer(
      {
        ctx,
        windows,
        usage: async name => (await usageOf(ctx, name)).quota,
        openLogin,
        remove: name => (windows ? winRemove(ctx, name) : ctx.iso.remove(name)),
      },
      token,
    );
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, '127.0.0.1', resolve);
    });
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/?t=${token}`;
    process.stdout.write(`agyp app: ${url}\nPress Ctrl+C to stop.\n`);
    if (opts.open !== false) openInBrowser(url);
  } catch (err) {
    handleError(err);
  }
}
