import { describe, expect, it } from 'vitest';
import { getDatabase } from '../database';
import { findTagManagement, replaceTagManagement } from './tag-management-repository';

describe('replaceTagManagement', () => {
  it('rolls back both the deletion and partial inserts when a later insert fails', () => {
    const db = getDatabase();
    db.prepare('INSERT INTO users (username_hash, user_token_hash) VALUES (?, ?)').run('user', 'token');
    const original = {
      tag: '#original',
      color: null,
      useForImageBorder: false,
      useForTextColor: false,
      useForImageBadge: false,
      weight: 1.5,
    };
    replaceTagManagement(db, 'user', [original]);
    const replacement = { ...original, tag: '#new' };
    expect(() => replaceTagManagement(db, 'user', [replacement, replacement])).toThrow('UNIQUE constraint failed');
    expect(findTagManagement(db, 'user')).toEqual([original]);
  });
});
