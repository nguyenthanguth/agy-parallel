import { randomBytes, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { HOME_NAME_RE } from '../core/IsolatedHome.js';
import { loggedInEmail } from '../core/TokenGuard.js';
import type { Quota } from '../core/Usage.js';
import type { WindowsContext } from '../windows/runner.js';

/** What the page's server does with the profiles; `agyp app` gives the real ones, the tests stubs. */
export interface AppDeps {
  ctx: WindowsContext;
  /** Quota left of a logged-in profile (runs agy), null when agy gave none. */
  usage: (name: string) => Promise<Quota | null>;
  /** Open a new console window that runs `agyp login <name>`. */
  openLogin: (name: string) => void;
  /** Delete the profile, as `agyp remove <name> --yes` does. */
  remove: (name: string) => Promise<void>;
  /** False off Windows: usage and login are Windows-only, as in the CLI. */
  windows: boolean;
}

export interface ProfileInfo {
  name: string;
  loggedIn: boolean;
  /** The account e-mail from the token file (never the token), null when not logged in or unknown. */
  email: string | null;
  jobs: number;
}

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

let pageCache: string | null = null;
const page = (): string => (pageCache ??= readFileSync(new URL('./page.html', import.meta.url), 'utf8'));

function send(res: ServerResponse, status: number, type: string, body: string): void {
  res.writeHead(status, {
    'Content-Type': type,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'X-Frame-Options': 'DENY',
    'Content-Security-Policy':
      "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'",
  });
  res.end(body);
}

const json = (res: ServerResponse, status: number, data: unknown): void =>
  send(res, status, 'application/json; charset=utf-8', JSON.stringify(data));

function tokenOk(given: string | string[] | undefined, token: string): boolean {
  if (typeof given !== 'string') return false;
  const a = Buffer.from(given);
  const b = Buffer.from(token);
  return a.length === b.length && timingSafeEqual(a, b);
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  let body = '';
  for await (const chunk of req) {
    body += chunk;
    if (body.length > 4096) throw new HttpError(413, 'The request is too large.');
  }
  try {
    const v = JSON.parse(body) as unknown;
    if (v && typeof v === 'object' && !Array.isArray(v)) return v as Record<string, unknown>;
  } catch {
    // fall through
  }
  throw new HttpError(400, 'The request body is not a JSON object.');
}

function profileName(v: unknown): string {
  if (typeof v !== 'string' || !HOME_NAME_RE.test(v)) {
    throw new HttpError(400, 'A profile name is letters, digits, - and _, up to 32, starting with a letter or digit.');
  }
  return v;
}

async function listProfiles(ctx: WindowsContext): Promise<ProfileInfo[]> {
  const out: ProfileInfo[] = [];
  for (const h of await ctx.iso.list()) {
    const email = h.loggedIn ? await loggedInEmail(ctx.iso.homeDir(h.name)) : null;
    out.push({ name: h.name, loggedIn: h.loggedIn, email, jobs: (await ctx.jobs.running(h.name)).length });
  }
  return out;
}

async function existing(ctx: WindowsContext, v: unknown): Promise<string> {
  const name = profileName(v);
  if (!(await ctx.iso.exists(name))) throw new HttpError(404, `There is no profile ${name}.`);
  return name;
}

const ROUTES: Record<string, 'GET' | 'POST'> = {
  '/': 'GET',
  '/api/list': 'GET',
  '/api/usage': 'GET',
  '/api/login': 'POST',
  '/api/remove': 'POST',
};

async function route(d: AppDeps, req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
  const windowsOnly = (what: string): void => {
    if (!d.windows) throw new HttpError(400, `${what} works on Windows only, as agyp ${what.toLowerCase()} does.`);
  };
  switch (url.pathname) {
    case '/':
      return send(res, 200, 'text/html; charset=utf-8', page());
    case '/api/list':
      return json(res, 200, { profiles: await listProfiles(d.ctx), windows: d.windows });
    case '/api/usage': {
      windowsOnly('Usage');
      const name = await existing(d.ctx, url.searchParams.get('name'));
      const loggedIn = (await d.ctx.iso.list()).some(h => h.name === name && h.loggedIn);
      return json(res, 200, { name, quota: loggedIn ? await d.usage(name) : null });
    }
    case '/api/login': {
      windowsOnly('Login');
      const name = profileName((await readJson(req)).name);
      d.openLogin(name);
      return json(res, 200, { ok: true, name });
    }
    case '/api/remove': {
      const body = await readJson(req);
      const name = await existing(d.ctx, body.name);
      if (body.confirm !== name) throw new HttpError(400, `Type the name ${name} again to remove it.`);
      const jobs = (await d.ctx.jobs.running(name)).length;
      if (jobs > 0) throw new HttpError(409, `${name} has ${jobs} job(s) running; remove it when they are done.`);
      await d.remove(name);
      return json(res, 200, { ok: true, name });
    }
  }
}

/**
 * The server behind `agyp app`: the page at `/` and a small JSON API under `/api`. It answers only requests whose Host
 * is 127.0.0.1:<port> or localhost:<port> (a DNS-rebinding page gets 403), and every API call must carry the run's
 * token in the X-Agyp-Token header. Actions are POST only. No CORS headers are sent.
 */
export function createAppServer(d: AppDeps, token: string): Server {
  const server = createServer((req, res) => {
    const port = (server.address() as AddressInfo).port;
    const host = req.headers.host ?? '';
    if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) return json(res, 403, { error: 'Wrong host.' });
    const url = new URL(req.url ?? '/', `http://127.0.0.1:${port}`);
    const method = ROUTES[url.pathname];
    if (!method) return json(res, 404, { error: 'Not found.' });
    if (req.method !== method) {
      res.setHeader('Allow', method);
      return json(res, 405, { error: `Use ${method}.` });
    }
    if (url.pathname !== '/' && !tokenOk(req.headers['x-agyp-token'], token)) {
      return json(res, 403, { error: 'Missing or wrong token. Open the address agyp app printed.' });
    }
    route(d, req, res, url).catch((err: unknown) => {
      if (err instanceof HttpError) return json(res, err.status, { error: err.message });
      json(res, 500, { error: err instanceof Error ? err.message : 'Unexpected error.' });
    });
  });
  return server;
}

/** A new token for one run of `agyp app`. */
export const newToken = (): string => randomBytes(24).toString('hex');

/**
 * The command line (for cmd.exe, verbatim) that opens a new console window running `agyp login <name>` and keeps it
 * open afterwards so its last message can be read. The name must already be valid; paths with a quote or a cmd.exe
 * special character are refused rather than escaped.
 */
export function loginCommandLine(node: string, cli: string, name: string): string {
  if (!HOME_NAME_RE.test(name)) throw new Error(`Invalid profile name: ${name}`);
  for (const p of [node, cli]) {
    if (/["%^&|<>]/.test(p)) throw new Error(`Cannot start a console for a path with special characters: ${p}`);
  }
  return `/d /c start "agyp login ${name}" cmd.exe /d /k ""${node}" "${cli}" login ${name}"`;
}
