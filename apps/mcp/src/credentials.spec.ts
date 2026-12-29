import { chmodSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { readToken, reserveTokenFile, sessionCookies } from './credentials';

describe('Tracker credentials', () => {
  it('reserves space before dispatch and replaces the placeholder with exactly the issued token', () => {
    const directory = mkdtempSync(join(tmpdir(), 'tracker-credentials-'));
    try {
      const destination = reserveTokenFile(directory, 'createAccessToken');
      if (!destination) throw new Error('Expected a private token file');
      const path = join(directory, destination.filename);
      try {
        expect(statSync(path).size).toBeGreaterThan(0);
        expect(readToken(path)).toBeUndefined();
        destination.save('issued');
      } finally {
        destination.close();
      }
      expect(statSync(path).size).toBe(6);
      expect(readToken(path)).toBe('issued');
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('keeps existing credentials intact and removes unused reservations', () => {
    const directory = mkdtempSync(join(tmpdir(), 'tracker-credentials-'));
    try {
      const original = join(directory, 'current.token');
      writeFileSync(original, 'original');
      const destination = reserveTokenFile(directory, 'changeUserToken');
      expect(destination).toBeDefined();
      destination?.close();
      expect(readdirSync(directory)).toEqual(['current.token']);
      expect(readToken(original)).toBe('original');
      writeFileSync(original, 'two\nlines');
      expect(readToken(original)).toBeUndefined();
      expect(reserveTokenFile(original, 'changeUserToken')).toBeUndefined();
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('accepts legacy word sequences only as single-line user tokens', () => {
    const directory = mkdtempSync(join(tmpdir(), 'tracker-credentials-'));
    try {
      const path = join(directory, 'login.token');
      writeFileSync(path, 'legacy test phrase\r\n');
      expect(readToken(path, 'user')).toBe('legacy test phrase');
      expect(readToken(path)).toBeUndefined();
      writeFileSync(path, 'legacy\ntest phrase');
      expect(readToken(path, 'user')).toBeUndefined();
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it.skipIf(process.platform === 'win32')('requires a private directory and writes owner-only files', () => {
    const directory = mkdtempSync(join(tmpdir(), 'tracker-credentials-'));
    try {
      chmodSync(directory, 0o755);
      expect(reserveTokenFile(directory, 'signUp')).toBeUndefined();
      chmodSync(directory, 0o700);
      const destination = reserveTokenFile(directory, 'signUp');
      if (!destination) throw new Error('Expected a private token file');
      destination.save('issued');
      destination.close();
      expect(statSync(join(directory, destination.filename)).mode & 0o777).toBe(0o600);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('rejects a partial session and ignores expired cookies', () => {
    const headers = new Headers({ 'set-cookie': 'CT.Token=; Max-Age=0' });
    expect(sessionCookies(headers, 'CT.RefreshToken=old')).toBeUndefined();
    expect(sessionCookies(new Headers({ 'set-cookie': 'CT.Token=new' }))).toBeUndefined();
  });
});
