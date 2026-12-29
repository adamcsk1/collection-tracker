import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { initialMainState, mainStateToken, type MainState } from '../main/main-store';
import { SettingsModel } from './settings-model';
import { initialToastState, toastStateToken } from '@components/toast/toast-store';
import { ApiService } from '@services/api/api-service';
import { apiStateToken, initialApiState } from '@services/api/api-store';
import { SharedApiService } from '@services/api/shared-api-service';
import { initialThemeState, themeStateToken } from '@services/theme/theme-store';
import { WebstorageService } from '@services/webstorage/webstorage-service';
import {
  STORAGE_CLEAR_LOCAL_STORAGE_AFTER_LOGOUT,
  STORAGE_COLLECTION_FEATURE_PREFERENCES,
  STORAGE_SENSITIVE_DATA_STORAGE,
} from '@shared/constants/storage-const';
import { NgxSignalTranslateService } from 'ngx-signal-translate';
import { NgxSimpleSignalStoreService, provideStore } from 'ngx-simple-signal-store';
import { firstValueFrom, of, Subject, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { SettingsService } from './settings-service';
import { SettingsWriteQueue } from './settings-write-queue';
import { initialSharesState, sharesStateToken, type SharesState } from '../shares/shares-store';

const buildFormData = (overrides: Partial<SettingsModel> = {}): SettingsModel => ({
  sensitiveDataStorage: 'local',
  clearLocalStorageAfterLogout: false,
  animatedBackground: true,
  backgroundAnimation: true,
  language: 'en',
  theme: 'dark',
  ...overrides,
});

describe('SettingsService', () => {
  let service: SettingsService;
  let router: { navigate: ReturnType<typeof vi.fn> };
  let webstorage: {
    getItem: ReturnType<typeof vi.fn>;
    setItem: ReturnType<typeof vi.fn>;
    removeItem: ReturnType<typeof vi.fn>;
  };
  let api: {
    getUserSettings: ReturnType<typeof vi.fn>;
    getAiAvailable: ReturnType<typeof vi.fn>;
    getShares: ReturnType<typeof vi.fn>;
  };
  let sharedApi: { updateUserSettings: ReturnType<typeof vi.fn> };
  let translate: { translate: ReturnType<typeof vi.fn>; setLanguage: ReturnType<typeof vi.fn> };
  let mainState: NgxSimpleSignalStoreService<MainState>;
  let sharesState: NgxSimpleSignalStoreService<SharesState>;

  beforeEach(() => {
    router = { navigate: vi.fn() };
    webstorage = { getItem: vi.fn(() => null), setItem: vi.fn(), removeItem: vi.fn() };
    api = {
      getUserSettings: vi.fn(() => of({})),
      getAiAvailable: vi.fn(() => of({ aiAvailable: false })),
      getShares: vi.fn(() => of({ userShareCode: 'code', outgoing: [], incoming: [] })),
    };
    sharedApi = { updateUserSettings: vi.fn(() => of(void 0)) };
    translate = { translate: vi.fn((value: string) => value), setLanguage: vi.fn() };

    TestBed.configureTestingModule({
      providers: [
        SettingsService,
        { provide: Router, useValue: router },
        { provide: ApiService, useValue: api },
        { provide: SharedApiService, useValue: sharedApi },
        { provide: WebstorageService, useValue: webstorage },
        { provide: NgxSignalTranslateService, useValue: translate },
        provideStore(initialMainState, mainStateToken),
        provideStore(initialThemeState, themeStateToken),
        provideStore(initialApiState, apiStateToken),
        provideStore(initialSharesState, sharesStateToken),
        provideStore(initialToastState, toastStateToken),
      ],
    });

    service = TestBed.inject(SettingsService);
    mainState = TestBed.inject(mainStateToken);
    sharesState = TestBed.inject(sharesStateToken);
  });

  it('stores form data, syncs settings to the API', () => {
    const formData = buildFormData({ sensitiveDataStorage: 'session' });

    service.storeFormData(formData);

    expect(webstorage.setItem).toHaveBeenCalledWith(STORAGE_SENSITIVE_DATA_STORAGE, 'session');
    expect(webstorage.setItem).toHaveBeenCalledWith(
      STORAGE_COLLECTION_FEATURE_PREFERENCES,
      JSON.stringify(initialMainState.collectionFeaturePreferences),
      'session'
    );
    expect(webstorage.removeItem).toHaveBeenCalledWith(STORAGE_COLLECTION_FEATURE_PREFERENCES, 'local');
    expect(sharedApi.updateUserSettings).toHaveBeenCalledWith({
      theme: 'dark',
      animatedBackground: true,
      backgroundAnimation: true,
      language: 'en',
    });
    expect(translate.setLanguage).toHaveBeenCalledWith('en');
    expect(TestBed.inject(toastStateToken).state.message()).toBe('Toast.SettingsSaved');
  });

  it('does not announce a failed settings save', () => {
    sharedApi.updateUserSettings.mockReturnValueOnce(throwError(() => new Error('network')));
    service.storeFormData(buildFormData());
    expect(TestBed.inject(toastStateToken).state.message()).toBe(initialToastState.message);
  });

  it('writes all configuration values to storage', () => {
    const formData = buildFormData({
      clearLocalStorageAfterLogout: true,
      animatedBackground: false,
    });

    service.storeFormData(formData);

    expect(webstorage.setItem).toHaveBeenCalledWith(STORAGE_CLEAR_LOCAL_STORAGE_AFTER_LOGOUT, 'true');
    expect(sharedApi.updateUserSettings).toHaveBeenCalledWith({
      theme: 'dark',
      animatedBackground: false,
      language: 'en',
      backgroundAnimation: true,
    });
  });

  it('moves the feature cache from session storage to local storage when the mode changes', () => {
    const preferences = {
      books: true,
      music: true,
      wishlist: false,
      upNext: true,
      tracking: true,
    };
    mainState.setState('sensitiveDataStorage', 'session');
    mainState.setState('collectionFeaturePreferences', preferences);

    service.storeFormData(buildFormData({ sensitiveDataStorage: 'local' }));

    expect(webstorage.setItem).toHaveBeenCalledWith(
      STORAGE_COLLECTION_FEATURE_PREFERENCES,
      JSON.stringify(preferences),
      'local'
    );
    expect(webstorage.removeItem).toHaveBeenCalledWith(STORAGE_COLLECTION_FEATURE_PREFERENCES, 'session');
  });

  it('shares the settings read with navigation without waiting for AI or replaying old preferences', () => {
    const settings = new Subject<{ backgroundAnimation: boolean }>();
    const availability = new Subject<{ aiAvailable: boolean }>();
    api.getUserSettings.mockReturnValue(settings);
    api.getAiAvailable.mockReturnValue(availability);
    const ready = vi.fn(() => mainState.state.backgroundAnimation());

    service.preloadUserSettings().subscribe();
    const navigation = service.ensureUserSettingsLoaded();
    expect(service.ensureUserSettingsLoaded()).toBe(navigation);
    navigation.subscribe(ready);
    expect(ready).not.toHaveBeenCalled();

    settings.next({ backgroundAnimation: false });
    settings.complete();
    expect(ready).toHaveReturnedWith(false);
    expect(api.getShares).not.toHaveBeenCalled();

    service.storeFormData(buildFormData({ backgroundAnimation: true }));
    service.ensureUserSettingsLoaded().subscribe(ready);
    expect(ready).toHaveLastReturnedWith(true);
    expect(api.getUserSettings).toHaveBeenCalledOnce();
    availability.complete();
  });

  it('retries a failed settings read on the next visit', async () => {
    api.getUserSettings.mockReturnValueOnce(throwError(() => new Error('network')));
    await expect(firstValueFrom(service.ensureUserSettingsLoaded())).rejects.toThrow('network');
    await expect(firstValueFrom(service.ensureUserSettingsLoaded())).resolves.toBeUndefined();
    expect(api.getUserSettings).toHaveBeenCalledTimes(2);
  });

  it('uses the post-import settings even when a previous read finishes last', () => {
    const initial = new Subject<{ backgroundAnimation: boolean }>();
    api.getUserSettings.mockReturnValueOnce(initial).mockReturnValueOnce(of({ backgroundAnimation: false }));
    service.preloadUserSettings().subscribe();
    service.preloadUserSettings(true).subscribe();
    initial.next({ backgroundAnimation: true });
    initial.complete();

    expect(mainState.state.backgroundAnimation()).toBe(false);
    expect(api.getUserSettings).toHaveBeenCalledTimes(2);
    expect(api.getAiAvailable).toHaveBeenCalledOnce();
  });

  it('resets omitted preferences after a full import and keeps defaults on the next edit', () => {
    api.getUserSettings.mockReturnValueOnce(
      of({
        theme: 'dark',
        animatedBackground: false,
        backgroundAnimation: false,
        collectionListDisplayPreferences: { showYear: false },
      })
    );
    service.preloadUserSettings().subscribe();
    expect(mainState.state.collectionListDisplayPreferences().showYear).toBe(false);
    service.preloadUserSettings(true).subscribe();
    const theme = TestBed.inject(themeStateToken).state.theme();
    expect(theme).toBe(initialThemeState.theme);
    expect(mainState.state.animatedBackground()).toBe(initialMainState.animatedBackground);
    expect(mainState.state.backgroundAnimation()).toBe(initialMainState.backgroundAnimation);
    const preferences = mainState.state.collectionListDisplayPreferences();
    expect(preferences).toEqual(initialMainState.collectionListDisplayPreferences);
    service.storeCollectionListDisplayPreferences({ ...preferences, showSharedIcon: false });
    expect(sharedApi.updateUserSettings).toHaveBeenCalledWith({
      collectionListDisplayPreferences: expect.objectContaining({ showYear: true, showSharedIcon: false }),
    });
  });

  it('preloads migrated settings from the API and leaves defaults for missing values', () => {
    api.getUserSettings.mockReturnValue(
      of({
        theme: 'dark',
      })
    );

    service.preloadUserSettings().subscribe();

    expect(translate.setLanguage).not.toHaveBeenCalled();
    expect(mainState.state.language()).toBe('en');
    expect(mainState.state.animatedBackground()).toBe(true);
    expect(mainState.state.backgroundAnimation()).toBe(true);
    expect(api.getAiAvailable).toHaveBeenCalled();
  });

  it('defaults missing animation settings to true after another user disabled motion', () => {
    mainState.setState('backgroundAnimation', false);
    api.getUserSettings.mockReturnValue(of({ animatedBackground: false }));

    service.preloadUserSettings().subscribe();

    expect(mainState.state.backgroundAnimation()).toBe(true);
    expect(mainState.state.animatedBackground()).toBe(false);
  });

  it.each([true, false])('preloads background animation %s independently of visibility', (backgroundAnimation) => {
    api.getUserSettings.mockReturnValue(of({ animatedBackground: false, backgroundAnimation }));

    service.preloadUserSettings().subscribe();

    expect(mainState.state.backgroundAnimation()).toBe(backgroundAnimation);
    expect(mainState.state.animatedBackground()).toBe(false);
  });

  it('stores a visible static background in state and the API', () => {
    service.storeFormData(buildFormData({ backgroundAnimation: false }));

    expect(mainState.state.animatedBackground()).toBe(true);
    expect(mainState.state.backgroundAnimation()).toBe(false);
    expect(sharedApi.updateUserSettings).toHaveBeenCalledWith({
      theme: 'dark',
      animatedBackground: true,
      backgroundAnimation: false,
      language: 'en',
    });
  });

  it('does not preload shares while a share mutation is pending', () => {
    sharesState.setState('mutating', true);

    service.preloadUserSettings().subscribe();

    expect(api.getShares).not.toHaveBeenCalled();
  });

  it('ignores a share preload superseded by another share request', () => {
    const staleShares = new Subject<{ userShareCode: string; outgoing: []; incoming: [] }>();
    api.getShares.mockReturnValueOnce(staleShares);

    service.preloadUserSettings().subscribe();
    sharesState.setState('requestId', sharesState.state.requestId() + 1);
    staleShares.next({ userShareCode: 'stale-code', outgoing: [], incoming: [] });
    staleShares.complete();

    expect(sharesState.state.loaded()).toBe(false);
    expect(sharesState.state.userShareCode()).toBe('');
  });

  it('preloads collection list display preferences from the API', () => {
    api.getUserSettings.mockReturnValue(
      of({
        defaultCollectionOwners: [{ listType: 'wishlist', contentType: 'movie', ownerUserShareCode: 'owner-code' }],
        collectionListDisplayPreferences: {
          showYear: false,
          showSharedIcon: false,
          preferredRating: 'metacritic',
          imdbRatingFallback: true,
        },
      })
    );

    service.preloadUserSettings().subscribe();

    expect(mainState.state.collectionListDisplayPreferences()).toEqual({
      showYear: false,
      showSharedIcon: false,
      preferredRating: 'metacritic',
      imdbRatingFallback: true,
    });
    expect(mainState.state.defaultCollectionOwners()).toEqual([
      { listType: 'wishlist', contentType: 'movie', ownerUserShareCode: 'owner-code' },
    ]);
  });

  it('uses collection list display defaults for invalid API preferences', () => {
    api.getUserSettings.mockReturnValue(
      of({
        collectionListDisplayPreferences: {
          showYear: 'invalid',
          showSharedIcon: 'invalid',
          preferredRating: 'invalid',
          imdbRatingFallback: 'invalid',
        },
      })
    );

    service.preloadUserSettings().subscribe();

    expect(mainState.state.collectionListDisplayPreferences()).toEqual(
      initialMainState.collectionListDisplayPreferences
    );
  });

  it('overrides cached collection feature preferences with API preferences', () => {
    const cachedPreferences = {
      books: true,
      music: true,
      wishlist: true,
      upNext: true,
      tracking: true,
    };
    const apiPreferences = {
      books: false,
      music: false,
      wishlist: false,
      upNext: true,
      tracking: true,
    };
    mainState.setState('collectionFeaturePreferences', cachedPreferences);
    api.getUserSettings.mockReturnValue(of({ collectionFeaturePreferences: apiPreferences }));

    service.preloadUserSettings().subscribe();

    expect(mainState.state.collectionFeaturePreferences()).toEqual(apiPreferences);
    expect(
      JSON.parse(
        webstorage.setItem.mock.calls.find((call) => call[0] === STORAGE_COLLECTION_FEATURE_PREFERENCES)?.[1] as string
      )
    ).toEqual(apiPreferences);
  });

  it('uses and caches default collection feature preferences when the API field is missing', () => {
    mainState.setState('collectionFeaturePreferences', {
      books: false,
      music: false,
      wishlist: false,
      upNext: false,
      tracking: false,
    });

    service.preloadUserSettings().subscribe();

    expect(mainState.state.collectionFeaturePreferences()).toEqual(initialMainState.collectionFeaturePreferences);
    expect(webstorage.setItem).toHaveBeenCalledWith(
      STORAGE_COLLECTION_FEATURE_PREFERENCES,
      JSON.stringify(initialMainState.collectionFeaturePreferences),
      'local'
    );
  });

  it('stores collection list display preferences', () => {
    const preferences = {
      showYear: false,
      showSharedIcon: true,
      preferredRating: 'user' as const,
      imdbRatingFallback: true,
    };

    service.storeCollectionListDisplayPreferences(preferences);

    expect(mainState.state.collectionListDisplayPreferences()).toEqual(preferences);
    expect(sharedApi.updateUserSettings).toHaveBeenCalledWith({ collectionListDisplayPreferences: preferences });
    expect(TestBed.inject(toastStateToken).state.message()).toBe('Toast.SettingsSaved');
  });

  it('stores, caches, and posts collection feature preferences', () => {
    const preferences = {
      books: true,
      music: true,
      wishlist: false,
      upNext: true,
      tracking: true,
    };

    service.storeCollectionFeaturePreferences(preferences);

    expect(mainState.state.collectionFeaturePreferences()).toEqual(preferences);
    expect(
      JSON.parse(
        webstorage.setItem.mock.calls.find((call) => call[0] === STORAGE_COLLECTION_FEATURE_PREFERENCES)?.[1] as string
      )
    ).toEqual(preferences);
    expect(sharedApi.updateUserSettings).toHaveBeenCalledWith({ collectionFeaturePreferences: preferences });
  });

  it('caches collection feature preferences in configured session storage', () => {
    const preferences = {
      books: false,
      music: false,
      wishlist: true,
      upNext: false,
      tracking: true,
    };
    mainState.setState('sensitiveDataStorage', 'session');

    service.storeCollectionFeaturePreferences(preferences);

    expect(
      JSON.parse(
        webstorage.setItem.mock.calls.find((call) => call[0] === STORAGE_COLLECTION_FEATURE_PREFERENCES)?.[1] as string
      )
    ).toEqual(preferences);
    expect(webstorage.setItem).toHaveBeenCalledWith(
      STORAGE_COLLECTION_FEATURE_PREFERENCES,
      expect.any(String),
      'session'
    );
  });

  it('dispatches display and basic settings in edit order while keeping the latest draft visible', () => {
    const first = new Subject<void>();
    const second = new Subject<void>();
    const third = new Subject<void>();
    sharedApi.updateUserSettings.mockReturnValueOnce(first).mockReturnValueOnce(second).mockReturnValueOnce(third);
    const display = initialMainState.collectionListDisplayPreferences;
    service.storeCollectionListDisplayPreferences({ ...display, showYear: true });
    service.storeCollectionListDisplayPreferences({ ...display, showYear: false });
    service.storeFormData(buildFormData({ backgroundAnimation: false }));
    service.storeFormData(buildFormData({ backgroundAnimation: true }));
    expect(mainState.state.collectionListDisplayPreferences().showYear).toBe(false);
    expect(sharedApi.updateUserSettings).toHaveBeenCalledExactlyOnceWith({
      collectionListDisplayPreferences: { ...display, showYear: true },
    });
    first.complete();
    expect(sharedApi.updateUserSettings).toHaveBeenLastCalledWith({
      collectionListDisplayPreferences: { ...display, showYear: false },
    });
    second.complete();
    expect(sharedApi.updateUserSettings).toHaveBeenLastCalledWith(
      expect.objectContaining({ backgroundAnimation: false })
    );
    third.error(new Error('rejected'));
    expect(sharedApi.updateUserSettings).toHaveBeenLastCalledWith(
      expect.objectContaining({ backgroundAnimation: true })
    );
    expect(sharedApi.updateUserSettings).toHaveBeenCalledTimes(4);
  });

  it('waits for queued preferences, owner defaults and ordinary saves before importing settings', () => {
    const writes = TestBed.inject(SettingsWriteQueue);
    const features = new Subject<void>();
    const owners = new Subject<void>();
    const form = new Subject<void>();
    const finalFeatures = new Subject<void>();
    const finalOwners = new Subject<void>();
    for (const save of [features, finalFeatures, owners, finalOwners, form])
      sharedApi.updateUserSettings.mockReturnValueOnce(save);
    service.storeCollectionFeaturePreferences(initialMainState.collectionFeaturePreferences);
    service.storeCollectionFeaturePreferences({ ...initialMainState.collectionFeaturePreferences, books: false });
    service.storeDefaultCollectionOwners([]);
    service.storeDefaultCollectionOwners([{ listType: 'library', contentType: 'series', ownerUserShareCode: 'owner' }]);
    service.storeFormData(buildFormData());
    const startImport = vi.fn();
    const cancelled = vi.fn();
    writes.waitForPendingSaves().subscribe(startImport);
    writes.waitForPendingSaves().subscribe(cancelled).unsubscribe();
    expect(sharedApi.updateUserSettings).toHaveBeenCalledTimes(1);
    features.complete();
    finalFeatures.complete();
    expect(sharedApi.updateUserSettings).toHaveBeenCalledTimes(3);
    owners.error(new Error('rejected'));
    finalOwners.complete();
    expect(sharedApi.updateUserSettings).toHaveBeenCalledTimes(5);
    expect(startImport).not.toHaveBeenCalled();
    form.complete();
    expect(startImport).toHaveBeenCalledOnce();
    expect(cancelled).not.toHaveBeenCalled();
    writes.waitForPendingSaves().subscribe(startImport);
    expect(startImport).toHaveBeenCalledTimes(2);
  });

  it('does not release an import between two feature writes', () => {
    const first = new Subject<void>();
    const last = new Subject<void>();
    sharedApi.updateUserSettings.mockReturnValueOnce(first).mockReturnValueOnce(last);
    service.storeCollectionFeaturePreferences(initialMainState.collectionFeaturePreferences);
    service.storeCollectionFeaturePreferences({ ...initialMainState.collectionFeaturePreferences, books: false });
    const ready = vi.fn();
    TestBed.inject(SettingsWriteQueue).waitForPendingSaves().subscribe(ready);
    first.complete();
    expect(ready).not.toHaveBeenCalled();
    last.error(new Error('failed'));
    expect(ready).toHaveBeenCalledOnce();
  });

  it('serializes default collection owner updates', () => {
    const firstUpdate = new Subject<void>();
    const firstDefaults = [{ listType: 'library' as const, contentType: 'movie' as const, ownerUserShareCode: 'one' }];
    const secondDefaults = [
      { listType: 'tracking' as const, contentType: 'series' as const, ownerUserShareCode: 'two' },
    ];
    sharedApi.updateUserSettings.mockReturnValueOnce(firstUpdate).mockReturnValueOnce(of(void 0));

    service.storeDefaultCollectionOwners(firstDefaults);
    service.storeDefaultCollectionOwners(secondDefaults);

    expect(sharedApi.updateUserSettings).toHaveBeenCalledTimes(1);
    firstUpdate.complete();
    expect(sharedApi.updateUserSettings).toHaveBeenLastCalledWith({ defaultCollectionOwners: secondDefaults });
    expect(mainState.state.defaultCollectionOwners()).toEqual(secondDefaults);
  });

  it('restores persisted default collection owners after a failed final update', () => {
    const persistedDefaults = [
      { listType: 'library' as const, contentType: 'movie' as const, ownerUserShareCode: 'persisted' },
    ];
    api.getUserSettings.mockReturnValue(of({ defaultCollectionOwners: persistedDefaults }));
    service.preloadUserSettings().subscribe();
    sharedApi.updateUserSettings.mockReturnValueOnce(throwError(() => new Error('network')));

    service.storeDefaultCollectionOwners([
      { listType: 'wishlist', contentType: 'movie', ownerUserShareCode: 'failed' },
    ]);

    expect(mainState.state.defaultCollectionOwners()).toEqual(persistedDefaults);
  });

  it('continues a queued default owner update after an earlier failure', () => {
    const firstUpdate = new Subject<void>();
    const secondDefaults = [{ listType: 'books' as const, contentType: 'book' as const, ownerUserShareCode: 'two' }];
    sharedApi.updateUserSettings.mockReturnValueOnce(firstUpdate).mockReturnValueOnce(of(void 0));

    service.storeDefaultCollectionOwners([{ listType: 'library', contentType: 'movie', ownerUserShareCode: 'one' }]);
    service.storeDefaultCollectionOwners(secondDefaults);
    firstUpdate.error(new Error('network'));

    expect(sharedApi.updateUserSettings).toHaveBeenCalledTimes(2);
    expect(mainState.state.defaultCollectionOwners()).toEqual(secondDefaults);
  });

  it('restores the latest successful default owner update when the next update fails', () => {
    const firstUpdate = new Subject<void>();
    const firstDefaults = [{ listType: 'library' as const, contentType: 'movie' as const, ownerUserShareCode: 'one' }];
    const secondDefaults = [
      { listType: 'tracking' as const, contentType: 'series' as const, ownerUserShareCode: 'two' },
    ];
    sharedApi.updateUserSettings
      .mockReturnValueOnce(firstUpdate)
      .mockReturnValueOnce(throwError(() => new Error('network')));

    service.storeDefaultCollectionOwners(firstDefaults);
    service.storeDefaultCollectionOwners(secondDefaults);
    firstUpdate.complete();

    expect(mainState.state.defaultCollectionOwners()).toEqual(firstDefaults);
  });

  it('allows defaults for an owner after the owner shares again', () => {
    const defaults = [
      { listType: 'library' as const, contentType: 'movie' as const, ownerUserShareCode: 'owner-code' },
    ];

    service.removeDefaultCollectionOwner('owner-code');
    service.storeDefaultCollectionOwners(defaults);

    expect(sharedApi.updateUserSettings).toHaveBeenCalledWith({ defaultCollectionOwners: defaults });
    expect(mainState.state.defaultCollectionOwners()).toEqual(defaults);
  });

  it('does not restore an acknowledged pre-revocation save when a re-share save fails', () => {
    const inFlightUpdate = new Subject<void>();
    const staleDefaults = [
      { listType: 'library' as const, contentType: 'movie' as const, ownerUserShareCode: 'owner-code' },
    ];
    sharedApi.updateUserSettings
      .mockReturnValueOnce(inFlightUpdate)
      .mockReturnValueOnce(throwError(() => new Error('network')));

    service.storeDefaultCollectionOwners(staleDefaults);
    service.removeDefaultCollectionOwner('owner-code');
    service.storeDefaultCollectionOwners(staleDefaults);
    inFlightUpdate.complete();

    expect(sharedApi.updateUserSettings).toHaveBeenCalledTimes(2);
    expect(mainState.state.defaultCollectionOwners()).toEqual([]);
  });

  it('removes revoked defaults from queued saves even when the owner shares again before dispatch', () => {
    const pending = new Subject<void>();
    const revoked = { listType: 'library' as const, contentType: 'movie' as const, ownerUserShareCode: 'old' };
    const kept = { listType: 'music' as const, contentType: 'album' as const, ownerUserShareCode: 'kept' };
    sharedApi.updateUserSettings.mockReturnValueOnce(pending);
    service.storeDefaultCollectionOwners([revoked]);
    service.storeDefaultCollectionOwners([revoked, kept]);
    service.removeDefaultCollectionOwner('old');
    expect(mainState.state.defaultCollectionOwners()).toEqual([kept]);
    service.storeDefaultCollectionOwners([kept, revoked]);
    pending.complete();
    expect(sharedApi.updateUserSettings.mock.calls).toEqual([
      [{ defaultCollectionOwners: [revoked] }],
      [{ defaultCollectionOwners: [kept] }],
      [{ defaultCollectionOwners: [kept, revoked] }],
    ]);
  });

  it('serializes collection feature preference updates', () => {
    const firstUpdate = new Subject<void>();
    const firstPreferences = {
      books: true,
      music: true,
      wishlist: false,
      upNext: true,
      tracking: true,
    };
    const secondPreferences = { ...firstPreferences, upNext: false };
    sharedApi.updateUserSettings.mockReturnValueOnce(firstUpdate).mockReturnValueOnce(of(void 0));

    service.storeCollectionFeaturePreferences(firstPreferences);
    service.storeCollectionFeaturePreferences(secondPreferences);

    expect(sharedApi.updateUserSettings).toHaveBeenCalledTimes(1);
    firstUpdate.complete();
    expect(sharedApi.updateUserSettings).toHaveBeenCalledTimes(2);
    expect(sharedApi.updateUserSettings).toHaveBeenLastCalledWith({
      collectionFeaturePreferences: secondPreferences,
    });
  });

  it('continues serialized collection feature preference updates after an error', () => {
    const firstPreferences = {
      books: true,
      music: true,
      wishlist: false,
      upNext: true,
      tracking: true,
    };
    const secondPreferences = { ...firstPreferences, upNext: false };
    sharedApi.updateUserSettings
      .mockReturnValueOnce(throwError(() => new Error('network')))
      .mockReturnValueOnce(of(void 0));

    service.storeCollectionFeaturePreferences(firstPreferences);
    service.storeCollectionFeaturePreferences(secondPreferences);

    expect(sharedApi.updateUserSettings).toHaveBeenCalledTimes(2);
    expect(sharedApi.updateUserSettings).toHaveBeenLastCalledWith({
      collectionFeaturePreferences: secondPreferences,
    });
  });

  it('updates AI availability when preloaded AI availability reports unavailable', () => {
    mainState.setState('aiAvailable', true);
    api.getAiAvailable.mockReturnValue(of({ aiAvailable: false }));

    service.preloadUserSettings().subscribe();

    expect(mainState.state.aiAvailable()).toBe(false);
  });

  it('updates AI availability when AI availability check fails', () => {
    mainState.setState('aiAvailable', true);
    api.getAiAvailable.mockReturnValue(throwError(() => new Error('network')));

    service.preloadUserSettings().subscribe();

    expect(mainState.state.aiAvailable()).toBe(false);
  });
});
