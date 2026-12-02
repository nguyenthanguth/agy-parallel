import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Server } from 'node:http';
import { tokenPath } from '../../core/TokenGuard.js';
import type { Quota } from '../../core/Usage.js';
import { WindowsContext } from '../../windows/runner.js';
import { createAppServer, loginCommandLine, newToken, type AppDeps } from '../server.js';

const QUOTA: Quota = { weekly: 0.8, fiveHour: 0.5, weeklyReset: '2030-01-01T00:00:00Z', fiveHourReset: null };

let root: string;
let ctx: WindowsContext;
let server: Server;
let port: number;
let token: string;
let logins: string[];
let removed: string[];
let usageAsked: string[];

async function startWith(windows: boolean): Promise<void> {
  const deps: AppDeps = {
    ctx,
    windows,
    usage: async name => {
      usageAsked.push(name);
      return QUOTA;
    },
    openLogin: name => void logins.push(name),
    remove: async name => {
      removed.push(name);
      await ctx.iso.remove(name);
    },
  };
  server = createAppServer(deps, token);
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  port = (server.address() as AddressInfo).port;
}

async function profile(name: string, email?: string): Promise<void> {
  const home = await ctx.iso.prepareWindows(name);
  if (email) {
    await writeFile(tokenPath(home), JSON.stringify({ token: { refresh_token: 'r' }, id_token_email: email }));
  }
}

interface Res {
  status: number;
  body: string;
  json: () => Record<string, unknown>;
  headers: Record<string, unknown>;
}

function call(
  method: string,
  path: string,
  o: { token?: string | null; host?: string; body?: unknown } = {},
): Promise<Res> {
  const headers: Record<string, string> = { Host: o.host ?? `127.0.0.1:${port}` };
  if (o.token !== null) headers['X-Agyp-Token'] = o.token ?? token;
  const data = o.body === undefined ? undefined : JSON.stringify(o.body);
  if (data) headers['Content-Type'] = 'application/json';
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, method, path, headers }, res => {
      let body = '';
      res.on('data', d => (body += d));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body, headers: res.headers, json: () => JSON.parse(body) }));
    });
    req.on('error', reject);
    req.end(data);
  });
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'agyp-app-'));
  await mkdir(join(root, 'real'));
  ctx = new WindowsContext(join(root, '.agy-parallel'), join(root, 'real'));
  token = newToken();
  logins = [];
  removed = [];
  usageAsked = [];
  await startWith(true);
});
afterEach(async () => {
  await new Promise(r => server.close(r));
  await rm(root, { recursive: true, force: true });
});

describe('agyp app server: security', () => {
  it('rejects an API call without the token or with a wrong one', async () => {
    expect((await call('GET', '/api/list', { token: null })).status).toBe(403);
    expect((await call('GET', '/api/list', { token: 'x'.repeat(48) })).status).toBe(403);
    expect((await call('POST', '/api/login', { token: null, body: { name: 'acc2' } })).status).toBe(403);
    expect(logins).toEqual([]);
  });

  it('rejects a Host other than 127.0.0.1 or localhost on its port, even with the token', async () => {
    expect((await call('GET', '/api/list', { host: 'evil.example:' + port })).status).toBe(403);
    expect((await call('GET', '/api/list', { host: '127.0.0.1:1' })).status).toBe(403);
    expect((await call('GET', '/', { host: 'evil.example' })).status).toBe(403);
    expect((await call('GET', '/api/list', { host: `localhost:${port}` })).status).toBe(200);
  });

  it('takes actions by POST only, and reads by GET only', async () => {
    await profile('acc2');
    expect((await call('GET', '/api/login?name=acc2')).status).toBe(405);
    expect((await call('GET', '/api/remove?name=acc2&confirm=acc2')).status).toBe(405);
    expect((await call('POST', '/api/list', { body: {} })).status).toBe(405);
    expect(logins).toEqual([]);
    expect(removed).toEqual([]);
  });

  it('serves the page without the token and sends no CORS header', async () => {
    const r = await call('GET', '/?t=abc', { token: null });
    expect(r.status).toBe(200);
    expect(r.body).toContain('X-Agyp-Token');
    const opts = await call('OPTIONS', '/api/list');
    expect(opts.status).toBe(405);
    expect(Object.keys(opts.headers).filter(h => h.startsWith('access-control'))).toEqual([]);
  });

  it('answers 404 for an unknown path', async () => {
    expect((await call('GET', '/api/token')).status).toBe(404);
  });
});

