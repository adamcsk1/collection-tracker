import { getDatabase } from '../../src/core/database/database';
import { findCollectionItemByExternalId } from '../../src/core/database/repositories/collection';
import { getApiItemHash } from '../../src/core/database/repositories/collection/collection-mapper';

export const trackerHash = (itemId = 'tt-series', owner = 'user', provider = 'omdb'): string =>
  getApiItemHash(findCollectionItemByExternalId(getDatabase(), owner, provider, itemId, 'tracking')!);
