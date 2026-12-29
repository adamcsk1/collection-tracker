import type { SeriesSeasonMetadata } from '@node/models/external-metadata-runtime-model';
import { hasSeasonMetadata } from '@node/utils/has-season-metadata-util';
import { TrackingSeasonMetadataModel } from '@shared/models/api-model';
import { getExternalMetadataProviderByName } from './external-metadata-provider-factory';

export const fetchSeriesSeasonMetadata = async (
  externalProvider: string,
  externalItemId: string
): Promise<SeriesSeasonMetadata> => {
  const provider = getExternalMetadataProviderByName(externalProvider);
  return provider && hasSeasonMetadata(provider) ? provider.getSeriesSeasons(externalItemId) : { seasons: [] };
};

export const tryFetchSeriesSeasonMetadata = async (
  externalProvider: string,
  externalItemId: string
): Promise<TrackingSeasonMetadataModel[]> => {
  try {
    return (await fetchSeriesSeasonMetadata(externalProvider, externalItemId)).seasons;
  } catch {
    return [];
  }
};
