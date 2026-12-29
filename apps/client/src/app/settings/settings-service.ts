import { DestroyRef, inject, Injectable } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { toastStateToken } from '@components/toast/toast-store';
import { ApiService } from '@services/api/api-service';
import { SharedApiService } from '@services/api/shared-api-service';
import { initialThemeState, themeStateToken } from '@services/theme/theme-store';
import { WebstorageService } from '@services/webstorage/webstorage-service';
import {
  STORAGE_CLEAR_LOCAL_STORAGE_AFTER_LOGOUT,
  STORAGE_SENSITIVE_DATA_STORAGE,
  STORAGE_COLLECTION_FEATURE_PREFERENCES,
} from '@shared/constants/storage-const';
import {
  CollectionListDisplayPreferencesModel,
  COLLECTION_LIST_DISPLAY_RATINGS,
  DEFAULT_COLLECTION_LIST_DISPLAY_PREFERENCES,
} from '@shared/models/collection-list-display-preferences-model';
import {
  CollectionOwnerDefaultModel,
  UserSettingsApiRequestModel,
  UserSettingsApiResponseModel,
} from '@shared/models/api-model';
import { LANGUAGES } from '@shared/models/language-model';
import { THEMES } from '@shared/models/theme-model';
import { parseAllowedValue } from '@shared/utils/parse-allowed-value-util';
import { CollectionFeaturePreferencesModel } from '@shared/models/collection-feature-preferences-model';
import { DEFAULT_COLLECTION_FEATURE_PREFERENCES } from '@shared/constants/collection-feature-preferences-const';
import { parseCollectionFeaturePreferences } from '@shared/utils/collection-feature-preferences-util';
import { NgxSignalTranslateService } from 'ngx-signal-translate';
import { catchError, EMPTY, finalize, map, Observable, of, switchMap, tap } from 'rxjs';
import { initialMainState, mainStateToken } from '../main/main-store';
import { sharesStateToken } from '../shares/shares-store';
import { createSettingsLoader } from './settings-loader-util';
import { SettingsModel } from './settings-model';
import { SettingsWriteQueue } from './settings-write-queue';

@Injectable({ providedIn: 'root' })
export class SettingsService {
  private readonly api = inject(ApiService);
  private readonly sharedApi = inject(SharedApiService);
  private readonly webstorage = inject(WebstorageService);
  private readonly ngxSignalTranslate = inject(NgxSignalTranslateService);
  private readonly mainState = inject(mainStateToken);
  private readonly sharesState = inject(sharesStateToken);
  private readonly themeState = inject(themeStateToken);
  private readonly toastState = inject(toastStateToken);
  private readonly destroyRef = inject(DestroyRef);
  private readonly writes = inject(SettingsWriteQueue);
  private ownerQueue: CollectionOwnerDefaultModel[][] = [];
  private persistedDefaultCollectionOwners: CollectionOwnerDefaultModel[] = [];
  public readonly ensureUserSettingsLoaded = createSettingsLoader(
    () => this.api.getUserSettings(),
    (settings) => this.applyUserSettings(settings)
  );

  public preloadUserSettings(reload = false): Observable<void> {
    return this.ensureUserSettingsLoaded(reload).pipe(
      switchMap(() => this.api.getAiAvailable().pipe(catchError(() => of({ aiAvailable: false })))),
      tap(({ aiAvailable }) => this.mainState.setState('aiAvailable', aiAvailable)),
      switchMap(() => {
        if (this.sharesState.state.mutating()) return of(void 0);
        const requestId = this.sharesState.state.requestId() + 1;
        this.sharesState.setState('requestId', requestId);
        return this.api.getShares().pipe(
          tap((result) => {
            if (requestId !== this.sharesState.state.requestId()) return;
            this.sharesState.setState('loaded', true);
            this.sharesState.setState('userShareCode', result.userShareCode);
            this.sharesState.setState('outgoing', result.outgoing);
            this.sharesState.setState('incoming', result.incoming);
          }),
          catchError(() => {
            if (requestId === this.sharesState.state.requestId()) this.sharesState.setState('loaded', true);
            return of({ userShareCode: '', outgoing: [], incoming: [] });
          })
        );
      }),
      map(() => void 0)
    );
  }

