import { NORMALIZED_PROVIDER_MAX_ID_LENGTH } from '@node/constants/normalized-http-provider-const';
import { isSafePathParameter } from '@node/utils/path-parameter-util';
import {
  isExternalItemIdentitySourceName,
  isExternalMetadataProviderName,
} from '@shared/utils/external-metadata-provider-util';
import { CollectionItemChangeApiModel } from '@shared/models/api-model';
import type { ExternalItemIdentityModel } from '@shared/models/external-metadata-provider-model';
import { hashText } from '../crypto';
import { isCollectionItemOverLimit } from './collection-limits-util';
import { normalizeIsbn13 } from './isbn-util';
import { normalizeBookId, normalizeMusicId } from '@shared/utils/discovery-identity-util';

export const isValidCollectionIdentity = (source: string, id: unknown): boolean => {
  if (
    !isExternalItemIdentitySourceName(source) ||
    typeof id !== 'string' ||
    id.length > NORMALIZED_PROVIDER_MAX_ID_LENGTH ||
    !isSafePathParameter(id)
  ) {
    return false;
  }
  if (source === 'isbn') return normalizeIsbn13(id) !== null;
  if (source === 'openlibrary') return normalizeBookId(id) !== null;
  if (source === 'imdb' || source === 'musicbrainz')
    return id.trim().toLowerCase().length <= NORMALIZED_PROVIDER_MAX_ID_LENGTH;
  return true;
};

const normalizeYear = (year: number | string | null): string | null => {
  if (typeof year === 'number') return Number.isInteger(year) ? `${year}` : `${year}`.replace(/^(\d{4})\.0$/, '$1');
  return year?.trim().replace(/^(\d{4})\.0$/, '$1') || null;
};

