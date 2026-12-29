import { MAX_COLLECTION_MATCHED_ITEM_IDENTITIES } from '@shared/constants/collection-matched-items-api-const';
import { describe, expect, it } from 'vitest';
import { buildApp } from '../../test/mocks/build-app-mock';
import { mockResponse } from '../../test/mocks/response-mock';
import { insertLibraryShare } from '../../test/mocks/share-mock';
import { getDatabase } from '../core/database/database';
import { getUserShareCode } from '../core/database/repositories/user-repository';
import { register } from './collection-items-exists-by-identities-api';

const lookup = async (body: unknown, query = {}) => {
  const response = mockResponse();
  const { app, handlerPromise } = buildApp({ usernameHash: 'viewer', body, query }, response);
  register(app);
  await handlerPromise();
  return response;
};

const identity = { externalIdentitySource: 'omdb', externalIdentityId: 'catalog/1' };

describe('collection-items-exists-by-identities-api', () => {
  it('resolves aliases only in the requested readable owner and list', async () => {
    const database = getDatabase();
    database.exec(`
      INSERT INTO users (username_hash, user_token_hash) VALUES ('viewer', 'one'), ('owner', 'two');
      INSERT INTO collection_items
        (username_hash, external_provider, external_item_id, canonical_item_id, title, title_lower, year, description, image, content_hash)
      VALUES ('owner', 'omdb', 'catalog/2', 'omdb:catalog/2', 'Movie', 'movie', '', '', '', 'owner-hash');
      INSERT INTO external_item_identities (username_hash, canonical_item_id, external_provider, external_item_id)
      VALUES ('owner', 'omdb:catalog/2', 'omdb', 'catalog/alias');
    `);
    const body = {
      ...identity,
      externalIds: [
        { source: 'imdb', id: 'tt1234567' },
        { source: 'omdb', id: 'catalog/alias' },
      ],
      ownerShareCode: getUserShareCode('owner'),
    };
    expect((await lookup(body)).code).toHaveBeenCalledWith(403);
    insertLibraryShare(database, 'owner', 'viewer');
    const missing = Array.from(
      { length: MAX_COLLECTION_MATCHED_ITEM_IDENTITIES - body.externalIds.length },
      (_, index) => ({
        source: 'omdb',
        id: `missing/${index}`,
      })
    );
    const match = await lookup({ ...body, externalIds: [...missing, ...body.externalIds] });
    expect(match.send).toHaveBeenCalledWith({ exists: true, hash: 'owner-hash' });
    expect((await lookup({ ...body, listType: 'tracking' })).code).toHaveBeenCalledWith(403);
    expect((await lookup({ ...body, ownerShareCode: 'missing' })).code).toHaveBeenCalledWith(404);
    expect((await lookup({ ...body, ownerShareCode: undefined })).send).toHaveBeenCalledWith({ exists: false });
  });

  it.each([
    null,
    [],
    {},
    { ...identity, externalIds: '[]' },
    { ...identity, externalIds: [null] },
    { ...identity, externalIds: [{ source: 'omdb', id: 'a/../b' }] },
    { ...identity, externalIds: [{ source: 'omdb', id: 'x'.repeat(513) }] },
    { ...identity, externalIds: Array(MAX_COLLECTION_MATCHED_ITEM_IDENTITIES + 1).fill({ source: 'omdb', id: 'x' }) },
    { ...identity, listType: 'unknown' },
    { ...identity, ownerShareCode: ['owner'] },
    { ...identity, targetOwnerShareCode: 'owner' },
  ])('rejects invalid lookup data (case %$)', async (body) => {
    expect((await lookup(body)).code).toHaveBeenCalledWith(400);
  });

  it('does not silently ignore scope in the query string', async () => {
    expect((await lookup(identity, { ownerShareCode: 'owner' })).code).toHaveBeenCalledWith(400);
  });
});
