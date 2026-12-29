import { isExternalItemIdentitySourceName } from '@shared/utils/external-metadata-provider-util';
import { normalizeBookId, normalizeMusicId, normalizeWorkId } from '@shared/utils/discovery-identity-util';
import {
  ExternalItemIdentityModel,
  ExternalItemIdentitySourceNameModel,
} from '@shared/models/external-metadata-provider-model';
import Database from 'better-sqlite3';
import { normalizeIsbn13 } from '../../utils/isbn-util';
import { CanonicalItemRank, ExternalIdentityRow } from './external-item-identity-model';

const IMDB_SHAPED_ID = /^tt\d+$/i;

const normalizeIdentitySource = (source: string): ExternalItemIdentitySourceNameModel | null => {
  const normalizedSource = source.trim().toLowerCase();
  return isExternalItemIdentitySourceName(normalizedSource) ? normalizedSource : null;
};

const normalizeIdentityId = (source: ExternalItemIdentitySourceNameModel, id: string): string => {
  const trimmedId = id.trim();
  if (source === 'imdb' || IMDB_SHAPED_ID.test(trimmedId)) return trimmedId.toLowerCase();
  if (source === 'isbn') return normalizeIsbn13(id) ?? '';
  if (source === 'openlibrary') return normalizeBookId(id) ?? '';
  if (source === 'musicbrainz') return normalizeMusicId(trimmedId) ?? trimmedId.toLowerCase();
  return trimmedId;
};

export const normalizeExternalIdentities = (
  identitySource: string,
  identityId: string,
  externalIds: Array<{ source: string; id: string }> = []
): ExternalItemIdentityModel[] => {
  const identities = new Map<string, ExternalItemIdentityModel>();
  const addIdentity = (source: unknown, id: unknown): void => {
    if (typeof source !== 'string' || typeof id !== 'string') return;
    const normalizedSource = normalizeIdentitySource(source);
    if (!normalizedSource) return;
    const normalizedId = normalizeIdentityId(normalizedSource, id);
    if (!normalizedSource || !normalizedId) return;
    identities.set(`${normalizedSource}\u0000${normalizedId}`, { source: normalizedSource, id: normalizedId });
  };

  addIdentity(identitySource, identityId);
  if (normalizeIdentitySource(identitySource) === 'openlibrary') addIdentity('isbn', identityId);
  if (IMDB_SHAPED_ID.test(identityId.trim())) addIdentity('imdb', identityId);
  for (const externalId of externalIds) {
    addIdentity(externalId.source, externalId.id);
    if (normalizeIdentitySource(externalId.source) === 'openlibrary') addIdentity('isbn', externalId.id);
    if (IMDB_SHAPED_ID.test(externalId.id.trim())) addIdentity('imdb', externalId.id);
  }

  return [...identities.values()];
};

const isDiscoveryIdentity = (identity: ExternalItemIdentityModel): boolean =>
  (identity.source === 'openlibrary' && !!normalizeWorkId(identity.id)) ||
  (identity.source === 'musicbrainz' && identity.id.startsWith('release-group:'));

export const inferCanonicalItemId = (identities: ExternalItemIdentityModel[], preferredId?: string): string => {
  if (preferredId && identities.some(({ source, id }) => `${source}:${id}` === preferredId)) return preferredId;
  const imdbIdentity = identities.find((identity) => identity.source === 'imdb' && IMDB_SHAPED_ID.test(identity.id));
  if (imdbIdentity) return `imdb:${imdbIdentity.id.toLowerCase()}`;
  const discoveryIdentity = identities.find(isDiscoveryIdentity);
  if (discoveryIdentity) return `${discoveryIdentity.source}:${discoveryIdentity.id}`;
  const isbnIdentity = identities.find((identity) => identity.source === 'isbn');
  if (isbnIdentity) return `isbn:${isbnIdentity.id}`;
  const primaryIdentity = identities[0];
  return `${primaryIdentity.source}:${primaryIdentity.id}`;
};

