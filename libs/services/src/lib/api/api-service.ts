import { Injectable } from '@angular/core';
import {
  AccessTokensApiResponseModel,
  AiAvailableApiResponseModel,
  ChangeApiResponseModel,
  ChangeTokenApiResponseModel,
  CollectionItemApiModel,
  CollectionItemChangeApiModel,
  CollectionItemExistsApiResponseModel,
  CollectionItemFiltersApiModel,
  CollectionItemShareApiModel,
  CollectionItemShareSelectionApiModel,
  CollectionItemsImportApiResponseModel,
  CollectionListTypeModel,
  CollectionItemsPageModel,
  CollectionItemSuggestionsApiResponseModel,
  CollectionMatchedItemsApiRequestModel,
  CollectionStatisticsApiResponseModel,
  CollectionStatisticsFiltersApiModel,
  CollectionActivityApiModel,
  CollectionItemTypeFilter,
  CreateAccessTokenApiResponseModel,
  CreateApiResponseModel,
  GenreSuggestionsApiResponseModel,
  MarkAllSeriesCompletedApiResponseModel,
  MarkAllUncompletedApiResponseModel,
  MarkAllCompletedApiResponseModel,
  CompletedApiResponseModel,
  RefreshExternalRatingsApiResponseModel,
  RefreshImagesApiResponseModel,
  RenameTagApiResponseModel,
  TrackingApiResponseModel,
  TrackingSeasonsApiRequestModel,
  RefreshTrackingSeasonsApiResponseModel,
  TrackingSeasonsApiResponseModel,
  TrackingCompletedEpisodesApiRequestModel,
  TrackingCompletedEpisodesApiResponseModel,
  TagManagementApiRequestModel,
  TagManagementApiResponseModel,
  TagSuggestionsApiResponseModel,
  UserExportApiResponseModel,
  UserImportApiRequestModel,
  UserImportApiResponseModel,
  UserSettingsApiResponseModel,
  UserShareGrantApiModel,
  UserSharesApiResponseModel,
  UserProfileApiResponseModel,
  UserProfileApiRequestModel,
  UserAvatarApiRequestModel,
} from '@shared/models/api-model';
import { AiQueryRequestModel, AiQueryResponseModel } from '@shared/models/ai-model';
import { MAX_API_GET_URL_LENGTH } from '@shared/constants/api-const';
import { setApiQueryParameter } from '@shared/utils/api-query-util';
import {
  PhotoImportAvailabilityResponseModel,
  PhotoImportRecognizeRequestModel,
  PhotoImportRecognizeResponseModel,
} from '@shared/models/photo-import-model';
import { ExternalItemIdentityModel } from '@shared/models/external-metadata-provider-model';
import {
  ExternalMetadataItemModel,
  ExternalMetadataProvidersResponseModel,
  ExternalMetadataSearchResponseModel,
} from '@shared/models/external-metadata-model';
import { Observable, of } from 'rxjs';
import { BaseApiService } from './base-api-service';
import { ApiRequestOptions, TrackingSource } from './api-request-model';

const collectionItemPath = (externalProvider: string, externalItemId: string): string =>
  `/collection-items/${encodeURIComponent(externalProvider)}/${encodeURIComponent(externalItemId)}`;

@Injectable({
  providedIn: 'root',
})
export class ApiService extends BaseApiService {
  public getUserProfile(): Observable<UserProfileApiResponseModel> {
    return this.request('GET', '/users/me/profile', undefined, { suppressErrorAlert: true });
  }

  public saveUserProfile(profile: UserProfileApiRequestModel): Observable<UserProfileApiResponseModel> {
    return this.request('PATCH', '/users/me/profile', profile, { suppressErrorAlert: true });
  }

  public saveUserAvatar(avatar: UserAvatarApiRequestModel): Observable<UserProfileApiResponseModel> {
    return this.request('PUT', '/users/me/avatar', avatar, { suppressErrorAlert: true });
  }

  public deleteUserAvatar(): Observable<UserProfileApiResponseModel> {
    return this.request('DELETE', '/users/me/avatar', undefined, { suppressErrorAlert: true });
  }

  public getUserAvatar(shareCode: string): Observable<Blob> {
    return this.httpClient.get(`${this.apiUrl}/users/${encodeURIComponent(shareCode)}/avatar`, {
      responseType: 'blob',
    });
  }

  public getPhotoImportAvailability(): Observable<PhotoImportAvailabilityResponseModel> {
    return this.request('GET', '/ai/vision/availability', undefined, { suppressErrorAlert: true });
  }

