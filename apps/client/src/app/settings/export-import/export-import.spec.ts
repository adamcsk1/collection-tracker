import { ComponentFixture, TestBed } from '@angular/core/testing';
import { initialMainCollectionState, mainCollectionStateToken } from '../../main/main-collection-store';
import { TagManagementModel } from '../tag-management/tag-management-model';
import { initialToastState, toastStateToken, type ToastState } from '@components/toast/toast-store';
import { apiStateToken, initialApiState } from '@services/api/api-store';
import { ApiService } from '@services/api/api-service';
import { ConfirmService } from '@services/confirm-service';
import { NgxSignalTranslateService } from 'ngx-signal-translate';
import { NgxSimpleSignalStoreService, provideStore } from 'ngx-simple-signal-store';
import { of, Subject, throwError } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ExportImport } from './export-import';
import { SettingsService } from '../settings-service';
import { SettingsWriteQueue } from '../settings-write-queue';
import { TagManagementService } from '../tag-management/tag-management-service';
import {
  initialTagManagementState,
  tagManagementStateToken,
  type TagManagementState,
} from '../../tag-management/tag-management-store';
import { UserExportApiResponseModel } from '@shared/models/api-model';

const buildTagManagement = (
  tag: string,
  overrides: Partial<TagManagementModel[number]>
): TagManagementModel[number] => ({
  tag,
  color: null,
  useForImageBorder: false,
  useForTextColor: false,
  useForImageBadge: false,
  weight: 0,
  ...overrides,
});

const mockExportResponse: UserExportApiResponseModel = {
  type: 'collection-tracker-export',
  version: 11,
  userSettings: { theme: 'dark' },
  collectionItems: [
    {
      image: 'img.jpg',
      title: 'Movie',
      titleLower: 'movie',
      genre: ['Action'],
      IMDbId: 'tt123',
      externalProvider: 'omdb',
      externalItemId: 'tt123',
      tags: ['#movie'],
      year: '2020',
      rate: '8.0',
      rottenTomatoesRate: '90',
      metacriticRate: '85',
      userRate: 9.0,
      hash: 'hash1',
      actors: 'Actor',
      plot: 'Plot',
      listType: 'library',
      contentType: 'movie',
      favorite: false,
      watchedAt: null,
      ownerShareCode: 'own-code',
    },
    {
      image: 'img2.jpg',
      title: 'Tracker Movie',
      titleLower: 'tracker movie',
      genre: ['Drama'],
      IMDbId: 'tt124',
      externalProvider: 'omdb',
      externalItemId: 'tt124',
      tags: ['#movie'],
      year: '2021',
      rate: '9.0',
      rottenTomatoesRate: '95',
      metacriticRate: '90',
      userRate: 10.0,
      hash: 'hash2',
      actors: 'Actor',
      plot: 'Plot',
      listType: 'tracking',
      contentType: 'movie',
      favorite: false,
      watchedAt: null,
      ownerShareCode: 'own-code',
    },
  ],
  tagManagement: [buildTagManagement('#movie', { color: '#111111' })],
  trackingData: {},
};