/** Work/group identities and ISBNs have equal strength so existing mappings stay stable. */
export const getCanonicalItemIdStrength = (canonicalItemId: string): number => {
  if (/^imdb:tt\d+$/i.test(canonicalItemId)) return 3;
  if (/^openlibrary:OL\d+W$/.test(canonicalItemId) || canonicalItemId.startsWith('musicbrainz:release-group:'))
    return 2;
  if (canonicalItemId.startsWith('isbn:') && canonicalItemId.length > 5) return 2;
  if (canonicalItemId.includes(':') && !canonicalItemId.startsWith(':') && !canonicalItemId.endsWith(':')) return 1;
  return 0;
};

export const pickStrongerCanonicalItemId = (left: string, right: string): string => {
  const leftStrength = getCanonicalItemIdStrength(left);
  const rightStrength = getCanonicalItemIdStrength(right);
  if (rightStrength > leftStrength) return right;
  return left;
};

const hasCanonicalMergeCollision = (
  db: Database.Database,
  usernameHash: string,
  fromCanonicalItemId: string,
  toCanonicalItemId: string
): boolean => {
  const collision = db
    .prepare(
      `SELECT 1
       FROM collection_items source_item
       WHERE source_item.username_hash = ?
         AND source_item.canonical_item_id = ?
         AND EXISTS (
           SELECT 1
           FROM collection_items target_item
           WHERE target_item.username_hash = source_item.username_hash
             AND target_item.canonical_item_id = ?
             AND target_item.list_type = source_item.list_type
         )
       LIMIT 1`
    )
    .get(usernameHash, fromCanonicalItemId, toCanonicalItemId);
  return Boolean(collision);
};

const rewriteCanonicalItemId = (
  db: Database.Database,
  usernameHash: string,
  fromCanonicalItemId: string,
  toCanonicalItemId: string
): void => {
  if (fromCanonicalItemId === toCanonicalItemId) return;
  if (hasCanonicalMergeCollision(db, usernameHash, fromCanonicalItemId, toCanonicalItemId)) {
    throw new Error(`Canonical merge collision for ${usernameHash}: ${fromCanonicalItemId} -> ${toCanonicalItemId}`);
  }
  db.prepare('UPDATE collection_items SET canonical_item_id = ? WHERE username_hash = ? AND canonical_item_id = ?').run(
    toCanonicalItemId,
    usernameHash,
    fromCanonicalItemId
  );
  db.prepare(
    `UPDATE external_item_identities
     SET canonical_item_id = ?
     WHERE username_hash = ? AND canonical_item_id = ?`
  ).run(toCanonicalItemId, usernameHash, fromCanonicalItemId);
};

export const resolveCanonicalItemId = (
  db: Database.Database,
  usernameHash: string,
  identitySource: string,
  identityId: string,
  externalIds: ExternalItemIdentityModel[] = []
): string => {
  const identities = normalizeExternalIdentities(identitySource, identityId, externalIds);
  if (identities.length === 0) throw new Error('External provider is not supported');
  const inferredCanonicalItemId = inferCanonicalItemId(identities);
  let resolvedCanonicalItemId: string | undefined;
  const lookup = db.prepare(
    `SELECT canonical_item_id
     FROM external_item_identities
     WHERE username_hash = ? AND external_provider = ? AND external_item_id = ?`
  );
  for (const identity of identities) {
    const row = lookup.get(usernameHash, identity.source, identity.id) as ExternalIdentityRow | undefined;
    if (row?.canonical_item_id) {
      // An imported alias can already belong to a provider ID. Only new evidence can upgrade it.
      if (`${identity.source}:${identity.id}` === inferredCanonicalItemId) return row.canonical_item_id;
      resolvedCanonicalItemId = resolvedCanonicalItemId
        ? pickStrongerCanonicalItemId(resolvedCanonicalItemId, row.canonical_item_id)
        : row.canonical_item_id;
    }
  }
  if (resolvedCanonicalItemId) {
    if (
      inferredCanonicalItemId.startsWith('openlibrary:OL') ||
      inferredCanonicalItemId.startsWith('musicbrainz:release-group:')
    ) {
      return resolvedCanonicalItemId;
    }
    return pickStrongerCanonicalItemId(resolvedCanonicalItemId, inferredCanonicalItemId);
  }
  return inferredCanonicalItemId;
};