  private applyUserSettings(settings: UserSettingsApiResponseModel): void {
    const theme = parseAllowedValue(settings.theme ?? null, THEMES);
    this.themeState.setState('theme', theme ?? initialThemeState.theme);

    this.mainState.setState('animatedBackground', settings.animatedBackground ?? initialMainState.animatedBackground);
    this.mainState.setState(
      'backgroundAnimation',
      settings.backgroundAnimation ?? initialMainState.backgroundAnimation
    );

    const language = parseAllowedValue(settings.language ?? null, LANGUAGES) ?? initialMainState.language;
    if (language !== this.mainState.state.language()) {
      this.mainState.setState('language', language);
      this.ngxSignalTranslate.setLanguage(language);
    }

    this.persistedDefaultCollectionOwners = settings.defaultCollectionOwners ?? [];
    this.mainState.setState('defaultCollectionOwners', this.persistedDefaultCollectionOwners);

    this.mainState.setState(
      'collectionListDisplayPreferences',
      this.normalizeCollectionListDisplayPreferences(settings.collectionListDisplayPreferences ?? {})
    );

    const collectionFeaturePreferences =
      parseCollectionFeaturePreferences(settings.collectionFeaturePreferences) ??
      DEFAULT_COLLECTION_FEATURE_PREFERENCES;
    this.mainState.setState('collectionFeaturePreferences', collectionFeaturePreferences);
    this.cacheCollectionFeaturePreferences(collectionFeaturePreferences);
  }

  private normalizeCollectionListDisplayPreferences(
    preferences: Partial<CollectionListDisplayPreferencesModel>
  ): CollectionListDisplayPreferencesModel {
    const preferredRating = COLLECTION_LIST_DISPLAY_RATINGS.find((rating) => rating === preferences.preferredRating);
    return {
      showYear:
        typeof preferences.showYear === 'boolean'
          ? preferences.showYear
          : DEFAULT_COLLECTION_LIST_DISPLAY_PREFERENCES.showYear,
      showSharedIcon:
        typeof preferences.showSharedIcon === 'boolean'
          ? preferences.showSharedIcon
          : DEFAULT_COLLECTION_LIST_DISPLAY_PREFERENCES.showSharedIcon,
      preferredRating: preferredRating ?? DEFAULT_COLLECTION_LIST_DISPLAY_PREFERENCES.preferredRating,
      imdbRatingFallback:
        typeof preferences.imdbRatingFallback === 'boolean'
          ? preferences.imdbRatingFallback
          : DEFAULT_COLLECTION_LIST_DISPLAY_PREFERENCES.imdbRatingFallback,
    };
  }

  public storeFormData(formData: SettingsModel): void {
    const previousSensitiveDataStorage = this.mainState.state.sensitiveDataStorage();
    this.mainState.setState('sensitiveDataStorage', formData.sensitiveDataStorage);
    this.mainState.setState('clearLocalStorageAfterLogout', formData.clearLocalStorageAfterLogout);
    this.mainState.setState('animatedBackground', formData.animatedBackground);
    this.mainState.setState('backgroundAnimation', formData.backgroundAnimation);
    this.mainState.setState('language', formData.language);
    this.themeState.setState('theme', formData.theme);

    this.webstorage.setItem(STORAGE_SENSITIVE_DATA_STORAGE, formData.sensitiveDataStorage);
    this.webstorage.setItem(STORAGE_CLEAR_LOCAL_STORAGE_AFTER_LOGOUT, String(formData.clearLocalStorageAfterLogout));
    if (previousSensitiveDataStorage !== formData.sensitiveDataStorage) {
      this.webstorage.setItem(
        STORAGE_COLLECTION_FEATURE_PREFERENCES,
        JSON.stringify(this.mainState.state.collectionFeaturePreferences()),
        formData.sensitiveDataStorage
      );
      this.webstorage.removeItem(STORAGE_COLLECTION_FEATURE_PREFERENCES, previousSensitiveDataStorage);
    }
    this.ngxSignalTranslate.setLanguage(formData.language);

    this.saveSettings({
      theme: formData.theme,
      animatedBackground: formData.animatedBackground,
      backgroundAnimation: formData.backgroundAnimation,
      language: formData.language,
    });
  }

