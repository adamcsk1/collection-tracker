import { ApplicationRef, Component, ElementRef, inject, signal, viewChild, ViewContainerRef } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { CollectionService } from '../../collection-service';
import { NewItemDialogService } from './new-item-dialog-service';
import { buildMetadataItem } from './metadata-item-util';
import {
  initialSpinnerLoadingState,
  spinnerLoadingStateToken,
  type SpinnerLoadingState,
} from '@components/spinner-loading/spinner-loading-store';
import { initialToastState, toastStateToken, type ToastState } from '@components/toast/toast-store';
import { ApiService } from '@services/api/api-service';
import { ExternalMetadataService } from '@services/external-metadata/external-metadata-service';
import { ExternalMetadataItemModel } from '@shared/models/external-metadata-model';
import { SelectInputModel } from '@shared/models/select-model';
import { PortalService } from '@services/portal-service';
import { MessageDialog } from '@components/message-dialog/message-dialog';
import { MESSAGE_DIALOG_COMPONENT } from '@services/message-dialog-const';
import { AlertService } from '@services/alert-service';
import { NgxSignalTranslateService } from 'ngx-signal-translate';
import { NgxSimpleSignalStoreService, provideStore } from 'ngx-simple-signal-store';
import { defer, firstValueFrom, of, throwError } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const buildSelectedContent = (overrides: Partial<ExternalMetadataItemModel> = {}): ExternalMetadataItemModel => ({
  provider: 'omdb',
  providerItemId: 'tt123',
  externalIds: [{ source: 'imdb', id: 'tt123' }],
  title: 'Title',
  year: '2020',
  contentType: 'movie',
  poster: 'poster-url',
  plot: 'Plot',
  actors: 'Actors',
  genres: ['Drama', 'Action'],
  ratings: [
    { source: 'Internet Movie Database', value: '9.0' },
    { source: 'Rotten Tomatoes', value: '96%' },
    { source: 'Metacritic', value: '85/100' },
  ],
  ...overrides,
});

const buildManualItem = () => ({
  title: 'Manual Title',
  IMDbId: 'tt1234567',
  year: '2020',
  rate: '8.5',
  rottenTomatoesRate: '95%',
  metacriticRate: '85/100',
  userRate: 9,
  image: 'image-url',
  genreText: 'Drama, Action',
  tagsText: '#tag1 tag2',
  actors: 'Actor One, Actor Two',
  plot: 'Plot text',
  contentType: 'movie' as const,
  progressCurrent: null,
  progressTotal: null,
});

const createResponse = (item: object) => of({ item });