describe('agyp app server: routes', () => {
  it('lists profiles with the account e-mail and running jobs, never the token', async () => {
    await profile('acc2', 'two@example.com');
    await profile('acc3');
    await ctx.jobs.register('acc2', root);
    const r = await call('GET', '/api/list');
    expect(r.status).toBe(200);
    expect(r.json()).toEqual({
      windows: true,
      profiles: [
        { name: 'acc2', loggedIn: true, email: 'two@example.com', jobs: 1 },
        { name: 'acc3', loggedIn: false, email: null, jobs: 0 },
      ],
    });
    expect(r.body).not.toContain('refresh_token');
  });

  it('gives the quota of a logged-in profile and runs nothing for one that is not', async () => {
    await profile('acc2', 'two@example.com');
    await profile('acc3');
    expect((await call('GET', '/api/usage?name=acc2')).json()).toEqual({ name: 'acc2', quota: QUOTA });
    expect((await call('GET', '/api/usage?name=acc3')).json()).toEqual({ name: 'acc3', quota: null });
    expect(usageAsked).toEqual(['acc2']);
    expect((await call('GET', '/api/usage?name=nope')).status).toBe(404);
    expect((await call('GET', '/api/usage?name=..%2Fx')).status).toBe(400);
  });

  it('opens a login only for a valid name', async () => {
    for (const bad of ['', 'bad name', '-x', 'a&calc', 'a"b', 'x'.repeat(33), 42]) {
      expect((await call('POST', '/api/login', { body: { name: bad } })).status).toBe(400);
    }
    expect((await call('POST', '/api/login', { body: 'acc2' })).status).toBe(400);
    expect(logins).toEqual([]);
    const r = await call('POST', '/api/login', { body: { name: 'new_acc-1' } });
    expect(r.status).toBe(200);
    expect(logins).toEqual(['new_acc-1']);
  });

  it('removes a profile only when the name is typed again', async () => {
    await profile('acc2');
    const wrong = await call('POST', '/api/remove', { body: { name: 'acc2', confirm: 'acc' } });
    expect(wrong.status).toBe(400);
    expect((await call('POST', '/api/remove', { body: { name: 'acc2' } })).status).toBe(400);
    expect(removed).toEqual([]);
    const ok = await call('POST', '/api/remove', { body: { name: 'acc2', confirm: 'acc2' } });
    expect(ok.status).toBe(200);
    expect(removed).toEqual(['acc2']);
    expect(await ctx.iso.exists('acc2')).toBe(false);
  });

  it('refuses to remove a profile with a running job, or one that is not there', async () => {
    await profile('acc2');
    await ctx.jobs.register('acc2', root);
    const r = await call('POST', '/api/remove', { body: { name: 'acc2', confirm: 'acc2' } });
    expect(r.status).toBe(409);
    expect(r.json().error).toMatch(/job/);
    expect((await call('POST', '/api/remove', { body: { name: 'gone', confirm: 'gone' } })).status).toBe(404);
    expect(removed).toEqual([]);
  });

  it('off Windows lists profiles but refuses usage and login, as the CLI does', async () => {
    await new Promise(r => server.close(r));
    await startWith(false);
    await profile('acc2', 'two@example.com');
    expect((await call('GET', '/api/list')).json().windows).toBe(false);
    expect((await call('GET', '/api/usage?name=acc2')).status).toBe(400);
    expect((await call('POST', '/api/login', { body: { name: 'acc2' } })).status).toBe(400);
    expect(usageAsked).toEqual([]);
    expect(logins).toEqual([]);
  });
});

describe('loginCommandLine()', () => {
  it('starts agyp login in a new console window that stays open', () => {
    expect(loginCommandLine('C:\\Program Files\\nodejs\\node.exe', 'C:\\npm\\agyp\\dist\\cli\\index.js', 'acc2')).toBe(
      '/d /c start "agyp login acc2" cmd.exe /d /k ""C:\\Program Files\\nodejs\\node.exe" "C:\\npm\\agyp\\dist\\cli\\index.js" login acc2"',
    );
  });

  it('refuses a bad name or a path cmd.exe would read as a command', () => {
    expect(() => loginCommandLine('node.exe', 'cli.js', 'a&calc')).toThrow();
    expect(() => loginCommandLine('C:\\a&b\\node.exe', 'cli.js', 'acc2')).toThrow();
    expect(() => loginCommandLine('node.exe', 'C:\\%PATH%\\cli.js', 'acc2')).toThrow();
  });
});