  private saveSettings(userSettings: UserSettingsApiRequestModel): void {
    this.writes
      .run(() => this.sharedApi.updateUserSettings(userSettings))
      .pipe(
        tap(() => this.notifySaved()),
        catchError(() => EMPTY),
        takeUntilDestroyed(this.destroyRef)
      )
      .subscribe();
  }

  private notifySaved(): void {
    this.toastState.setState('message', this.ngxSignalTranslate.translate('Toast.SettingsSaved'));
  }

  public storeDefaultCollectionOwners(
    defaultCollectionOwners: UserSettingsApiRequestModel['defaultCollectionOwners']
  ): void {
    const defaults = defaultCollectionOwners ?? [];
    this.mainState.setState('defaultCollectionOwners', defaults);
    this.ownerQueue.push(defaults);
    this.writes
      .run(() => this.sharedApi.updateUserSettings({ defaultCollectionOwners: this.ownerQueue[0] }))
      .pipe(
        tap({
          complete: () => {
            this.persistedDefaultCollectionOwners = this.ownerQueue[0];
            this.notifySaved();
          },
        }),
        catchError(() => {
          if (this.ownerQueue.length === 1) {
            this.mainState.setState('defaultCollectionOwners', this.persistedDefaultCollectionOwners);
          }
          return EMPTY;
        }),
        finalize(() => this.ownerQueue.shift()),
        takeUntilDestroyed(this.destroyRef)
      )
      .subscribe();
  }

  public removeDefaultCollectionOwner(ownerUserShareCode: string): void {
    const withoutOwner = (defaults: CollectionOwnerDefaultModel[]) =>
      defaults.filter((ownerDefault) => ownerDefault.ownerUserShareCode !== ownerUserShareCode);
    // Include the in-flight snapshot so its acknowledgement cannot restore a revoked default.
    this.ownerQueue = this.ownerQueue.map(withoutOwner);
    this.persistedDefaultCollectionOwners = withoutOwner(this.persistedDefaultCollectionOwners);
    this.mainState.setState('defaultCollectionOwners', withoutOwner(this.mainState.state.defaultCollectionOwners()));
  }

  public storeCollectionListDisplayPreferences(preferences: CollectionListDisplayPreferencesModel): void {
    this.mainState.setState('collectionListDisplayPreferences', preferences);
    this.saveSettings({ collectionListDisplayPreferences: preferences });
  }

  public storeCollectionFeaturePreferences(preferences: CollectionFeaturePreferencesModel): void {
    const normalized = parseCollectionFeaturePreferences(preferences) ?? DEFAULT_COLLECTION_FEATURE_PREFERENCES;
    this.mainState.setState('collectionFeaturePreferences', normalized);
    this.cacheCollectionFeaturePreferences(normalized);

    this.saveSettings({ collectionFeaturePreferences: normalized });
  }

  private cacheCollectionFeaturePreferences(preferences: CollectionFeaturePreferencesModel): void {
    this.webstorage.setItem(
      STORAGE_COLLECTION_FEATURE_PREFERENCES,
      JSON.stringify(preferences),
      this.mainState.state.sensitiveDataStorage()
    );
  }
}