describe('NewItemDialogService', () => {
  let service: NewItemDialogService;
  let api: {
    create: ReturnType<typeof vi.fn>;
    addCompletedItemByExternalId: ReturnType<typeof vi.fn>;
    addTrackingItemByExternalId: ReturnType<typeof vi.fn>;
    markAllTrackingCompletedByExternalId: ReturnType<typeof vi.fn>;
  };
  let externalMetadata: {
    matchedContent: ReturnType<typeof signal<SelectInputModel>>;
    completedSearchText: ReturnType<typeof signal<string>>;
    searchPending: ReturnType<typeof signal<boolean>>;
    getMatchedContents: ReturnType<typeof vi.fn>;
    getSelectedContent: ReturnType<typeof vi.fn>;
    getProviderReference: ReturnType<typeof vi.fn>;
  };
  let collection: { addCollectionItem: ReturnType<typeof vi.fn>; triggerReload: ReturnType<typeof vi.fn> };
  let spinnerStore: NgxSimpleSignalStoreService<SpinnerLoadingState>;
  let toastStore: NgxSimpleSignalStoreService<ToastState>;
  let portal: { close: ReturnType<typeof vi.fn> };
  let hostElement: HTMLElement;
  let translate: { translate: ReturnType<typeof vi.fn> };

  beforeEach(() => {
    api = {
      create: vi.fn(),
      addCompletedItemByExternalId: vi.fn(() =>
        of({
          item: {
            title: 'Title',
            IMDbId: 'tt123',
            externalProvider: 'omdb',
            externalItemId: 'tt123',
            listType: 'tracking',
          },
        })
      ),
      markAllTrackingCompletedByExternalId: vi.fn(),
      addTrackingItemByExternalId: vi.fn(() =>
        of({
          item: {
            title: 'Title',
            IMDbId: 'tt123',
            externalProvider: 'omdb',
            externalItemId: 'tt123',
            listType: 'tracking',
            watchedAt: '2026-01-01',
            tags: ['#series', '#completed'],
          },
        })
      ),
    };
    externalMetadata = {
      matchedContent: signal<SelectInputModel>([]),
      completedSearchText: signal(''),
      searchPending: signal(false),
      getMatchedContents: vi.fn(),
      getSelectedContent: vi.fn(),
      getProviderReference: vi.fn(),
    };
    collection = { addCollectionItem: vi.fn(), triggerReload: vi.fn() };
    portal = { close: vi.fn() };
    hostElement = document.createElement('div');
    translate = { translate: vi.fn((key) => `t:${key}`) };

    TestBed.configureTestingModule({
      providers: [
        NewItemDialogService,
        { provide: ElementRef, useValue: new ElementRef(hostElement) },
        { provide: ApiService, useValue: api },
        { provide: ExternalMetadataService, useValue: externalMetadata },
        { provide: CollectionService, useValue: collection },
        { provide: PortalService, useValue: portal },
        { provide: NgxSignalTranslateService, useValue: translate },
        provideStore(initialSpinnerLoadingState, spinnerLoadingStateToken),
        provideStore(initialToastState, toastStateToken),
      ],
    });

    service = TestBed.inject(NewItemDialogService);
    spinnerStore = TestBed.inject(spinnerLoadingStateToken);
    toastStore = TestBed.inject(toastStateToken);
  });

  it('search triggers external metadata lookup', () => {
    service.search('matrix');

    expect(externalMetadata.getMatchedContents).toHaveBeenCalledWith('matrix', null);
  });

  it('forwards whitespace input so pending searches are cancelled', () => {
    service.search('   ');

    expect(externalMetadata.getMatchedContents).toHaveBeenCalledWith('   ', null);
  });

  it('limits book searches to OpenLibrary', () => {
    service.search('dune', 'openlibrary');

    expect(externalMetadata.getMatchedContents).toHaveBeenCalledWith('dune', 'openlibrary');
  });

  it('keeps spinner visible while pending results are cleared', async () => {
    externalMetadata.searchPending.set(true);
    await TestBed.inject(ApplicationRef).whenStable();
    externalMetadata.matchedContent.set([]);

    expect(spinnerStore.state.show()).toBe(true);

    externalMetadata.searchPending.set(false);
    await TestBed.inject(ApplicationRef).whenStable();
    expect(spinnerStore.state.show()).toBe(false);
  });

  it('clears spinner when service is destroyed during a search', async () => {
    externalMetadata.searchPending.set(true);
    await TestBed.inject(ApplicationRef).whenStable();
    expect(spinnerStore.state.show()).toBe(true);

    TestBed.resetTestingModule();

    expect(spinnerStore.state.show()).toBe(false);
  });

  it('saves OpenLibrary books without coercing their content type', async () => {
    externalMetadata.getSelectedContent.mockReturnValue(
      of(
        null,
        buildSelectedContent({
          provider: 'openlibrary',
          providerItemId: 'isbn-9780441172719',
          externalIds: [{ source: 'isbn', id: '9780441172719' }],
          contentType: 'book',
        })
      ) as any
    );
    api.create.mockReturnValue(createResponse({ title: 'Title', listType: 'books' }));

    await firstValueFrom(service.save('openlibrary/isbn', null, '', 'close', { listType: 'books' }));

    expect(api.create).toHaveBeenCalledWith(
      expect.objectContaining({
        externalProvider: 'openlibrary',
        contentType: 'book',
        externalIds: [{ source: 'isbn', id: '9780441172719' }],
      }),
      undefined,
      'books'
    );
  });

  it('saves MusicBrainz albums to a shared music list with their provider identity', async () => {
    const mbid = '123e4567-e89b-12d3-a456-426614174000';
    externalMetadata.getSelectedContent.mockReturnValue(
      of(
        null,
        buildSelectedContent({
          provider: 'musicbrainz',
          providerItemId: mbid,
          externalIds: [{ source: 'musicbrainz', id: mbid }],
          contentType: 'album',
        })
      ) as any
    );
    api.create.mockReturnValue(createResponse({ title: 'Title', listType: 'music' }));

    await firstValueFrom(
      service.save(mbid, null, '', 'close', { listType: 'music', targetOwnerShareCode: 'owner-code' })
    );

    expect(api.create).toHaveBeenCalledWith(
      expect.objectContaining({
        IMDbId: undefined,
        externalProvider: 'musicbrainz',
        externalItemId: mbid,
        externalIds: [{ source: 'musicbrainz', id: mbid }],
        contentType: 'album',
      }),
      'owner-code',
      'music'
    );
  });

  it('returns typed provider references from external metadata', () => {
    externalMetadata.getProviderReference.mockReturnValue({ identitySource: 'omdb', identityId: 'tt123' });

    expect(service.getProviderReference('omdb/tt123')).toEqual({ identitySource: 'omdb', identityId: 'tt123' });
    expect(externalMetadata.getProviderReference).toHaveBeenCalledWith('omdb/tt123');
  });

  it('keeps metadata defaults separate from user tags, rating, and tracking progress', async () => {
    externalMetadata.getSelectedContent.mockReturnValue(
      of(
        null,
        buildSelectedContent({
          provider: 'openlibrary',
          providerItemId: '9780441172719',
          externalIds: [{ source: 'isbn', id: '9780441172719' }],
          contentType: 'book',
          year: ' N/A ',
          ratings: [],
        })
      )
    );
    api.create.mockReturnValue(createResponse({ title: 'Title', listType: 'tracking' }));

    await firstValueFrom(
      service.save('openlibrary/9780441172719', 8.5, '#science fiction', null, {
        listType: 'tracking',
        targetOwnerShareCode: 'book-owner',
        progressCurrent: 20,
        progressTotal: 300,
      })
    );

    expect(api.create).toHaveBeenCalledWith(
      expect.objectContaining({
        contentType: 'book',
        IMDbId: undefined,
        externalProvider: 'openlibrary',
        externalItemId: '9780441172719',
        externalIds: [{ source: 'isbn', id: '9780441172719' }],
        year: null,
        rate: '',
        tags: ['#science', 'fiction'],
        userRate: 8.5,
        favorite: false,
        progressCurrent: 20,
        progressTotal: 300,
      }),
      'book-owner',
      'tracking'
    );
  });

  it('save persists selected content and closes when requested', async () => {
    externalMetadata.getSelectedContent.mockReturnValue(of(null, buildSelectedContent()) as any);
    api.create.mockReturnValue(
      createResponse({ title: 'Title', IMDbId: 'tt123', externalProvider: 'omdb', externalItemId: 'tt123' })
    );

    await firstValueFrom(service.save('tt123', 8.7, '#tag', 'close'));

    expect(api.create).toHaveBeenCalledWith(
      {
        image: 'poster-url',
        title: 'Title',
        genre: ['Drama', 'Action'],
        IMDbId: 'tt123',
        externalProvider: 'omdb',
        externalItemId: 'tt123',
        externalIds: [{ source: 'imdb', id: 'tt123' }],
        tags: ['#tag'],
        year: '2020',
        rate: '9.0',
        rottenTomatoesRate: '96%',
        metacriticRate: '85/100',
        userRate: 8.7,
        actors: 'Actors',
        plot: 'Plot',
        contentType: 'movie',
        favorite: false,
      },
      undefined
    );
    expect(collection.addCollectionItem).toHaveBeenCalledWith(
      { title: 'Title', IMDbId: 'tt123', externalProvider: 'omdb', externalItemId: 'tt123' },
      true
    );
    expect(collection.triggerReload).toHaveBeenCalled();
    expect(toastStore.state.message()).toBe('t:Toast.NewItem');
    expect(portal.close).toHaveBeenCalledExactlyOnceWith(hostElement);
    expect(spinnerStore.state.show()).toBe(false);
  });

  it('saveManual persists manual item and closes when requested', async () => {
    api.create.mockReturnValue(
      createResponse({
        title: 'Manual Title',
        IMDbId: 'tt1234567',
        externalProvider: 'omdb',
        externalItemId: 'tt1234567',
      })
    );

    await firstValueFrom(service.saveManual(buildManualItem(), 'close'));

    expect(api.create).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'Manual Title',
        IMDbId: 'tt1234567',
        externalProvider: 'omdb',
        externalItemId: 'tt1234567',
        year: '2020',
        rate: '8.5',
        rottenTomatoesRate: '95%',
        metacriticRate: '85/100',
        userRate: 9,
        image: 'image-url',
        genre: ['Drama', 'Action'],
        tags: ['#tag1', 'tag2'],
        actors: 'Actor One, Actor Two',
        plot: 'Plot text',
        contentType: 'movie',
        favorite: false,
      }),
      undefined
    );
    expect(collection.addCollectionItem).toHaveBeenCalledWith(
      { title: 'Manual Title', IMDbId: 'tt1234567', externalProvider: 'omdb', externalItemId: 'tt1234567' },
      true
    );
    expect(collection.triggerReload).toHaveBeenCalled();
    expect(toastStore.state.message()).toBe('t:Toast.NewItem');
    expect(portal.close).toHaveBeenCalledExactlyOnceWith(hostElement);
    expect(spinnerStore.state.show()).toBe(false);
  });

  it('saveManual creates albums in the music list with MusicBrainz identity', async () => {
    const mbid = '123e4567-e89b-12d3-a456-426614174000';
    api.create.mockReturnValue(
      createResponse({
        title: 'Manual Album',
        externalProvider: 'musicbrainz',
        externalItemId: mbid,
      })
    );

    await firstValueFrom(
      service.saveManual({ ...buildManualItem(), title: 'Manual Album', IMDbId: mbid, contentType: 'album' }, 'close', {
        listType: 'music',
      })
    );

    expect(api.create).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'Manual Album',
        IMDbId: undefined,
        externalProvider: 'musicbrainz',
        externalItemId: mbid,
        externalIds: [{ source: 'musicbrainz', id: mbid }],
        contentType: 'album',
      }),
      undefined,
      'music'
    );
  });

  it('saveManual does not call external metadata service', async () => {
    api.create.mockReturnValue(
      createResponse({
        title: 'Manual Title',
        IMDbId: 'tt1234567',
        externalProvider: 'omdb',
        externalItemId: 'tt1234567',
      })
    );

    await firstValueFrom(service.saveManual(buildManualItem(), 'close'));

    expect(externalMetadata.getSelectedContent).not.toHaveBeenCalled();
  });

  it('saveManual creates a tracking copy for watched library movies', async () => {
    api.create.mockReturnValue(
      createResponse({
        title: 'Manual Title',
        IMDbId: 'tt1234567',
        externalProvider: 'omdb',
        externalItemId: 'tt1234567',
      })
    );

    await firstValueFrom(service.saveManual(buildManualItem(), 'close', { finished: true }));

    expect(api.addCompletedItemByExternalId).toHaveBeenCalledWith('omdb', 'tt1234567', undefined);
  });

  it('saveManual finalizes the created item when the tracking update fails', async () => {
    const createdItem = {
      title: 'Manual Title',
      IMDbId: 'tt1234567',
      externalProvider: 'omdb',
      externalItemId: 'tt1234567',
    };
    api.create.mockReturnValue(createResponse(createdItem));
    api.addCompletedItemByExternalId.mockReturnValue(throwError(() => new Error('tracker failed')));

    await expect(firstValueFrom(service.saveManual(buildManualItem(), 'close', { finished: true }))).resolves.toEqual(
      createdItem
    );

    expect(collection.addCollectionItem).toHaveBeenCalledTimes(1);
    expect(collection.addCollectionItem).toHaveBeenCalledWith(createdItem, true);
    expect(collection.triggerReload).toHaveBeenCalled();
    expect(toastStore.state.message()).toBe('t:Toast.NewItemTrackerUpdateError');
    expect(portal.close).toHaveBeenCalledExactlyOnceWith(hostElement);
    expect(spinnerStore.state.show()).toBe(false);
  });

  it.each([undefined, 'owner-code'])(
    'saveManual completes the returned personal tracker for source owner %s',
    async (targetOwnerShareCode) => {
      api.create.mockReturnValue(
        createResponse({
          title: 'Manual Title',
          IMDbId: 'tt1234567',
          externalProvider: 'omdb',
          externalItemId: 'tt1234567',
        })
      );

      await firstValueFrom(
        service.saveManual({ ...buildManualItem(), contentType: 'series' }, 'close', {
          copyToTrackingAsCompleted: true,
          targetOwnerShareCode,
        })
      );

      expect(api.addTrackingItemByExternalId).toHaveBeenCalledWith(
        'omdb',
        'tt1234567',
        undefined,
        targetOwnerShareCode,
        true
      );
      expect(api.markAllTrackingCompletedByExternalId).not.toHaveBeenCalled();
    }
  );

  it('completes the personal tracker returned for a shared photo-import row', async () => {
    const result = await firstValueFrom(
      service.applySideEffects({
        collectionItem: {
          ...buildMetadataItem(buildSelectedContent({ contentType: 'series', providerItemId: 'owner-series' })),
          ownerShareCode: 'owner-code',
          titleLower: 'title',
          listType: 'library',
          hash: 'library-hash',
          watchedAt: null,
        },
        listType: 'library',
        finished: false,
        copyToTrackingAsCompleted: true,
        targetOwnerShareCode: 'owner-code',
        selectedContentIsMovie: false,
        selectedContentIsSeries: true,
      })
    );
    expect(api.addTrackingItemByExternalId).toHaveBeenCalledExactlyOnceWith(
      'omdb',
      'owner-series',
      undefined,
      'owner-code',
      true
    );
    expect(api.markAllTrackingCompletedByExternalId).not.toHaveBeenCalled();
    expect(result.trackerUpdateFailed).toBe(false);
  });

  it.each(['conflict', 'older server'])('does not retry a series copy after %s', async (failure) => {
    const createdItem = {
      title: 'Manual Title',
      IMDbId: 'tt1234567',
      externalProvider: 'omdb',
      externalItemId: 'tt1234567',
    };
    api.create.mockReturnValue(createResponse(createdItem));
    api.addTrackingItemByExternalId.mockReturnValue(
      failure === 'conflict' ? throwError(() => new Error('tracker failed')) : of({ item: { watchedAt: null } })
    );

    await expect(
      firstValueFrom(
        service.saveManual({ ...buildManualItem(), contentType: 'series' }, 'close', {
          copyToTrackingAsCompleted: true,
        })
      )
    ).resolves.toEqual(createdItem);

    expect(api.markAllTrackingCompletedByExternalId).not.toHaveBeenCalled();
    expect(collection.addCollectionItem).toHaveBeenCalledTimes(failure === 'conflict' ? 1 : 2);
    expect(collection.addCollectionItem).toHaveBeenCalledWith(createdItem, true);
    expect(collection.triggerReload).toHaveBeenCalled();
    expect(toastStore.state.message()).toBe('t:Toast.NewItemTrackerUpdateError');
    expect(portal.close).toHaveBeenCalledExactlyOnceWith(hostElement);
    expect(spinnerStore.state.show()).toBe(false);
  });

  it('saveManual stops spinner and rethrows on API error', async () => {
    api.create.mockReturnValue(throwError(() => new Error('fail')));

    await expect(firstValueFrom(service.saveManual(buildManualItem(), null))).rejects.toEqual(new Error('fail'));
    expect(spinnerStore.state.show()).toBe(false);
  });

  it('normalizes selected IMDb ratings with /10 denominators before creating an item', async () => {
    externalMetadata.getSelectedContent.mockReturnValue(
      of(null, buildSelectedContent({ ratings: [{ source: 'Internet Movie Database', value: '8.0/10' }] })) as any
    );
    api.create.mockReturnValue(createResponse({ title: 'Title', IMDbId: 'tt123' }));

    await firstValueFrom(service.save('tt123', null, '', 'close'));

    expect(api.create).toHaveBeenCalledWith(expect.objectContaining({ rate: '8.0' }), undefined);
  });

  it('creates a tracking copy when saving a watched library movie', async () => {
    externalMetadata.getSelectedContent.mockReturnValue(of(null, buildSelectedContent()) as any);
    api.create.mockReturnValue(
      createResponse({ title: 'Title', IMDbId: 'tt123', externalProvider: 'omdb', externalItemId: 'tt123' })
    );

    await firstValueFrom(
      service.save('tt123', null, '', 'close', { targetOwnerShareCode: 'owner-code', finished: true })
    );

    expect(api.addCompletedItemByExternalId).toHaveBeenCalledWith('omdb', 'tt123', 'owner-code');
    expect(collection.addCollectionItem).toHaveBeenCalledWith(
      { title: 'Title', IMDbId: 'tt123', externalProvider: 'omdb', externalItemId: 'tt123', watched: true },
      true
    );
    expect(collection.addCollectionItem).toHaveBeenCalledWith(
      { title: 'Title', IMDbId: 'tt123', externalProvider: 'omdb', externalItemId: 'tt123', listType: 'tracking' },
      true
    );
  });

  it('does not create a tracking copy when saving a completed library series', async () => {
    externalMetadata.getSelectedContent.mockReturnValue(
      of(null, buildSelectedContent({ contentType: 'series' })) as any
    );
    api.create.mockReturnValue(createResponse({ title: 'Title', IMDbId: 'tt123', tags: ['#series'] }));

    await firstValueFrom(service.save('tt123', null, '', 'close', { finished: true }));

    expect(api.addCompletedItemByExternalId).not.toHaveBeenCalled();
  });

  it('save stops spinner and rethrows on API error', async () => {
    externalMetadata.getSelectedContent.mockReturnValue(of(null, buildSelectedContent()) as any);
    api.create.mockReturnValue(throwError(() => new Error('fail')));

    await expect(firstValueFrom(service.save('tt123', null, '#tag', null))).rejects.toEqual(new Error('fail'));
    expect(spinnerStore.state.show()).toBe(false);
  });

  it('saves watch later items with the watch later list type', async () => {
    externalMetadata.getSelectedContent.mockReturnValue(of(null, buildSelectedContent()) as any);
    api.create.mockReturnValue(
      createResponse({ title: 'Title', IMDbId: 'tt123', externalProvider: 'omdb', externalItemId: 'tt123' })
    );

    await firstValueFrom(service.save('tt123', null, '#tag', 'close', { listType: 'up-next' }));

    expect(api.create).toHaveBeenCalledWith(
      expect.objectContaining({ tags: ['#tag'], contentType: 'movie' }),
      undefined,
      'up-next'
    );
    expect(collection.addCollectionItem).toHaveBeenCalledWith(
      { title: 'Title', IMDbId: 'tt123', externalProvider: 'omdb', externalItemId: 'tt123' },
      true
    );
    expect(collection.triggerReload).toHaveBeenCalled();
    expect(portal.close).toHaveBeenCalledExactlyOnceWith(hostElement);
  });

  it('saves wishlist items with the wishlist list type', async () => {
    externalMetadata.getSelectedContent.mockReturnValue(of(null, buildSelectedContent()) as any);
    api.create.mockReturnValue(
      createResponse({ title: 'Title', IMDbId: 'tt123', externalProvider: 'omdb', externalItemId: 'tt123' })
    );

    await firstValueFrom(service.save('tt123', null, '#tag', 'close', { listType: 'wishlist' }));

    expect(api.create).toHaveBeenCalledWith(
      expect.objectContaining({ tags: ['#tag'], contentType: 'movie' }),
      undefined,
      'wishlist'
    );
  });

  it('saves tracking items with the tracking list type', async () => {
    externalMetadata.getSelectedContent.mockReturnValue(
      of(null, buildSelectedContent({ contentType: 'series' })) as any
    );
    api.create.mockReturnValue(
      createResponse({ title: 'Title', IMDbId: 'tt123', externalProvider: 'omdb', externalItemId: 'tt123' })
    );

    await firstValueFrom(service.save('tt123', null, '#tag', 'close', { listType: 'tracking' }));

    expect(api.create).toHaveBeenCalledWith(
      expect.objectContaining({ tags: ['#tag'], contentType: 'series' }),
      undefined,
      'tracking'
    );
  });

  it('saves tracking book search items with page progress', async () => {
    externalMetadata.getSelectedContent.mockReturnValue(
      of(
        null,
        buildSelectedContent({
          provider: 'openlibrary',
          providerItemId: '9780306406157',
          externalIds: [{ source: 'isbn', id: '9780306406157' }],
          contentType: 'book',
          title: 'Progress Book',
        })
      ) as any
    );
    api.create.mockReturnValue(
      createResponse({
        title: 'Progress Book',
        externalProvider: 'openlibrary',
        externalItemId: '9780306406157',
      })
    );

    await firstValueFrom(
      service.save('9780306406157', null, '', 'close', {
        listType: 'tracking',
        progressCurrent: 40,
        progressTotal: 320,
      })
    );

    expect(api.create).toHaveBeenCalledWith(
      expect.objectContaining({
        contentType: 'book',
        progressCurrent: 40,
        progressTotal: 320,
      }),
      undefined,
      'tracking'
    );
  });

  it('saves manual tracking books with page progress', async () => {
    api.create.mockReturnValue(
      createResponse({
        title: 'Manual Book',
        externalProvider: 'openlibrary',
        externalItemId: '9780140328721',
      })
    );

    await firstValueFrom(
      service.saveManual(
        {
          ...buildManualItem(),
          title: 'Manual Book',
          IMDbId: '9780140328721',
          contentType: 'book',
          progressCurrent: 12,
          progressTotal: 100,
        },
        'close',
        { listType: 'tracking' }
      )
    );

    expect(api.create).toHaveBeenCalledWith(
      expect.objectContaining({
        contentType: 'book',
        progressCurrent: 12,
        progressTotal: 100,
      }),
      undefined,
      'tracking'
    );
  });

  it('saves manual items with the watch later list type', async () => {
    api.create.mockReturnValue(
      createResponse({
        title: 'Manual Title',
        IMDbId: 'tt1234567',
        externalProvider: 'omdb',
        externalItemId: 'tt1234567',
      })
    );

    await firstValueFrom(service.saveManual(buildManualItem(), 'close', { listType: 'up-next' }));

    expect(api.create).toHaveBeenCalledWith(expect.objectContaining({ contentType: 'movie' }), undefined, 'up-next');
  });

  it('saves manual items with the wishlist list type', async () => {
    api.create.mockReturnValue(
      createResponse({
        title: 'Manual Title',
        IMDbId: 'tt1234567',
        externalProvider: 'omdb',
        externalItemId: 'tt1234567',
      })
    );

    await firstValueFrom(service.saveManual(buildManualItem(), 'close', { listType: 'wishlist' }));

    expect(api.create).toHaveBeenCalledWith(expect.objectContaining({ contentType: 'movie' }), undefined, 'wishlist');
  });

  it('saves manual items with the tracking list type', async () => {
    api.create.mockReturnValue(
      createResponse({
        title: 'Manual Title',
        IMDbId: 'tt1234567',
        externalProvider: 'omdb',
        externalItemId: 'tt1234567',
      })
    );

    await firstValueFrom(
      service.saveManual({ ...buildManualItem(), contentType: 'series' }, 'close', { listType: 'tracking' })
    );

    expect(api.create).toHaveBeenCalledWith(expect.objectContaining({ contentType: 'series' }), undefined, 'tracking');
  });

  it('keeps year intervals from selected content', async () => {
    externalMetadata.getSelectedContent.mockReturnValue(of(null, buildSelectedContent({ year: '2026-2028' })) as any);
    api.create.mockReturnValue(createResponse({ title: 'Title', IMDbId: 'tt123' }));

    await firstValueFrom(service.save('tt123', null, '', 'close'));

    expect(api.create).toHaveBeenCalledWith(expect.objectContaining({ year: '2026-2028' }), undefined);
  });

  it('keeps open year intervals from selected content', async () => {
    externalMetadata.getSelectedContent.mockReturnValue(of(null, buildSelectedContent({ year: '2027–' })) as any);
    api.create.mockReturnValue(createResponse({ title: 'Title', IMDbId: 'tt123' }));

    await firstValueFrom(service.save('tt123', null, '', 'close'));

    expect(api.create).toHaveBeenCalledWith(expect.objectContaining({ year: '2027-' }), undefined);
  });

  it('normalizes decimal year artifacts from selected content', async () => {
    externalMetadata.getSelectedContent.mockReturnValue(of(null, buildSelectedContent({ year: '2005.0' })) as any);
    api.create.mockReturnValue(createResponse({ title: 'Title', IMDbId: 'tt123' }));

    await firstValueFrom(service.save('tt123', null, '', 'close'));

    expect(api.create).toHaveBeenCalledWith(expect.objectContaining({ year: '2005' }), undefined);
  });

  it('creates a tracking copy and marks all watched when saving a library series with copy flag', async () => {
    externalMetadata.getSelectedContent.mockReturnValue(
      of(null, buildSelectedContent({ contentType: 'series' })) as any
    );
    api.create.mockReturnValue(
      createResponse({ title: 'Title', IMDbId: 'tt123', externalProvider: 'omdb', externalItemId: 'tt123' })
    );

    await firstValueFrom(
      service.save('tt123', null, '', 'close', {
        targetOwnerShareCode: 'owner-code',
        copyToTrackingAsCompleted: true,
      })
    );

    expect(api.addTrackingItemByExternalId).toHaveBeenCalledWith('omdb', 'tt123', undefined, 'owner-code', true);
    expect(api.markAllTrackingCompletedByExternalId).not.toHaveBeenCalled();
    expect(collection.addCollectionItem).toHaveBeenCalledWith(
      { title: 'Title', IMDbId: 'tt123', externalProvider: 'omdb', externalItemId: 'tt123' },
      true
    );
    expect(collection.addCollectionItem).toHaveBeenCalledWith(
      {
        title: 'Title',
        IMDbId: 'tt123',
        externalProvider: 'omdb',
        externalItemId: 'tt123',
        listType: 'tracking',
        watchedAt: '2026-01-01',
        tags: ['#series', '#completed'],
      },
      true
    );
  });

  it('does not create a tracking copy when copy flag is false', async () => {
    externalMetadata.getSelectedContent.mockReturnValue(
      of(null, buildSelectedContent({ contentType: 'series' })) as any
    );
    api.create.mockReturnValue(createResponse({ title: 'Title', IMDbId: 'tt123' }));

    await firstValueFrom(service.save('tt123', null, '', 'close', {}));

    expect(api.addTrackingItemByExternalId).not.toHaveBeenCalled();
    expect(api.markAllTrackingCompletedByExternalId).not.toHaveBeenCalled();
  });

  it('ignores copy-to-watching flag for movies', async () => {
    externalMetadata.getSelectedContent.mockReturnValue(
      of(null, buildSelectedContent({ contentType: 'movie' })) as any
    );
    api.create.mockReturnValue(createResponse({ title: 'Title', IMDbId: 'tt123' }));

    await firstValueFrom(service.save('tt123', null, '', 'close', { copyToTrackingAsCompleted: true }));

    expect(api.addTrackingItemByExternalId).not.toHaveBeenCalled();
    expect(api.markAllTrackingCompletedByExternalId).not.toHaveBeenCalled();
  });

  it('ignores copy-to-watching flag for manual movies', async () => {
    api.create.mockReturnValue(
      createResponse({
        title: 'Manual Title',
        IMDbId: 'tt1234567',
        externalProvider: 'omdb',
        externalItemId: 'tt1234567',
      })
    );

    await firstValueFrom(service.saveManual(buildManualItem(), 'close', { copyToTrackingAsCompleted: true }));

    expect(api.addTrackingItemByExternalId).not.toHaveBeenCalled();
    expect(api.markAllTrackingCompletedByExternalId).not.toHaveBeenCalled();
  });
});

