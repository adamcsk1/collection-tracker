import { describe, expect, it } from 'vitest';
import { trackerHash } from '../../../test/mocks/tracker-hash-mock';
import { insertTrackingItem } from '../../../test/mocks/tracking-item-mock';
import { getDatabase } from '../database/database';
import { deleteTrackingSeasonsByExternalId } from '../database/repositories/tracking-season-repository';
import { checkCollectionItemExists } from './collection-item-exists-util';

describe('checkCollectionItemExists', () => {
  const identity = { externalIdentitySource: 'imdb', externalIdentityId: 'tt-series' };

  it('returns the current tracker revision through an alias, including after an empty clear', () => {
    insertTrackingItem();
    const lookup = { ...identity, listType: 'tracking' };
    const original = trackerHash();
    expect(checkCollectionItemExists('user', identity)).toEqual({ exists: false });
    expect(checkCollectionItemExists('user', lookup)).toEqual({ exists: true, hash: original });

    deleteTrackingSeasonsByExternalId(getDatabase(), 'user', 'omdb', 'tt-series');
    expect(trackerHash()).not.toBe(original);
    expect(checkCollectionItemExists('user', lookup)).toEqual({ exists: true, hash: trackerHash() });
  });

  it('rejects both primary and alias IDs that exceed the routing limit after normalization', () => {
    const id = 'İ'.repeat(257);
    expect(checkCollectionItemExists('user', { ...identity, externalIdentityId: id })).toBe(400);
    expect(checkCollectionItemExists('user', { ...identity, externalIds: [{ source: 'imdb', id }] })).toBe(400);
  });
});
