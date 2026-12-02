import { copyFile, mkdir, readFile, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';

/** Where agy keeps the login of a profile when it cannot use the OS credential store. */
export const tokenPath = (home: string): string => join(home, '.gemini', 'antigravity-cli', 'antigravity-oauth-token');

interface TokenFile {
  token?: { refresh_token?: unknown };
  id_token_email?: unknown;
}

async function readToken(file: string): Promise<TokenFile | null> {
  try {
    const t = JSON.parse(await readFile(file, 'utf8')) as TokenFile;
    return typeof t?.token?.refresh_token === 'string' && t.token.refresh_token !== '' ? t : null;
  } catch {
    return null;
  }
}

/** The e-mail of the account a profile is logged in as, from its token file (never the token itself); null if none. */
export async function loggedInEmail(home: string): Promise<string | null> {
  const t = await readToken(tokenPath(home));
  return typeof t?.id_token_email === 'string' ? t.id_token_email : null;
}

/**
 * Keeps a copy of a profile's login token outside the folder agy can reach, because the token file of a profile has
 * been seen to vanish (see README, "The login file that vanished"). The copy is taken after a run when the file holds a
 * usable token (one with a refresh token, which is what lasts), and put back before a run when the file is missing.
 * The token is only copied; its contents are never read into a log or printed.
 */
export class TokenGuard {
  constructor(private stateDir: string) {}

  backupPath(profile: string): string {
    return join(this.stateDir, profile, 'token.bak');
  }

  /** Copy the token file to the backup when it is usable and newer than the backup. Returns true when it copied. */
  async backup(profile: string, home: string): Promise<boolean> {
    const file = tokenPath(home);
    if (!(await readToken(file))) return false;
    const [src, bak] = await Promise.all([stat(file), stat(this.backupPath(profile)).catch(() => null)]);
    if (bak && bak.mtimeMs >= src.mtimeMs) return false;
    await mkdir(dirname(this.backupPath(profile)), { recursive: true });
    await copyFile(file, this.backupPath(profile));
    return true;
  }

  /** Put the backup back when the token file is missing and the backup is usable. Returns true when it restored. */
  async restoreIfMissing(profile: string, home: string): Promise<boolean> {
    const file = tokenPath(home);
    if (await stat(file).then(() => true, () => false)) return false;
    if (!(await readToken(this.backupPath(profile)))) return false;
    await mkdir(dirname(file), { recursive: true });
    await copyFile(this.backupPath(profile), file);
    return true;
  }
}
