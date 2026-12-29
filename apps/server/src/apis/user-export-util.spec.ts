import { afterEach, describe, expect, it, vi } from 'vitest';
import { getDatabase } from '../core/database/database';

describe('buildUserExport', () => {
  afterEach(() => {
    vi.doUnmock('@shared/constants/api-const');
    vi.resetModules();
  });

  it.each(['seasons', 'episodes'])('refuses to omit legacy %s attached to a movie', async (data) => {
    const db = getDatabase();
    db.prepare("INSERT INTO users (username_hash, user_token_hash) VALUES ('user', 'token')").run();
    const { lastInsertRowid } = db
      .prepare(
        `INSERT INTO collection_items
       (username_hash, external_item_id, list_type, title, title_lower, year, description, image, content_hash)
       VALUES ('user', 'tt1234567', 'tracking', 'Movie', 'movie', '', '', '', 'hash')`
      )
      .run();
    const { buildUserExport } = await import('./user-export-util');
    expect(buildUserExport(db, 'user')).toMatchObject({ trackingData: {} });
    if (data === 'seasons') {
      db.prepare('INSERT INTO series_tracking_seasons (item_id, season, episodes) VALUES (?, 1, 2)').run(
        lastInsertRowid
      );
    } else {
      db.prepare('INSERT INTO series_completed_episodes (item_id, season, episode) VALUES (?, 1, 1)').run(
        lastInsertRowid
      );
    }
    expect(buildUserExport(db, 'user')).toBe(409);
    const table = data === 'seasons' ? 'series_tracking_seasons' : 'series_completed_episodes';
    expect(db.prepare(`SELECT item_id FROM ${table}`).pluck().all()).toEqual([lastInsertRowid]);
  });

  it('refuses a legacy config that would fail the restore field limits', async () => {
    const db = getDatabase();
    db.prepare("INSERT INTO users (username_hash, user_token_hash) VALUES ('user', 'token')").run();
    db.prepare(
      `INSERT INTO tag_configs (username_hash, tag, color, use_for_image_border, use_for_text_color, use_for_image_badge, weight)
       VALUES ('user', '#legacy', ?, 0, 0, 0, 1)`
    ).run('x'.repeat(65));
    const { buildUserExport } = await import('./user-export-util');
    expect(buildUserExport(db, 'user')).toBe(413);
  });

  it('counts the response envelope and the exact UTF-8 bytes of the normalized export', async () => {
    const db = getDatabase();
    db.prepare("INSERT INTO users (username_hash, user_token_hash) VALUES ('user', 'token')").run();
    db.prepare(
      `INSERT INTO tag_configs (username_hash, tag, use_for_image_border, use_for_text_color, use_for_image_badge, weight)
       VALUES ('user', '📺', 0, 0, 0, 1)`
    ).run();
    let limit = Infinity;
    vi.doMock('@shared/constants/api-const', async (importOriginal) => ({
      ...(await importOriginal<typeof import('@shared/constants/api-const')>()),
      get MAX_API_BODY_BYTES() {
        return limit;
      },
    }));
    const { buildUserExport } = await import('./user-export-util');
    const data = buildUserExport(db, 'user');
    expect(data).toMatchObject({ tagManagement: [{ tag: '📺' }] });
    limit = Buffer.byteLength(JSON.stringify({ data }));
    expect(buildUserExport(db, 'user')).toEqual(data);
    limit--;
    expect(buildUserExport(db, 'user')).toBe(413);
  });
});