  public recognizePhoto(request: PhotoImportRecognizeRequestModel): Observable<PhotoImportRecognizeResponseModel> {
    return this.request('POST', '/ai/vision/recognize', request, { suppressErrorAlert: true });
  }
  private buildQuery(params: Record<string, string | number | boolean | string[] | undefined>): string {
    const queryParams = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) setApiQueryParameter(queryParams, key, value);
    const query = queryParams.toString();
    return query ? `?${query}` : '';
  }

  public logout(): Observable<void> {
    return this.request('DELETE', '/auth/session');
  }

  public searchItems(
    filters: CollectionItemFiltersApiModel = {},
    cursor: string | null = null,
    limit = 50
  ): Observable<CollectionItemsPageModel> {
    const params = { cursor: cursor ?? undefined, limit, ...filters };
    const path = `/collection-items${this.buildQuery(params)}`;
    return this.apiUrl.length + path.length > MAX_API_GET_URL_LENGTH
      ? this.paginatedRequest('POST', '/collection-items/search', params)
      : this.paginatedRequest('GET', path);
  }

  public getMatchedItems(request: CollectionMatchedItemsApiRequestModel): Observable<CollectionItemsPageModel> {
    return this.paginatedRequest('POST', '/collection-items/matches', request, { suppressErrorAlert: true });
  }

  public getRandomItem(): Observable<CollectionItemApiModel> {
    return this.request('GET', '/collection-items/random');
  }

  public markAllMoviesAsCompleted(ownerShareCode?: string): Observable<MarkAllCompletedApiResponseModel> {
    return this.request(
      'POST',
      `/collection-items/actions/mark-movies-completed${this.buildQuery({ ownerShareCode })}`
    );
  }

  public markAllMoviesAsUncompleted(ownerShareCode?: string): Observable<MarkAllUncompletedApiResponseModel> {
    return this.request(
      'POST',
      `/collection-items/actions/mark-movies-uncompleted${this.buildQuery({ ownerShareCode })}`
    );
  }

  public markAllSeriesAsCompleted(ownerShareCode?: string): Observable<MarkAllSeriesCompletedApiResponseModel> {
    return this.request(
      'POST',
      `/collection-items/actions/mark-series-completed${this.buildQuery({ ownerShareCode })}`
    );
  }

  public markAllSeriesAsUncompleted(ownerShareCode?: string): Observable<MarkAllUncompletedApiResponseModel> {
    return this.request(
      'POST',
      `/collection-items/actions/mark-series-uncompleted${this.buildQuery({ ownerShareCode })}`
    );
  }

  public markAllBooksAsCompleted(ownerShareCode?: string): Observable<MarkAllCompletedApiResponseModel> {
    return this.request('POST', `/collection-items/actions/mark-books-completed${this.buildQuery({ ownerShareCode })}`);
  }

  public markAllBooksAsUncompleted(ownerShareCode?: string): Observable<MarkAllUncompletedApiResponseModel> {
    return this.request(
      'POST',
      `/collection-items/actions/mark-books-uncompleted${this.buildQuery({ ownerShareCode })}`
    );
  }

  public markAllMusicAsCompleted(ownerShareCode?: string): Observable<MarkAllCompletedApiResponseModel> {
    return this.request('POST', `/collection-items/actions/mark-music-completed${this.buildQuery({ ownerShareCode })}`);
  }

  public markAllMusicAsUncompleted(ownerShareCode?: string): Observable<MarkAllUncompletedApiResponseModel> {
    return this.request(
      'POST',
      `/collection-items/actions/mark-music-uncompleted${this.buildQuery({ ownerShareCode })}`
    );
  }

  public addCompletedItemByExternalId(
    externalProvider: string,
    externalItemId: string,
    ownerShareCode?: string,
    sourceListType?: CollectionListTypeModel
  ): Observable<CompletedApiResponseModel> {
    return this.request(
      'POST',
      `${collectionItemPath(externalProvider, externalItemId)}/tracking${this.buildQuery({ ownerShareCode, sourceListType, markCompleted: true })}`,
      {}
    );
  }

  public addTrackingItemByExternalId(
    externalProvider: string,
    externalItemId: string,
    sourceListType?: CollectionListTypeModel,
    ownerShareCode?: string,
    completeSeries?: boolean
  ): Observable<TrackingApiResponseModel> {
    return this.request(
      'POST',
      `${collectionItemPath(externalProvider, externalItemId)}/tracking${this.buildQuery({ sourceListType, ownerShareCode, completeSeries })}`,
      {}
    );
  }

  private trackingSourceParams(source?: TrackingSource) {
    return {
      sourceOwnerShareCode: source?.ownerShareCode,
      sourceExternalProvider: source?.externalProvider,
      sourceExternalItemId: source?.externalItemId,
    };
  }

  public deleteCompletedItemByExternalId(
    externalProvider: string,
    externalItemId: string,
    hash: string,
    source?: TrackingSource
  ): Observable<void> {
    const suffix = `${source ? '/from-source' : ''}${this.buildQuery({ hash, ...this.trackingSourceParams(source) })}`;
    return this.request(
      'DELETE',
      `${collectionItemPath(externalProvider, externalItemId)}/tracking/completed${suffix}`,
      undefined,
      { suppressErrorAlert: !!source }
    );
  }

  public deleteAllCompletedMovies(): Observable<MarkAllUncompletedApiResponseModel> {
    return this.request('DELETE', '/collection-items/tracking/completed-movies');
  }

  public deleteAllTrackedSeries(): Observable<MarkAllUncompletedApiResponseModel> {
    return this.request('DELETE', '/collection-items/tracking/series/all');
  }

  public deleteAllTrackingItems(): Observable<MarkAllUncompletedApiResponseModel> {
    return this.request('DELETE', '/collection-items/tracking');
  }

  public deleteAllBooksItems(): Observable<MarkAllUncompletedApiResponseModel> {
    return this.request('DELETE', '/collection-items/books');
  }

  public deleteAllMusicItems(): Observable<MarkAllUncompletedApiResponseModel> {
    return this.request('DELETE', '/collection-items/music');
  }

  public refreshImages(ownerShareCode?: string): Observable<RefreshImagesApiResponseModel> {
    return this.request(
      'POST',
      `/collection-items/actions/refresh-images${this.buildQuery({ ownerShareCode })}`,
      undefined,
      {
        suppressErrorAlert: true,
      }
    );
  }

  public refreshExternalRatings(ownerShareCode?: string): Observable<RefreshExternalRatingsApiResponseModel> {
    return this.request(
      'POST',
      `/collection-items/actions/refresh-external-ratings${this.buildQuery({ ownerShareCode })}`
    );
  }

  public getItemSearchSuggestions(
    query: string,
    limit = 10,
    listType?: CollectionListTypeModel
  ): Observable<CollectionItemSuggestionsApiResponseModel> {
    const path = `/collection-items/suggestions${this.buildQuery({ query, limit, listType })}`;
    if (this.apiUrl.length + path.length > MAX_API_GET_URL_LENGTH) return of({ suggestions: [] });
    return this.request('GET', path);
  }

  public getTagSuggestions(query: string, limit = 10): Observable<TagSuggestionsApiResponseModel> {
    return this.request('GET', `/collection-items/tag-suggestions${this.buildQuery({ query, limit })}`);
  }

  public getGenreSuggestions(query: string, limit = 10): Observable<GenreSuggestionsApiResponseModel> {
    return this.request('GET', `/collection-items/genre-suggestions${this.buildQuery({ query, limit })}`);
  }

  public collectionItemExists(
    externalIdentitySource: string,
    externalIdentityId: string,
    ownerShareCode?: string,
    listType?: CollectionListTypeModel,
    externalIds?: ExternalItemIdentityModel[],
    options: ApiRequestOptions = {}
  ): Observable<CollectionItemExistsApiResponseModel> {
    return this.request(
      'POST',
      '/collection-items/exists',
      { externalIdentitySource, externalIdentityId, ownerShareCode, listType, externalIds },
      options
    );
  }

  public getStatistics(
    filters: CollectionStatisticsFiltersApiModel = {}
  ): Observable<CollectionStatisticsApiResponseModel> {
    return this.request('GET', `/collection-items/statistics${this.buildQuery({ ...filters })}`);
  }

  public getCollectionActivity(year: number, type?: CollectionItemTypeFilter): Observable<CollectionActivityApiModel> {
    return this.request('GET', `/collection-items/activity${this.buildQuery({ year, type })}`, undefined, {
      suppressErrorAlert: true,
    });
  }

  public create(
    item: CollectionItemChangeApiModel,
    targetOwnerShareCode?: string,
    listType?: CollectionListTypeModel,
    options: ApiRequestOptions = {}
  ): Observable<CreateApiResponseModel> {
    return this.request('POST', '/collection-items', { ...item, targetOwnerShareCode, listType }, options);
  }

  public updateByExternalId(
    externalProvider: string,
    externalItemId: string,
    item: CollectionItemChangeApiModel,
    hash: string,
    ownerShareCode?: string,
    listType?: CollectionListTypeModel
  ): Observable<ChangeApiResponseModel> {
    return this.request(
      'PUT',
      `${collectionItemPath(externalProvider, externalItemId)}${this.buildQuery({ ownerShareCode, listType })}`,
      { ...item, hash }
    );
  }

  public deleteByExternalId(
    externalProvider: string,
    externalItemId: string,
    hash: string,
    ownerShareCode?: string,
    listType?: CollectionListTypeModel,
    source?: TrackingSource
  ): Observable<void> {
    const suffix = source
      ? `/tracking/from-source${this.buildQuery({ hash, ...this.trackingSourceParams(source) })}`
      : this.buildQuery({ hash, ownerShareCode, listType });
    return this.request('DELETE', `${collectionItemPath(externalProvider, externalItemId)}${suffix}`, undefined, {
      suppressErrorAlert: !!source,
    });
  }

  public getCollectionItemShares(
    externalProvider: string,
    externalItemId: string,
    listType: CollectionListTypeModel
  ): Observable<CollectionItemShareApiModel[]> {
    return this.request(
      'GET',
      `${collectionItemPath(externalProvider, externalItemId)}/shares${this.buildQuery({ listType })}`
    );
  }

  public saveCollectionItemShares(
    externalProvider: string,
    externalItemId: string,
    listType: CollectionListTypeModel,
    selections: CollectionItemShareSelectionApiModel[]
  ): Observable<void> {
    return this.request(
      'PUT',
      `${collectionItemPath(externalProvider, externalItemId)}/shares${this.buildQuery({ listType })}`,
      { selections }
    );
  }

  public getAccessTokens(): Observable<AccessTokensApiResponseModel> {
    return this.request('GET', '/users/me/access-tokens');
  }

  public deleteAccessToken(tokenHash: string): Observable<void> {
    return this.request('DELETE', `/users/me/access-tokens/${tokenHash}`);
  }

  public createAccessToken(): Observable<CreateAccessTokenApiResponseModel> {
    return this.request('POST', '/users/me/access-tokens', {});
  }

  public createNewUserToken(): Observable<ChangeTokenApiResponseModel> {
    return this.request('PUT', '/users/me/token', {});
  }

  public deleteUser(): Observable<void> {
    return this.request('DELETE', '/users/me');
  }

  public getUserSettings(): Observable<UserSettingsApiResponseModel> {
    return this.request('GET', '/users/me/settings');
  }

  public getShares(): Observable<UserSharesApiResponseModel> {
    return this.request('GET', '/users/me/shares');
  }

  public saveShare(share: { sharedWithUserShareCode: string; grants: UserShareGrantApiModel[] }): Observable<void> {
    return this.request('POST', '/users/me/shares', share);
  }

  public deleteShare(sharedWithUserShareCode: string): Observable<void> {
    return this.request('DELETE', `/users/me/shares/${sharedWithUserShareCode}`);
  }

  public revokeIncomingShare(ownerUserShareCode: string): Observable<void> {
    return this.request('DELETE', `/users/me/shares/incoming/${ownerUserShareCode}`);
  }

  public getUserTagManagement(): Observable<TagManagementApiResponseModel> {
    return this.request('GET', '/users/me/tags');
  }

  public updateUserTagManagement(
    tagManagement: TagManagementApiRequestModel
  ): Observable<TagManagementApiResponseModel> {
    return this.request('POST', '/users/me/tags', tagManagement);
  }

  public renameTag(oldTag: string, newTag: string): Observable<RenameTagApiResponseModel> {
    return this.request('POST', '/users/me/tags/rename', { oldTag, newTag });
  }

  public getExternalMetadataItem(
    queryParams: {
      externalIdentitySource: string | null;
      externalIdentityId: string | null;
    },
    options: ApiRequestOptions = {}
  ): Observable<ExternalMetadataItemModel> {
    return this.request(
      'GET',
      `/external-metadata/items?externalIdentitySource=${encodeURIComponent(queryParams.externalIdentitySource ?? '')}&externalIdentityId=${encodeURIComponent(queryParams.externalIdentityId ?? '')}`,
      undefined,
      options
    );
  }

  public getExternalMetadataProviders(): Observable<ExternalMetadataProvidersResponseModel> {
    return this.request('GET', '/external-metadata/providers');
  }

  public searchExternalMetadata(
    queryParams: {
      s: string | null;
      provider?: string | null;
    },
    options: ApiRequestOptions = {}
  ): Observable<ExternalMetadataSearchResponseModel> {
    const providerQuery = queryParams.provider ? `&provider=${encodeURIComponent(queryParams.provider)}` : '';
    return this.request(
      'GET',
      `/external-metadata/search?s=${encodeURIComponent(queryParams.s ?? '')}${providerQuery}`,
      undefined,
      options
    );
  }

  public getTrackingSeasonsByExternalId(
    externalProvider: string,
    externalItemId: string,
    ownerShareCode?: string
  ): Observable<TrackingSeasonsApiResponseModel> {
    return this.request(
      'GET',
      `${collectionItemPath(externalProvider, externalItemId)}/tracking/seasons${this.buildQuery({ ownerShareCode })}`
    );
  }

  public refreshTrackingSeasonsByExternalId(
    externalProvider: string,
    externalItemId: string,
    ownerShareCode?: string
  ): Observable<RefreshTrackingSeasonsApiResponseModel> {
    return this.request(
      'POST',
      `${collectionItemPath(externalProvider, externalItemId)}/tracking/seasons/refresh${this.buildQuery({ ownerShareCode })}`,
      {}
    );
  }

  public updateTrackingSeasonsByExternalId(
    externalProvider: string,
    externalItemId: string,
    request: TrackingSeasonsApiRequestModel,
    ownerShareCode?: string
  ): Observable<TrackingSeasonsApiResponseModel> {
    return this.request(
      'PUT',
      `${collectionItemPath(externalProvider, externalItemId)}/tracking/seasons${this.buildQuery({ ownerShareCode })}`,
      request
    );
  }

  public deleteTrackingSeasonsByExternalId(
    externalProvider: string,
    externalItemId: string,
    hash: string,
    ownerShareCode?: string
  ): Observable<TrackingSeasonsApiResponseModel> {
    return this.request(
      'DELETE',
      `${collectionItemPath(externalProvider, externalItemId)}/tracking/seasons${this.buildQuery({ hash, ownerShareCode })}`
    );
  }

  public getTrackingCompletedEpisodesByExternalId(
    externalProvider: string,
    externalItemId: string,
    ownerShareCode?: string
  ): Observable<TrackingCompletedEpisodesApiResponseModel> {
    return this.request(
      'GET',
      `${collectionItemPath(externalProvider, externalItemId)}/tracking/completed-episodes${this.buildQuery({ ownerShareCode })}`
    );
  }

  public updateTrackingCompletedEpisodesByExternalId(
    externalProvider: string,
    externalItemId: string,
    request: TrackingCompletedEpisodesApiRequestModel,
    ownerShareCode?: string,
    options: ApiRequestOptions = {}
  ): Observable<TrackingCompletedEpisodesApiResponseModel> {
    return this.request(
      'PUT',
      `${collectionItemPath(externalProvider, externalItemId)}/tracking/completed-episodes${this.buildQuery({ ownerShareCode })}`,
      request,
      options
    );
  }

  public markAllTrackingCompletedByExternalId(
    externalProvider: string,
    externalItemId: string,
    options: ApiRequestOptions = {},
    ownerShareCode?: string
  ): Observable<TrackingCompletedEpisodesApiResponseModel> {
    return this.request(
      'PUT',
      `${collectionItemPath(externalProvider, externalItemId)}/tracking/actions/mark-completed${this.buildQuery({ ownerShareCode })}`,
      undefined,
      options
    );
  }

  public getAiQueryData(prompt: string, listType: CollectionListTypeModel): Observable<AiQueryResponseModel> {
    const body: AiQueryRequestModel = { prompt, listType };
    return this.request('POST', '/ai/matches', body, { suppressErrorAlert: true });
  }

  public getAiAvailable(): Observable<AiAvailableApiResponseModel> {
    return this.request('GET', '/ai/availability');
  }

  public getUserExport(): Observable<UserExportApiResponseModel> {
    return this.request('GET', '/users/me/export');
  }

  public importUserExport(importData: UserImportApiRequestModel): Observable<UserImportApiResponseModel> {
    return this.request('POST', '/users/me/imports', importData);
  }

  public importCollectionItems(source: string): Observable<CollectionItemsImportApiResponseModel> {
    return this.request('POST', '/collection-items/imports', { source });
  }
}