@Component({
  selector: 'ct-test-new-item-save-dialog',
  template: '',
  providers: [NewItemDialogService],
})
class NewItemSaveDialog {
  public readonly service = inject(NewItemDialogService);
}

@Component({
  selector: 'ct-test-new-item-save-host',
  template:
    '<main data-dialog-background><button data-test-id="trigger">Open</button></main><ng-container #portalHost />',
})
class NewItemSaveHost {
  public readonly portalHost = viewChild.required('portalHost', { read: ViewContainerRef });
}

describe('NewItemDialogService partial-save alerts', () => {
  it.each(['manual', 'metadata'] as const)(
    'preserves the tracking error alert after a %s save closes',
    async (source) => {
      const createdItem = { title: 'Created movie', externalProvider: 'omdb', externalItemId: 'tt123' };
      const addCollectionItem = vi.fn();
      TestBed.configureTestingModule({
        imports: [NewItemSaveHost],
        providers: [
          { provide: MESSAGE_DIALOG_COMPONENT, useValue: MessageDialog },
          {
            provide: ApiService,
            useValue: {
              create: vi.fn(() => createResponse(createdItem)),
              addCompletedItemByExternalId: vi.fn(() =>
                defer(() => {
                  TestBed.inject(AlertService).show('Tracking update failed');
                  return throwError(() => new Error('Tracking update failed'));
                })
              ),
            },
          },
          {
            provide: ExternalMetadataService,
            useValue: {
              matchedContent: signal([]),
              completedSearchText: signal(''),
              searchPending: signal(false),
              getSelectedContent: vi.fn(() => of(null, buildSelectedContent())),
            },
          },
          { provide: CollectionService, useValue: { addCollectionItem, triggerReload: vi.fn() } },
          { provide: NgxSignalTranslateService, useValue: { translate: (key: string) => key } },
          provideStore(initialSpinnerLoadingState, spinnerLoadingStateToken),
          provideStore(initialToastState, toastStateToken),
        ],
      });
      const fixture = TestBed.createComponent(NewItemSaveHost);
      await fixture.whenStable();
      const portal = TestBed.inject(PortalService);
      portal.setViewContainerRef(fixture.componentInstance.portalHost());
      const trigger = fixture.nativeElement.querySelector('[data-test-id="trigger"]') as HTMLButtonElement;
      trigger.focus();
      portal.open(NewItemSaveDialog);
      await fixture.whenStable();
      const original = portal.componentRef()!;
      const service = (original.instance as NewItemSaveDialog).service;

      const save =
        source === 'manual'
          ? service.saveManual(buildManualItem(), 'close', { finished: true })
          : service.save('tt123', null, '', 'close', { finished: true });
      await expect(firstValueFrom(save)).resolves.toEqual(createdItem);
      await fixture.whenStable();

      expect((original.location.nativeElement as HTMLElement).isConnected).toBe(false);
      expect(addCollectionItem).toHaveBeenCalledExactlyOnceWith(createdItem, true);
      const alertHost = portal.componentRef()!.location.nativeElement as HTMLElement;
      expect(alertHost.isConnected).toBe(true);
      expect(alertHost.hasAttribute('inert')).toBe(false);
      expect(alertHost.textContent).toContain('Tracking update failed');
      (alertHost.querySelector('[data-test-id="message-dialog-confirm"]') as HTMLButtonElement).click();
      await vi.waitFor(() => expect(portal.componentRef()).toBeNull());
      expect(document.activeElement).toBe(trigger);
    }
  );
});