describe('ExportImport component', () => {
  let fixture: ComponentFixture<ExportImport>;
  let component: ExportImport;
  let tagManagementState: NgxSimpleSignalStoreService<TagManagementState>;
  let toastState: NgxSimpleSignalStoreService<ToastState>;
  let tagManagementService: TagManagementService;
  let settingsService: { preloadUserSettings: ReturnType<typeof vi.fn> };
  let api: {
    getUserTagManagement: ReturnType<typeof vi.fn>;
    updateUserTagManagement: ReturnType<typeof vi.fn>;
    getUserExport: ReturnType<typeof vi.fn>;
    importUserExport: ReturnType<typeof vi.fn>;
    importCollectionItems: ReturnType<typeof vi.fn>;
  };
  let confirm: { open: ReturnType<typeof vi.fn> };

  const createComponent = () => {
    fixture = TestBed.createComponent(ExportImport);
    component = fixture.componentInstance;
    fixture.detectChanges();
  };

  beforeEach(() => {
    delete (window as { CollectionTrackerInterface?: unknown }).CollectionTrackerInterface;
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: vi.fn(() => 'blob:export') });
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: vi.fn() });
    HTMLAnchorElement.prototype.click = vi.fn();
    settingsService = { preloadUserSettings: vi.fn(() => of(void 0)) };
    api = {
      getUserTagManagement: vi.fn(() => of(tagManagementState.state.configs())),
      updateUserTagManagement: vi.fn((configs: TagManagementModel) => of(configs)),
      getUserExport: vi.fn(() => of(mockExportResponse)),
      importUserExport: vi.fn(() =>
        of({
          importedCollectionItems: 2,
          importedTagManagement: 1,
          importedTrackingSeasons: 0,
          importedTrackingCompletedEpisodes: 0,
        })
      ),
      importCollectionItems: vi.fn(() => of({ totalCount: 2, importedCount: 1, skippedCount: 1, errorCount: 0 })),
    };
    confirm = { open: vi.fn(() => of(true)) };

    TestBed.configureTestingModule({
      imports: [ExportImport],
      providers: [
        { provide: NgxSignalTranslateService, useValue: { translate: (value: string) => value } },
        { provide: SettingsService, useValue: settingsService },
        { provide: ApiService, useValue: api },
        { provide: ConfirmService, useValue: confirm },
        provideStore(initialMainCollectionState, mainCollectionStateToken),
        provideStore(initialApiState, apiStateToken),
        provideStore(initialToastState, toastStateToken),
        provideStore(initialTagManagementState, tagManagementStateToken),
      ],
    });

    tagManagementState = TestBed.inject(tagManagementStateToken);
    tagManagementService = TestBed.inject(TagManagementService);
    vi.spyOn(tagManagementService, 'preloadUserTagManagement');
    toastState = TestBed.inject(toastStateToken);
  });

  it('renders each explanation as a translated article callout', () => {
    createComponent();

    const calloutTestIds = [
      'export-import-info',
      'collection-data-export-info',
      'collection-data-import-info',
      'collection-items-imdb-id-import-info',
      'tag-management-export-import-info',
    ];

    for (const testId of calloutTestIds) {
      const callout = fixture.nativeElement.querySelector(`[data-test-id="${testId}"]`);

      expect(callout.querySelector('aside').getAttribute('role')).toBe('note');
      expect(callout.querySelector('.material-icons').textContent.trim()).toBe('article');
      expect(callout.textContent).toContain('Message.');
    }
  });

  it('exports collection data JSON', async () => {
    createComponent();
    component['onExportCollectionData']();

    const blob = vi.mocked(URL.createObjectURL).mock.calls[0][0] as Blob;
    await expect(blob.text().then((source) => JSON.parse(source))).resolves.toEqual(mockExportResponse);
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:export');
    expect(toastState.state.message()).toBe('');
  });

  it('exports collection data through the companion app bridge when available', () => {
    const saveDownload = vi.fn(() => true);
    window.CollectionTrackerInterface = { saveDownload };
    createComponent();

    component['onExportCollectionData']();

    expect(saveDownload).toHaveBeenCalledWith('collection-tracker-export.json', 'application/json', expect.any(String));
    expect(URL.createObjectURL).not.toHaveBeenCalled();
    expect(toastState.state.message()).toBe('');
  });

  it('shows export error toast when API fails', () => {
    api.getUserExport.mockReturnValueOnce(throwError(() => new Error('fail')));
    createComponent();

    component['onExportCollectionData']();

    expect(toastState.state.message()).toBe('Toast.ExportError');
  });

  it('imports collection data after confirmation', () => {
    confirm.open.mockReturnValueOnce(of(true));
    createComponent();
    const source = JSON.stringify(mockExportResponse);

    component['importCollectionData'](source);

    expect(confirm.open).toHaveBeenCalledWith('Confirm.ImportCollectionData', {
      destructive: true,
      confirmationText: 'Dialog.Scope.CollectionData',
    });
    expect(api.importUserExport).toHaveBeenCalledWith(mockExportResponse);
    expect(settingsService.preloadUserSettings).toHaveBeenCalledExactlyOnceWith(true);
    expect(tagManagementService.preloadUserTagManagement).toHaveBeenCalledExactlyOnceWith(true);
    expect(toastState.state.message()).toBe('Toast.CollectionDataImported');
  });

  it.each([false, true])('waits for pending saves before sending the import (left page: %s)', (destroyed) => {
    const ready = new Subject<void>();
    TestBed.inject(SettingsWriteQueue)
      .run(() => ready)
      .subscribe();
    createComponent();
    component['importCollectionData'](JSON.stringify(mockExportResponse));
    expect(api.importUserExport).not.toHaveBeenCalled();
    if (destroyed) fixture.destroy();
    ready.next();
    ready.complete();
    expect(api.importUserExport).toHaveBeenCalledTimes(destroyed ? 0 : 1);
    expect(settingsService.preloadUserSettings).toHaveBeenCalledTimes(destroyed ? 0 : 1);
  });

  it('finishes the tag-only replacement before dispatching a full import', () => {
    const loading = new Subject<TagManagementModel>();
    const pending = new Subject<TagManagementModel>();
    api.updateUserTagManagement.mockReturnValueOnce(pending);
    api.getUserTagManagement.mockReturnValueOnce(loading).mockReturnValueOnce(of(mockExportResponse.tagManagement));
    const draft = [buildTagManagement('#draft', {})];
    createComponent();
    component['importTagManagement'](
      JSON.stringify({ type: 'collection-tracker-tag-management', version: 1, tagManagement: draft })
    );
    component['importCollectionData'](JSON.stringify(mockExportResponse));
    expect(api.updateUserTagManagement).not.toHaveBeenCalled();
    expect(api.importUserExport).not.toHaveBeenCalled();
    loading.next([]);
    loading.complete();
    expect(api.updateUserTagManagement).toHaveBeenCalledExactlyOnceWith(draft);
    expect(api.importUserExport).not.toHaveBeenCalled();
    pending.next(draft);
    pending.complete();
    expect(api.importUserExport).toHaveBeenCalledExactlyOnceWith(mockExportResponse);
    expect(tagManagementState.state.configs()).toEqual(mockExportResponse.tagManagement);
    expect(toastState.state.message()).toBe('Toast.CollectionDataImported');
  });

  it.each(['loading', 'confirming', 'saving'])('leaves a tag merge while %s', (phase) => {
    const loading = new Subject<TagManagementModel>();
    const confirming = new Subject<boolean>();
    const saving = new Subject<TagManagementModel>();
    const saved = [buildTagManagement('#existing', { weight: 1 })];
    const imported = [buildTagManagement('#existing', { weight: 2 })];
    api.getUserTagManagement.mockReturnValueOnce(loading);
    api.updateUserTagManagement.mockReturnValueOnce(saving);
    confirm.open.mockReturnValueOnce(confirming);
    createComponent();
    component['importTagManagement'](
      JSON.stringify({ type: 'collection-tracker-tag-management', version: 1, tagManagement: imported })
    );
    if (phase === 'loading') fixture.destroy();
    loading.next(saved);
    loading.complete();
    expect(confirm.open).toHaveBeenCalledTimes(phase === 'loading' ? 0 : 1);
    if (phase === 'confirming') fixture.destroy();
    confirming.next(true);
    confirming.complete();
    if (phase === 'saving') fixture.destroy();
    expect(api.updateUserTagManagement).toHaveBeenCalledTimes(phase === 'saving' ? 1 : 0);
    saving.next(imported);
    saving.complete();
    expect(tagManagementService.confirmedConfigs).toEqual(phase === 'saving' ? imported : saved);
    const ready = vi.fn();
    TestBed.inject(SettingsWriteQueue).waitForPendingSaves().subscribe(ready);
    expect(ready).toHaveBeenCalledOnce();
  });

  it('refreshes both caches and the collection after navigating away from a dispatched import', () => {
    const pending = new Subject<void>();
    const reload = new Subject<TagManagementModel>();
    const collection = TestBed.inject(mainCollectionStateToken);
    const ready = vi.fn();
    api.importUserExport.mockReturnValueOnce(pending);
    api.getUserTagManagement.mockReturnValueOnce(of([buildTagManagement('#draft', {})])).mockReturnValueOnce(reload);
    tagManagementService.preloadUserTagManagement().subscribe();
    createComponent();
    component['importCollectionData'](JSON.stringify(mockExportResponse));
    fixture.destroy();
    TestBed.inject(SettingsWriteQueue).waitForPendingSaves().subscribe(ready);
    pending.next();
    pending.complete();
    expect(settingsService.preloadUserSettings).toHaveBeenCalledExactlyOnceWith(true);
    expect(ready).not.toHaveBeenCalled();
    reload.next(mockExportResponse.tagManagement);
    reload.complete();
    expect(ready).toHaveBeenCalledOnce();
    tagManagementService.preloadUserTagManagement().subscribe();
    expect(api.getUserTagManagement).toHaveBeenCalledTimes(2);
    expect(tagManagementState.state.configs()).toEqual(mockExportResponse.tagManagement);
    expect(collection.state.reloadTrigger()).toBe(1);
  });

  it.each(['settings', 'tags'])('keeps the other reload subscribed when %s fail after import', (failed) => {
    const pending = new Subject<void>();
    const error = throwError(() => new Error('network'));
    settingsService.preloadUserSettings.mockReturnValueOnce(failed === 'settings' ? error : pending);
    vi.mocked(tagManagementService.preloadUserTagManagement).mockReturnValueOnce(failed === 'tags' ? error : pending);
    createComponent();
    component['importCollectionData'](JSON.stringify(mockExportResponse));
    expect(pending.observed).toBe(true);
    pending.next();
    pending.complete();
    expect(toastState.state.message()).toBe('Toast.CollectionDataImported');
  });

  it('does not import collection data when confirmation is cancelled', () => {
    confirm.open.mockReturnValueOnce(of(false));
    createComponent();

    component['importCollectionData'](JSON.stringify(mockExportResponse));

    expect(api.importUserExport).not.toHaveBeenCalled();
    expect(toastState.state.message()).toBe('');
  });

  it('shows collection data import error toast for invalid JSON', () => {
    createComponent();

    component['importCollectionData']('{bad json');

    expect(api.importUserExport).not.toHaveBeenCalled();
    expect(toastState.state.message()).toBe('Toast.CollectionDataImportError');
  });

  it('shows collection data import error toast when API fails', () => {
    confirm.open.mockReturnValueOnce(of(true));
    api.importUserExport.mockReturnValueOnce(throwError(() => new Error('fail')));
    createComponent();

    component['importCollectionData'](JSON.stringify(mockExportResponse));

    expect(toastState.state.message()).toBe('Toast.CollectionDataImportError');
  });

  it('imports collection items by IMDb ID source text', () => {
    createComponent();

    component['importCollectionItems']('tt0133093 tt0372784');

    expect(api.importCollectionItems).toHaveBeenCalledWith('tt0133093 tt0372784');
    expect(toastState.state.message()).toBe('Toast.CollectionItemsByIMDbIdImported');
  });

  it('shows collection items import error toast when API fails', () => {
    api.importCollectionItems.mockReturnValueOnce(throwError(() => new Error('fail')));
    createComponent();

    component['importCollectionItems']('tt0133093');

    expect(toastState.state.message()).toBe('Toast.CollectionItemsByIMDbIdImportError');
  });

  it('exports tag management JSON', async () => {
    createComponent();
    tagManagementState.setState('configs', [buildTagManagement('#movie', { color: '#123456' })]);

    component['onExportTagManagement']();

    const blob = vi.mocked(URL.createObjectURL).mock.calls[0][0] as Blob;
    await expect(blob.text().then((source) => JSON.parse(source))).resolves.toEqual({
      type: 'collection-tracker-tag-management',
      version: 1,
      tagManagement: [buildTagManagement('#movie', { color: '#123456' })],
    });
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:export');
    expect(toastState.state.message()).toBe('');
  });

  it('exports only confirmed tags after a pending save fails', async () => {
    const pending = new Subject<TagManagementModel>();
    const saved = [buildTagManagement('#saved', {})];
    api.getUserTagManagement.mockReturnValueOnce(of(saved));
    api.updateUserTagManagement.mockReturnValueOnce(pending);
    tagManagementService.preloadUserTagManagement().subscribe();
    tagManagementService.syncUserTagManagement([buildTagManagement('#draft', {})]).subscribe({ error: vi.fn() });
    createComponent();
    component['onExportTagManagement']();
    component['onExportCollectionData']();
    expect(URL.createObjectURL).not.toHaveBeenCalled();
    expect(api.getUserExport).not.toHaveBeenCalled();
    pending.error(new Error('rejected'));
    const blob = vi.mocked(URL.createObjectURL).mock.calls[0][0] as Blob;
    expect(JSON.parse(await blob.text()).tagManagement).toEqual(saved);
    expect(api.getUserExport).toHaveBeenCalledOnce();
  });

  it('waits for saved configs before exporting or merging tag-only data', async () => {
    const pending = new Subject<TagManagementModel>();
    api.getUserTagManagement.mockReturnValue(pending);
    createComponent();
    const saved = buildTagManagement('#saved', {});
    const added = buildTagManagement('#new', {});
    component['onExportTagManagement']();
    component['importTagManagement'](
      JSON.stringify({ type: 'collection-tracker-tag-management', version: 1, tagManagement: [added] })
    );
    expect(URL.createObjectURL).not.toHaveBeenCalled();
    expect(api.updateUserTagManagement).not.toHaveBeenCalled();
    pending.next([saved]);
    pending.complete();
    const blob = vi.mocked(URL.createObjectURL).mock.calls[0][0] as Blob;
    expect(JSON.parse(await blob.text()).tagManagement).toEqual([saved]);
    expect(api.updateUserTagManagement).toHaveBeenCalledExactlyOnceWith([saved, added]);
  });

  it('never exports or replaces configs from a failed read', () => {
    api.getUserTagManagement.mockReturnValue(throwError(() => new Error('network')));
    createComponent();
    component['onExportTagManagement']();
    component['importTagManagement'](
      JSON.stringify({
        type: 'collection-tracker-tag-management',
        version: 1,
        tagManagement: [buildTagManagement('#new', {})],
      })
    );
    expect(URL.createObjectURL).not.toHaveBeenCalled();
    expect(api.updateUserTagManagement).not.toHaveBeenCalled();
    expect(toastState.state.message()).toBe('Toast.TagManagementSyncError');
  });

  it('imports new tag management without overwriting existing configs', () => {
    createComponent();
    const existingConfig = buildTagManagement('#existing', { color: '#111111' });
    const newConfig = buildTagManagement('#new', { color: '#222222', useForImageBorder: true });
    tagManagementState.setState('configs', [existingConfig]);

    component['importTagManagement'](
      JSON.stringify({ type: 'collection-tracker-tag-management', version: 1, tagManagement: [newConfig] })
    );

    expect(api.updateUserTagManagement).toHaveBeenCalledWith([existingConfig, newConfig]);
    expect(toastState.state.message()).toBe('Toast.TagManagementImported');
  });

  it('shows import error toast for invalid import JSON', () => {
    createComponent();

    component['importTagManagement']('{bad json');

    expect(api.updateUserTagManagement).not.toHaveBeenCalled();
    expect(toastState.state.message()).toBe('Toast.TagManagementImportError');
  });

  it('overwrites conflicting imported configs when conflict overwrite is confirmed', () => {
    confirm.open.mockReturnValueOnce(of(true));
    createComponent();
    const existingConfig = buildTagManagement('#existing', { color: '#111111' });
    const importedExistingConfig = buildTagManagement('#existing', { color: '#999999', useForImageBorder: true });
    const newConfig = buildTagManagement('#new', { color: '#222222' });
    tagManagementState.setState('configs', [existingConfig]);

    component['importTagManagement'](
      JSON.stringify({
        type: 'collection-tracker-tag-management',
        version: 1,
        tagManagement: [importedExistingConfig, newConfig],
      })
    );

    expect(confirm.open).toHaveBeenCalledWith('Confirm.ImportTagManagementConflicts', {
      destructive: true,
      confirmationText: 'TagManagement',
    });
    expect(api.updateUserTagManagement).toHaveBeenCalledWith([importedExistingConfig, newConfig]);
    expect(toastState.state.message()).toBe('Toast.TagManagementImported');
  });

  it('skips conflicting imported configs when conflict overwrite is cancelled', () => {
    confirm.open.mockReturnValueOnce(of(false));
    createComponent();
    const existingConfig = buildTagManagement('#existing', { color: '#111111' });
    const importedExistingConfig = buildTagManagement('#existing', { color: '#999999', useForImageBorder: true });
    const newConfig = buildTagManagement('#new', { color: '#222222' });
    tagManagementState.setState('configs', [existingConfig]);

    component['importTagManagement'](
      JSON.stringify({
        type: 'collection-tracker-tag-management',
        version: 1,
        tagManagement: [importedExistingConfig, newConfig],
      })
    );

    expect(confirm.open).toHaveBeenCalledWith('Confirm.ImportTagManagementConflicts', {
      destructive: true,
      confirmationText: 'TagManagement',
    });
    expect(api.updateUserTagManagement).toHaveBeenCalledWith([existingConfig, newConfig]);
    expect(toastState.state.message()).toBe('Toast.TagManagementImported');
  });
});