export const normalizeItem = (item: CollectionItemChangeApiModel): CollectionItemChangeApiModel | undefined => {
  const userRate = item?.userRate;
  const year = item?.year;
  const progressCurrent = item?.progressCurrent;
  const progressTotal = item?.progressTotal;
  const contentType = item?.contentType;
  const favorite = item?.favorite;
  if (
    typeof item?.title !== 'string' ||
    typeof item?.image !== 'string' ||
    (typeof item?.IMDbId !== 'string' && item?.IMDbId !== undefined) ||
    typeof item?.externalProvider !== 'string' ||
    typeof item?.externalItemId !== 'string' ||
    (item?.externalIds !== undefined &&
      (!Array.isArray(item.externalIds) ||
        item.externalIds.some(
          (externalId) => typeof externalId?.source !== 'string' || typeof externalId?.id !== 'string'
        ))) ||
    typeof item?.rate !== 'string' ||
    typeof item?.rottenTomatoesRate !== 'string' ||
    typeof item?.metacriticRate !== 'string' ||
    typeof item?.actors !== 'string' ||
    typeof item?.plot !== 'string' ||
    (contentType !== 'movie' && contentType !== 'series' && contentType !== 'book' && contentType !== 'album') ||
    typeof favorite !== 'boolean' ||
    (item.plannedYear !== undefined &&
      item.plannedYear !== null &&
      (!Number.isInteger(item.plannedYear) || item.plannedYear < 1000 || item.plannedYear > 9999)) ||
    !Array.isArray(item?.genre) ||
    !item.genre.every((genre) => typeof genre === 'string') ||
    !Array.isArray(item?.tags) ||
    !item.tags.every((tag) => typeof tag === 'string') ||
    isCollectionItemOverLimit(item) ||
    (typeof year !== 'number' && typeof year !== 'string' && year !== null) ||
    (typeof userRate !== 'number' && userRate !== null) ||
    (typeof userRate === 'number' &&
      (!Number.isFinite(userRate) ||
        userRate < 0 ||
        userRate > 10 ||
        Math.abs(userRate * 10 - Math.round(userRate * 10)) > 1e-9)) ||
    (progressCurrent !== undefined &&
      progressCurrent !== null &&
      (!Number.isInteger(progressCurrent) || progressCurrent < 0)) ||
    (progressTotal !== undefined &&
      progressTotal !== null &&
      (!Number.isInteger(progressTotal) || progressTotal < 1)) ||
    (typeof progressCurrent === 'number' && typeof progressTotal === 'number' && progressCurrent > progressTotal)
  ) {
    return;
  }

  const externalProvider = item.externalProvider.trim().toLowerCase();
  if (!isExternalMetadataProviderName(externalProvider)) return;
  if (contentType === 'book' && externalProvider !== 'openlibrary') return;
  if (contentType !== 'book' && externalProvider === 'openlibrary') return;
  if (contentType === 'album' && externalProvider !== 'musicbrainz') return;
  if (contentType !== 'album' && externalProvider === 'musicbrainz') return;
  const externalIds: ExternalItemIdentityModel[] = [];
  for (const externalId of item.externalIds ?? []) {
    const source = externalId.source.trim().toLowerCase();
    if (!isExternalItemIdentitySourceName(source)) return;
    let id: string | null = externalId.id.trim();
    if (source === 'isbn') id = normalizeIsbn13(id);
    else if (source === 'musicbrainz') id = normalizeMusicId(id);
    else if (source === 'openlibrary') id = normalizeBookId(id);
    if (!id) return;
    externalIds.push({ source, id });
  }
  const imdbId = contentType === 'book' || contentType === 'album' ? undefined : item.IMDbId?.trim() || undefined;
  if (imdbId && !externalIds.some((externalId) => externalId.source === 'imdb' && externalId.id === imdbId)) {
    externalIds.push({ source: 'imdb', id: imdbId });
  }

  let externalItemId = item.externalItemId.trim();
  if (externalProvider === 'openlibrary') externalItemId = normalizeBookId(item.externalItemId) ?? '';
  else if (externalProvider === 'musicbrainz') externalItemId = normalizeMusicId(item.externalItemId) ?? '';
  if (externalProvider === 'openlibrary' && normalizeIsbn13(externalItemId)) {
    const isbnIdentity = { source: 'isbn' as const, id: externalItemId };
    if (!externalIds.some((externalId) => externalId.source === 'isbn' && externalId.id === externalItemId)) {
      externalIds.push(isbnIdentity);
    }
  }
  if (externalProvider === 'musicbrainz' && externalItemId) {
    const mbidIdentity = { source: 'musicbrainz' as const, id: externalItemId };
    if (!externalIds.some((externalId) => externalId.source === 'musicbrainz' && externalId.id === externalItemId)) {
      externalIds.push(mbidIdentity);
    }
  }

  const normalized: CollectionItemChangeApiModel = {
    image: item.image.trim(),
    title: item.title.trim(),
    genre: item.genre.map((genre) => genre.trim()).filter(Boolean),
    IMDbId: imdbId,
    externalProvider,
    externalItemId,
    externalIds: externalIds.length > 0 ? externalIds : undefined,
    tags: item.tags.map((tag) => tag.trim()).filter(Boolean),
    year: normalizeYear(year),
    ...(item.plannedYear === undefined ? {} : { plannedYear: item.plannedYear }),
    rate: item.rate.trim(),
    rottenTomatoesRate: item.rottenTomatoesRate.trim(),
    metacriticRate: item.metacriticRate.trim(),
    userRate,
    actors: item.actors.trim(),
    plot: item.plot.trim(),
    contentType,
    favorite,
    progressCurrent: progressCurrent === undefined ? undefined : progressCurrent,
    progressTotal: progressTotal === undefined ? undefined : progressTotal,
  };

  if (
    !normalized.title ||
    !isSafePathParameter(externalItemId) ||
    externalIds.some(({ id }) => !isSafePathParameter(id))
  )
    return;
  return normalized;
};

export const getItemHash = (item: CollectionItemChangeApiModel): string => hashText(JSON.stringify(item));