export const resolveCanonicalItemIds = (
  db: Database.Database,
  usernameHash: string,
  identitySource: string,
  identityId: string,
  externalIds: ExternalItemIdentityModel[] = []
): string[] => {
  const identities = normalizeExternalIdentities(identitySource, identityId, externalIds);
  if (identities.length === 0) return [];
  const canonicalItemIds = new Set<string>();
  // Legacy lists can disagree about a primary even though the alias table has only one mapping.
  const saved = db
    .prepare(
      `SELECT canonical_item_id FROM external_item_identities
     WHERE username_hash = @owner AND external_provider = @source AND external_item_id = @id
     UNION ALL
     SELECT canonical_item_id FROM collection_items
     WHERE username_hash = @owner AND external_provider = @source AND external_item_id = @id
       AND canonical_item_id IS NOT NULL`
    )
    .pluck();
  for (const identity of identities) {
    for (const canonicalId of saved.all({ owner: usernameHash, ...identity }) as string[]) {
      canonicalItemIds.add(canonicalId);
    }
  }

  for (const identity of identities) {
    if (identity.source === 'imdb' && IMDB_SHAPED_ID.test(identity.id)) {
      canonicalItemIds.add(`imdb:${identity.id.toLowerCase()}`);
    }
  }
  canonicalItemIds.add(inferCanonicalItemId(identities));

  return [...canonicalItemIds];
};

export const resolveCanonicalItemRanksForIdentities = (
  db: Database.Database,
  usernameHash: string,
  identities: ExternalItemIdentityModel[]
): CanonicalItemRank[] => {
  const normalizedIdentityGroups = identities.map((identity) =>
    normalizeExternalIdentities(identity.source, identity.id)
  );
  const identityIdsBySource = new Map<ExternalItemIdentitySourceNameModel, Set<string>>();
  for (const normalizedIdentities of normalizedIdentityGroups) {
    for (const identity of normalizedIdentities) {
      const identityIds = identityIdsBySource.get(identity.source) ?? new Set<string>();
      identityIds.add(identity.id);
      identityIdsBySource.set(identity.source, identityIds);
    }
  }

  const mappedCanonicalItemIds = new Map<string, string>();
  for (const [source, identityIdSet] of identityIdsBySource) {
    const identityIds = [...identityIdSet];
    const rows = db
      .prepare(
        `SELECT canonical_item_id, external_provider, external_item_id
         FROM external_item_identities
         WHERE username_hash = ?
           AND external_provider = ?
           AND external_item_id IN (SELECT value FROM json_each(?))`
      )
      .all(usernameHash, source, JSON.stringify(identityIds)) as ExternalIdentityRow[];
    for (const row of rows) {
      mappedCanonicalItemIds.set(`${row.external_provider}\u0000${row.external_item_id}`, row.canonical_item_id);
    }
  }

  const rankByCanonicalItemId = new Map<string, number>();
  const addCanonicalItemRank = (canonicalItemId: string, rank: number): void => {
    rankByCanonicalItemId.set(canonicalItemId, Math.min(rankByCanonicalItemId.get(canonicalItemId) ?? rank, rank));
  };
  for (const [rank, normalizedIdentities] of normalizedIdentityGroups.entries()) {
    for (const identity of normalizedIdentities) {
      const mappedCanonicalItemId = mappedCanonicalItemIds.get(`${identity.source}\u0000${identity.id}`);
      if (mappedCanonicalItemId) addCanonicalItemRank(mappedCanonicalItemId, rank);
    }
    for (const identity of normalizedIdentities) {
      if (identity.source === 'imdb' && IMDB_SHAPED_ID.test(identity.id)) {
        addCanonicalItemRank(`imdb:${identity.id.toLowerCase()}`, rank);
      }
    }
    if (normalizedIdentities.length) addCanonicalItemRank(inferCanonicalItemId(normalizedIdentities), rank);
  }

  return [...rankByCanonicalItemId].map(([canonicalItemId, rank]) => ({ canonicalItemId, rank }));
};

