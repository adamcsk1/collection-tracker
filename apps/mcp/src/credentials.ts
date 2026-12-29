import { randomUUID } from 'node:crypto';
import {
  closeSync,
  fsyncSync,
  ftruncateSync,
  openSync,
  readFileSync,
  statSync,
  unlinkSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import { join } from 'node:path';
import type { SessionCookies, TokenFile } from './mcp-model';

export const readToken = (file: string | undefined, kind: 'access' | 'user' = 'access'): string | undefined => {
  if (!file) return;
  try {
    const token = readFileSync(file, 'utf8').trim();
    // Older user tokens are space-separated words; bearer tokens must not contain spaces.
    const format = kind === 'user' ? /^[ -~]+$/ : /^[!-~]+$/;
    return format.test(token) ? token : undefined;
  } catch {
    return;
  }
};

const cleanup = (action: () => void): void => {
  try {
    action();
  } catch {
    // Filesystem errors include private paths and must not replace the original tool result.
  }
};

export const reserveTokenFile = (directory: string | undefined, operation: string): TokenFile | undefined => {
  if (!directory) return;
  const filename = `${operation}-${randomUUID()}.token`;
  const path = join(directory, filename);
  let descriptor: number;
  try {
    const stats = statSync(directory);
    if (process.getuid && (stats.uid !== process.getuid() || (stats.mode & 0o077) !== 0)) return;
    descriptor = openSync(path, 'wx', 0o600);
  } catch {
    return;
  }
  let saved = false;
  const close = () => {
    cleanup(() => closeSync(descriptor));
    if (!saved) cleanup(() => unlinkSync(path));
  };
  try {
    // An empty file can still be created on a full disk. Allocate and flush space before issuing a token.
    writeFileSync(descriptor, Buffer.alloc(4096));
    fsyncSync(descriptor);
  } catch {
    close();
    return;
  }
  return {
    filename,
    save(token: string) {
      const length = Buffer.byteLength(token);
      if (writeSync(descriptor, token, 0) !== length) throw new Error('Incomplete token write.');
      ftruncateSync(descriptor, length);
      fsyncSync(descriptor);
      saved = true;
    },
    close,
  };
};

export const sessionCookies = (headers: Headers, refreshCookie?: string): SessionCookies | undefined => {
  const cookies = headers.getSetCookie().map((cookie) => cookie.split(';', 1)[0]);
  const access = cookies.find((cookie) => cookie.startsWith('CT.Token=') && cookie !== 'CT.Token=');
  const refresh =
    cookies.find((cookie) => cookie.startsWith('CT.RefreshToken=') && cookie !== 'CT.RefreshToken=') ?? refreshCookie;
  return access && refresh ? { access, refresh } : undefined;
};