export const upsertExternalItemIdentities = (
  db: Database.Database,
  usernameHash: string,
  canonicalItemId: string,
  externalProvider: string,
  externalItemId: string,
  externalIds: ExternalItemIdentityModel[] = [],
  writtenItemId = 0
): void => {
  const identities = normalizeExternalIdentities(externalProvider, externalItemId, externalIds);
  if (identities.length === 0) return;

  const hasDiscoveryIdentity = identities.some(isDiscoveryIdentity);
  let identitiesChanged = false;
  let targetCanonicalItemId = canonicalItemId;
  const existingCanonicalItemIds = new Set<string>();
  const lookup = db.prepare(
    `SELECT canonical_item_id FROM external_item_identities
     WHERE username_hash = ? AND external_provider = ? AND external_item_id = ?`
  );
  for (const identity of identities) {
    const existing = lookup.get(usernameHash, identity.source, identity.id) as ExternalIdentityRow | undefined;
    if (!existing) {
      identitiesChanged = true;
      continue;
    }
    existingCanonicalItemIds.add(existing.canonical_item_id);
    if (!hasDiscoveryIdentity)
      targetCanonicalItemId = pickStrongerCanonicalItemId(targetCanonicalItemId, existing.canonical_item_id);
  }
  // A work/group cannot merge saved editions, but new IMDb evidence still upgrades a single mapping across lists.
  if (!hasDiscoveryIdentity || (existingCanonicalItemIds.size === 1 && targetCanonicalItemId.startsWith('imdb:'))) {
    for (const existingCanonicalItemId of existingCanonicalItemIds) {
      if (getCanonicalItemIdStrength(targetCanonicalItemId) > getCanonicalItemIdStrength(existingCanonicalItemId)) {
        rewriteCanonicalItemId(db, usernameHash, existingCanonicalItemId, targetCanonicalItemId);
        identitiesChanged = true;
      }
    }
  }

  const statement = db.prepare(
    `INSERT INTO external_item_identities
      (username_hash, canonical_item_id, external_provider, external_item_id, source_confidence)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(username_hash, external_provider, external_item_id) DO UPDATE SET
        source_confidence = 'primary'
      WHERE external_item_identities.canonical_item_id = excluded.canonical_item_id
        AND excluded.source_confidence = 'primary'`
  );

  for (const identity of identities) {
    statement.run(
      usernameHash,
      targetCanonicalItemId,
      identity.source,
      identity.id,
      identity.source === externalProvider ? 'primary' : 'alias'
    );
  }
  // Other list copies expose the same live aliases, but their saved content hashes did not change.
  if (identitiesChanged) {
    db.prepare(
      `UPDATE collection_items SET tracking_revision = tracking_revision + 1
       WHERE username_hash = ? AND canonical_item_id = ? AND id <> ?`
    ).run(usernameHash, targetCanonicalItemId, writtenItemId);
  }
};

export const deleteExternalItemIdentitiesForCanonicalItemId = (
  db: Database.Database,
  usernameHash: string,
  canonicalItemId: string | null
): void => {
  if (!canonicalItemId) return;
  db.prepare('DELETE FROM external_item_identities WHERE username_hash = ? AND canonical_item_id = ?').run(
    usernameHash,
    canonicalItemId
  );
};

export const deleteUnreferencedExternalItemIdentities = (
  db: Database.Database,
  usernameHash: string,
  canonicalItemIds: Array<string | null>
): void => {
  const uniqueCanonicalItemIds = [...new Set(canonicalItemIds.filter((canonicalItemId) => canonicalItemId !== null))];
  for (const canonicalItemId of uniqueCanonicalItemIds) {
    const row = db
      .prepare('SELECT COUNT(*) AS count FROM collection_items WHERE username_hash = ? AND canonical_item_id = ?')
      .get(usernameHash, canonicalItemId) as { count: number };
    if (row.count === 0) deleteExternalItemIdentitiesForCanonicalItemId(db, usernameHash, canonicalItemId);
  }
};

export const findExternalItemIdentitiesByCanonicalItemId = (
  db: Database.Database,
  usernameHash: string,
  canonicalItemId: string
): ExternalItemIdentityModel[] => {
  const rows = db
    .prepare(
      `SELECT external_provider, external_item_id
       FROM external_item_identities
       WHERE username_hash = ? AND canonical_item_id = ?
       ORDER BY external_provider, external_item_id`
    )
    .all(usernameHash, canonicalItemId) as ExternalIdentityRow[];
  return rows.flatMap((row) =>
    isExternalItemIdentitySourceName(row.external_provider)
      ? [{ source: row.external_provider, id: row.external_item_id }]
      : []
  );
};
