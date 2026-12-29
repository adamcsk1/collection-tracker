import { ComponentFixture, TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import {
  initialSpinnerLoadingState,
  spinnerLoadingStateToken,
} from '@components/spinner-loading/spinner-loading-store';
import { initialToastState, toastStateToken, type ToastState } from '@components/toast/toast-store';
import { ApiService } from '@services/api/api-service';
import { apiStateToken, initialApiState } from '@services/api/api-store';
import { ConfirmService } from '@services/confirm-service';
import { PortalService } from '@services/portal-service';
import { CollectionItemApiModel, CollectionItemsPageModel } from '@shared/models/api-model';
import { NgxSignalTranslateService } from 'ngx-signal-translate';
import { NgxSimpleSignalStoreService, provideStore } from 'ngx-simple-signal-store';
import { of, Subject, throwError } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { initialMainState, mainStateToken } from '../../../main/main-store';
import { initialSharesState, sharesStateToken, type SharesState } from '../../../shares/shares-store';
import { CollectionItemModel } from '../../collection-model';
import { CollectionService } from '../../collection-service';
import { ItemDialog } from './item-dialog';
import { SeriesSeasonMetadataDialog } from '../../tracking/series-season-metadata-dialog/series-season-metadata-dialog';
import { ItemShareDialog } from '../item-share-dialog/item-share-dialog';

const CUSTOM_WATCHED_TAG = '#watched';
const COMPLETED_TAG = '#completed';
const FAVORITE_TAG = '#favorite';
const MOVIE_TAG = '#movie';
const SERIES_TAG = '#series';
const CUSTOM_UNWATCHED_TAG = '#unwatched';
const WATCH_LATER_TAG = '#watchlist';
const WISHLIST_TAG = '#wishlist';

const getContentType = (tags: string[]): CollectionItemModel['contentType'] =>
  tags.includes(SERIES_TAG) && !tags.includes(MOVIE_TAG) ? 'series' : 'movie';

const getCustomTags = (tags: string[]): string[] =>
  tags.filter(
    (tag) => ![MOVIE_TAG, SERIES_TAG, FAVORITE_TAG, COMPLETED_TAG, WATCH_LATER_TAG, WISHLIST_TAG].includes(tag)
  );

const buildItem = (overrides: Partial<CollectionItemModel> = {}): CollectionItemModel => {
  const tags = overrides.tags ?? [MOVIE_TAG, '#action'];
  return {
    image: 'https://example.com/poster.jpg',
    title: 'Test Movie',
    titleLower: 'test movie',
    genre: ['Drama', 'Thriller'],
    IMDbId: 'tt1234567',
    externalProvider: 'omdb',
    externalItemId: 'tt1234567',
    tags: getCustomTags(tags),
    year: '2020',
    rate: '8.5',
    rottenTomatoesRate: '',
    metacriticRate: '',
    userRate: null,
    hash: 'testhash',
    actors: 'Actor One, Actor Two',
    plot: 'A test plot.',
    listType: 'library',
    contentType: getContentType(tags),
    favorite: tags.includes(FAVORITE_TAG),
    watchedAt: tags.includes(COMPLETED_TAG) ? '2025-01-01 00:00:00' : null,
    ...overrides,
  };
};

const buildApiItem = (overrides: Partial<CollectionItemApiModel> = {}): CollectionItemApiModel => ({
  ...buildItem({ ...overrides, hash: overrides.hash ?? 'newhash' }),
  ownerShareCode: overrides.ownerShareCode ?? 'own-code',
});

describe('ItemDialog', () => {
  it('edits, validates and clears an optional planned year', async () => {
    component['onEdit']();
    const values = component['formModel']();
    component['formModel'].set({ ...values, plannedYear: 2026 });
    await fixture.whenStable();
    expect(component['buildItemFromForm']().plannedYear).toBe(2026);
    component['formModel'].set({ ...values, plannedYear: 2026.5 });
    await fixture.whenStable();
    expect(component['form'].plannedYear?.().invalid()).toBe(true);
    component['formModel'].set({ ...values, plannedYear: null });
    await fixture.whenStable();
    expect(component['buildItemFromForm']().plannedYear).toBeNull();
  });
  let fixture: ComponentFixture<ItemDialog>;
  let component: ItemDialog;
  let collectionService: {
    addCollectionItem: ReturnType<typeof vi.fn>;
    deleteCollectionItem: ReturnType<typeof vi.fn>;
    updateCollectionItem: ReturnType<typeof vi.fn>;
    triggerReload: ReturnType<typeof vi.fn>;
  };
  let portal: {
    closeAll: ReturnType<typeof vi.fn>;
    open: ReturnType<typeof vi.fn>;
    openStacked: ReturnType<typeof vi.fn>;
  };
  let router: { navigate: ReturnType<typeof vi.fn> };
  let confirm: { open: ReturnType<typeof vi.fn> };
  let api: {
    deleteByExternalId: ReturnType<typeof vi.fn>;
    updateByExternalId: ReturnType<typeof vi.fn>;
    getTrackingSeasonsByExternalId: ReturnType<typeof vi.fn>;
    getTrackingCompletedEpisodesByExternalId: ReturnType<typeof vi.fn>;
    updateTrackingCompletedEpisodesByExternalId: ReturnType<typeof vi.fn>;
    refreshTrackingSeasonsByExternalId: ReturnType<typeof vi.fn>;
    deleteTrackingSeasonsByExternalId: ReturnType<typeof vi.fn>;
    markAllTrackingCompletedByExternalId: ReturnType<typeof vi.fn>;
    addCompletedItemByExternalId: ReturnType<typeof vi.fn>;
    addTrackingItemByExternalId: ReturnType<typeof vi.fn>;
    deleteCompletedItemByExternalId: ReturnType<typeof vi.fn>;
    getMatchedItems: ReturnType<typeof vi.fn>;
  };
  let toastState: NgxSimpleSignalStoreService<ToastState>;
  let spinnerLoadingState: NgxSimpleSignalStoreService<{ show: boolean }>;
  let sharesState: NgxSimpleSignalStoreService<SharesState>;
  let translate: { translate: ReturnType<typeof vi.fn> };

  beforeEach(() => {
    collectionService = {
      addCollectionItem: vi.fn(),
      deleteCollectionItem: vi.fn(),
      updateCollectionItem: vi.fn(),
      triggerReload: vi.fn(),
    };
    portal = { closeAll: vi.fn(), open: vi.fn(), openStacked: vi.fn() };
    router = { navigate: vi.fn(() => Promise.resolve(true)) };
    confirm = { open: vi.fn() };
    api = {
      deleteByExternalId: vi.fn(() => of(undefined)),
      updateByExternalId: vi.fn(() => of({ item: buildApiItem() })),
      getTrackingSeasonsByExternalId: vi.fn(() => of({ seasons: [], item: { hash: 'testhash' } })),
      getTrackingCompletedEpisodesByExternalId: vi.fn(() =>
        of({ completedEpisodes: [], lastCompletedEpisode: null, item: { hash: 'testhash' } })
      ),
      updateTrackingCompletedEpisodesByExternalId: vi.fn(() =>
        of({
          completedEpisodes: [],
          lastCompletedEpisode: null,
          item: buildApiItem({ listType: 'tracking', tags: [SERIES_TAG], hash: 'unwatched-hash' }),
        })
      ),
      refreshTrackingSeasonsByExternalId: vi.fn(() =>
        of({
          seasons: [{ season: 1, episodes: 2 }],
          item: buildApiItem({ listType: 'tracking', tags: [SERIES_TAG], hash: 'refreshed-hash' }),
        })
      ),
      deleteTrackingSeasonsByExternalId: vi.fn(() =>
        of({
          seasons: [],
          item: buildApiItem({ listType: 'tracking', tags: [SERIES_TAG], hash: 'metadata-deleted-hash' }),
        })
      ),
      markAllTrackingCompletedByExternalId: vi.fn(() =>
        of({
          completedEpisodes: [
            { season: 1, episode: 1 },
            { season: 1, episode: 2 },
          ],
          lastCompletedEpisode: { season: 1, episode: 2 },
          item: buildApiItem({ listType: 'tracking', tags: [SERIES_TAG, COMPLETED_TAG], hash: 'completed-hash' }),
        })
      ),
      addCompletedItemByExternalId: vi.fn(() => of({ item: buildApiItem({ listType: 'tracking', watched: true }) })),
      addTrackingItemByExternalId: vi.fn(() =>
        of({ item: buildApiItem({ listType: 'tracking', tags: [SERIES_TAG] }) })
      ),
      deleteCompletedItemByExternalId: vi.fn(() => of(undefined)),
      getMatchedItems: vi.fn(() => of({ items: [], page: { limit: 1, hasMore: false, nextCursor: null } })),
    };
    translate = { translate: vi.fn((key: string) => key) };

    TestBed.configureTestingModule({
      imports: [ItemDialog],
      providers: [
        { provide: CollectionService, useValue: collectionService },
        { provide: PortalService, useValue: portal },
        { provide: Router, useValue: router },
        { provide: ConfirmService, useValue: confirm },
        { provide: ApiService, useValue: api },
        { provide: NgxSignalTranslateService, useValue: translate },
        provideStore(initialMainState, mainStateToken),
        provideStore(initialSharesState, sharesStateToken),
        provideStore(initialApiState, apiStateToken),
        provideStore(initialToastState, toastStateToken),
        provideStore(initialSpinnerLoadingState, spinnerLoadingStateToken),
      ],
    });
    fixture = TestBed.createComponent(ItemDialog);
    component = fixture.componentInstance;
    toastState = TestBed.inject(toastStateToken);
    spinnerLoadingState = TestBed.inject(spinnerLoadingStateToken);
    sharesState = TestBed.inject(sharesStateToken);

    fixture.componentRef.setInput('collectionItem', buildItem());
    fixture.detectChanges();
  });

  it('initializes draft item from the input model', () => {
    expect(component['form'].title().value()).toBe('Test Movie');
    expect(component['form'].IMDbId().value()).toBe('tt1234567');
    expect(component['form'].tagsText().value()).toBe('#action');
    expect(component['form'].contentType().value()).toBe('movie');
  });

  it('derives behavioral state across movie, series, and book list modes', () => {
    expect(component['genreText']()).toBe('Drama, Thriller');
    expect(component['tagsText']()).toBe('#action');
    expect(component['libraryItem']()).toBe(true);
    expect(component['movie']()).toBe(true);
    expect(component['permissionWatch']()).toBe(true);
    expect(component['dialogTitle']()).toBe('Title.CollectionItem');
    expect(component['dialogIcon']()).toBe('movie');
    expect(component['imdbUrl']()).toBe('https://www.imdb.com/title/tt1234567/');

    fixture.componentRef.setInput(
      'collectionItem',
      buildItem({ contentType: 'series', listType: 'tracking', watchedAt: '2026-01-01T00:00:00.000Z' })
    );
    fixture.detectChanges();

    expect(component['tracking']()).toBe(true);
    expect(component['series']()).toBe(true);
    expect(component['finished']()).toBe(false);
    expect(component['dialogTitle']()).toBe('Title.TrackingItem');
    expect(component['dialogIcon']()).toBe('live_tv');

    fixture.componentRef.setInput(
      'collectionItem',
      buildItem({ contentType: 'book', listType: 'books', externalProvider: 'openlibrary', externalItemId: 'book-id' })
    );
    fixture.detectChanges();

    expect(component['books']()).toBe(true);
    expect(component['book']()).toBe(true);
    expect(component['isbn']()).toBe('book-id');
    expect(component['dialogTitle']()).toBe('Title.BooksItem');
    expect(component['dialogIcon']()).toBe('menu_book');
  });

  it('initializes external rating fields from the input model', () => {
    fixture.componentRef.setInput('collectionItem', buildItem({ rottenTomatoesRate: '96%', metacriticRate: '85/100' }));
    fixture.detectChanges();
    component.ngOnInit();

    expect(component['form'].rottenTomatoesRate().value()).toBe('96%');
    expect(component['form'].metacriticRate().value()).toBe('85/100');
  });

  it('toggles edit mode', () => {
    expect(component['translations'].backToDetails()).toBe('BackToDetails');
    expect(component['editMode']()).toBe(false);

    component['onEdit']();
    expect(component['editMode']()).toBe(true);

    component['onReadOnly']();
    expect(component['editMode']()).toBe(false);
  });

  it('moves focus to the title on edit and the dialog heading on return', async () => {
    component['onEdit']();
    fixture.detectChanges();
    await fixture.whenStable();

    const title = fixture.nativeElement.querySelector('[data-test-id="item-dialog-title"] input');
    expect(document.activeElement).toBe(title);

    component['onReadOnly']();
    fixture.detectChanges();
    await fixture.whenStable();
    expect(document.activeElement).toBe(fixture.nativeElement.querySelector('#item-dialog-heading'));
  });

  it('does not move focus after saving a favorite outside edit mode', async () => {
    confirm.open.mockReturnValue(of(true));
    const heading = fixture.nativeElement.querySelector('#item-dialog-heading') as HTMLElement;
    const focus = vi.spyOn(heading, 'focus');

    await component['onMarkAsFavorite']();
    fixture.detectChanges();
    await fixture.whenStable();

    expect(focus).not.toHaveBeenCalled();
  });

  it('renders form-associated edit footer controls with translated labels', () => {
    component['onEdit']();
    fixture.detectChanges();

    const backButton = fixture.nativeElement.querySelector(
      '[data-test-id="item-dialog-read-only"]'
    ) as HTMLButtonElement;
    const saveButton = fixture.nativeElement.querySelector('[data-test-id="item-dialog-save"]') as HTMLButtonElement;
    const saveLabel = fixture.nativeElement.querySelector('[data-test-id="item-dialog-save-label"]') as HTMLElement;

    expect(backButton.type).toBe('button');
    expect(backButton.getAttribute('aria-label')).toBe('BackToDetails');
    expect(backButton.title).toBe('BackToDetails');
    expect(saveButton.type).toBe('submit');
    expect(saveButton.getAttribute('form')).toBe('item-edit-form');
    expect(saveButton.getAttribute('aria-label')).toBe('Save');
    expect(saveButton.title).toBe('Save');
    expect(saveLabel.textContent?.trim()).toBe('Save');
    expect(backButton.classList.contains('dialog-action')).toBe(true);
    expect(backButton.querySelector('span')?.textContent?.trim()).toBe('BackToDetails');
    expect(saveButton.classList.contains('dialog-action-primary')).toBe(true);
    expect(saveButton.classList.contains('button-reveal-label')).toBe(false);
    expect(saveButton.disabled).toBe(false);

    component['form'].title().value.set('');
    fixture.detectChanges();

    expect(saveButton.disabled).toBe(true);
  });

  it('restores last saved item when switching back to read-only', () => {
    component['onEdit']();
    component['form'].title().value.set('Modified Title');
    component['form'].contentType().value.set('series');
    expect(component['form'].title().value()).toBe('Modified Title');

    component['onReadOnly']();
    expect(component['form'].title().value()).toBe('Test Movie');
    expect(component['form'].contentType().value()).toBe('movie');
    expect(component['editMode']()).toBe(false);
  });

  it('computes watched status from the watched field', () => {
    expect(component['finished']()).toBe(false);

    fixture.componentRef.setInput('collectionItem', buildItem({ tags: [MOVIE_TAG], watched: true }));
    fixture.detectChanges();

    expect(component['finished']()).toBe(true);
  });

  it('computes favorite status from the favorite field', () => {
    expect(component['favorite']()).toBe(false);

    fixture.componentRef.setInput('collectionItem', buildItem({ tags: [MOVIE_TAG, FAVORITE_TAG] }));
    fixture.detectChanges();

    expect(component['favorite']()).toBe(true);
  });

  it('computes watch later status from list type', () => {
    fixture.componentRef.setInput('collectionItem', buildItem({ listType: 'up-next' }));
    fixture.detectChanges();

    expect(component['upNext']()).toBe(true);
  });

  it('computes wishlist status from list type', () => {
    fixture.componentRef.setInput('collectionItem', buildItem({ listType: 'wishlist' }));
    fixture.detectChanges();

    expect(component['wishlist']()).toBe(true);
  });

  it('allows own wishlist item changes', () => {
    fixture.componentRef.setInput('collectionItem', buildItem({ listType: 'wishlist' }));
    fixture.detectChanges();

    expect(component['permissionUpdate']()).toBe(true);
  });

  it('allows own watch later item changes', () => {
    fixture.componentRef.setInput('collectionItem', buildItem({ listType: 'up-next' }));
    fixture.detectChanges();

    expect(component['permissionUpdate']()).toBe(true);
  });

  it('keeps watch later items with unavailable IMDb ratings valid in edit mode', () => {
    fixture.componentRef.setInput('collectionItem', buildItem({ listType: 'up-next', rate: 'N/A' }));
    fixture.detectChanges();
    component.ngOnInit();
    component['onEdit']();

    expect(component['form'].rate().value()).toBe('N/A');
    expect(component['form']().invalid()).toBe(false);
  });

  it('normalizes IMDb ratings with /10 denominators before validating edit mode', () => {
    fixture.componentRef.setInput('collectionItem', buildItem({ listType: 'up-next', rate: '8.0/10' }));
    fixture.detectChanges();
    component.ngOnInit();
    component['onEdit']();

    expect(component['form'].rate().value()).toBe('8.0');
    expect(component['form']().invalid()).toBe(false);
  });

  it('keeps wishlist items with unavailable IMDb ratings valid in edit mode', () => {
    fixture.componentRef.setInput('collectionItem', buildItem({ listType: 'wishlist', rate: 'N/A' }));
    fixture.detectChanges();
    component.ngOnInit();
    component['onEdit']();

    expect(component['form'].rate().value()).toBe('N/A');
    expect(component['form']().invalid()).toBe(false);
  });

  it('returns collection item title for normal items', () => {
    expect(component['dialogTitle']()).toBe('Title.CollectionItem');
  });

  it('returns watch later item title for watch later items', () => {
    fixture.componentRef.setInput('collectionItem', buildItem({ listType: 'up-next' }));
    fixture.detectChanges();

    expect(component['dialogTitle']()).toBe('Title.UpNextItem');
  });

  it('returns wishlist item title for wishlist items', () => {
    fixture.componentRef.setInput('collectionItem', buildItem({ listType: 'wishlist' }));
    fixture.detectChanges();

    expect(component['dialogTitle']()).toBe('Title.WishlistItem');
  });

  it('returns tracking item title for tracking items', () => {
    fixture.componentRef.setInput('collectionItem', buildItem({ listType: 'tracking', tags: [SERIES_TAG] }));
    fixture.detectChanges();

    expect(component['dialogTitle']()).toBe('Title.TrackingItem');
  });

  it('returns books list title and ISBN for books list items', () => {
    fixture.componentRef.setInput(
      'collectionItem',
      buildItem({
        listType: 'books',
        contentType: 'book',
        externalProvider: 'openlibrary',
        externalItemId: 'OL7353617M',
        externalIds: [{ source: 'isbn', id: '9780441172719' }],
      })
    );
    fixture.detectChanges();

    expect(component['dialogTitle']()).toBe('Title.BooksItem');
    expect(component['isbn']()).toBe('9780441172719');
    expect(component['permissionWatch']()).toBe(true);
  });

  it('uses contextual edit and delete action labels', () => {
    expect(component['translations'].edit()).toBe('EditCollectionItem');
    expect(component['translations'].delete()).toBe('DeleteFromCollection');

    fixture.componentRef.setInput('collectionItem', buildItem({ listType: 'up-next' }));
    fixture.detectChanges();
    expect(component['translations'].edit()).toBe('EditUpNextItem');
    expect(component['translations'].delete()).toBe('DeleteFromUpNext');

    fixture.componentRef.setInput('collectionItem', buildItem({ listType: 'wishlist' }));
    fixture.detectChanges();
    expect(component['translations'].edit()).toBe('EditWishlistItem');
    expect(component['translations'].delete()).toBe('DeleteFromWishlist');

    fixture.componentRef.setInput('collectionItem', buildItem({ listType: 'tracking', tags: [SERIES_TAG] }));
    fixture.detectChanges();
    expect(component['translations'].edit()).toBe('EditTrackingItem');
    expect(component['translations'].delete()).toBe('DeleteFromTracking');

    fixture.componentRef.setInput('collectionItem', buildItem({ listType: 'tracking' }));
    fixture.detectChanges();
    expect(component['translations'].edit()).toBe('EditTrackingItem');
    expect(component['translations'].delete()).toBe('DeleteFromTracking');

    fixture.componentRef.setInput(
      'collectionItem',
      buildItem({ listType: 'books', contentType: 'book', externalProvider: 'openlibrary' })
    );
    fixture.detectChanges();
    expect(component['translations'].edit()).toBe('EditBooksItem');
    expect(component['translations'].delete()).toBe('DeleteFromBooks');

    fixture.componentRef.setInput(
      'collectionItem',
      buildItem({ listType: 'music', contentType: 'album', externalProvider: 'musicbrainz' })
    );
    fixture.detectChanges();
    expect(component['translations'].edit()).toBe('EditMusicItem');
    expect(component['translations'].delete()).toBe('DeleteFromMusic');
  });

  it('uses incoming share permissions for shared collection items', () => {
    sharesState.setState('incoming', [
      {
        ownerUserShareCode: 'owner-code',
        ownerDisplayName: null,
        ownerAvatarRevision: null,
        ownerUsername: 'Owner',
        grants: [
          {
            listType: 'library',
            contentType: 'movie',
            canRead: true,
            canCreate: false,
            canUpdate: false,
            canDelete: true,
            readMode: 'all',
          },
          {
            listType: 'library',
            contentType: 'series',
            canRead: true,
            canCreate: false,
            canUpdate: false,
            canDelete: true,
            readMode: 'all',
          },
        ],
      },
    ]);
    fixture.componentRef.setInput('collectionItem', buildItem({ ownerShareCode: 'owner-code' }));
    fixture.detectChanges();

    expect(component['isShared']()).toBe(true);
    expect(component['library']()).toBe('Owner');
    expect(component['permissionUpdate']()).toBe(false);
    expect(component['permissionDelete']()).toBe(true);
  });

  it('does not allow shared item changes when share permissions are not loaded', () => {
    fixture.componentRef.setInput('collectionItem', buildItem({ ownerShareCode: 'owner-code' }));
    fixture.detectChanges();

    expect(component['isShared']()).toBe(false);
    expect(component['permissionUpdate']()).toBe(false);
    expect(component['permissionDelete']()).toBe(false);
  });

  it('allows changes for the current user library by share code', () => {
    sharesState.setState('userShareCode', 'own-code');
    fixture.componentRef.setInput('collectionItem', buildItem({ ownerShareCode: 'own-code' }));
    fixture.detectChanges();

    expect(component['permissionUpdate']()).toBe(true);
    expect(component['permissionDelete']()).toBe(true);
  });

  it('opens item sharing as a stacked dialog for an owned item', () => {
    component['onShare']();

    expect(portal.openStacked).toHaveBeenCalledWith(ItemShareDialog, {
      externalProvider: 'omdb',
      externalItemId: 'tt1234567',
      listType: 'library',
      itemTitle: 'Test Movie',
    });
  });

  it('does not open item sharing for a received item or during edit mode', () => {
    fixture.componentRef.setInput('collectionItem', buildItem({ ownerShareCode: 'owner-code' }));
    fixture.detectChanges();
    component['onShare']();

    expect(portal.openStacked).not.toHaveBeenCalled();

    fixture.componentRef.setInput('collectionItem', buildItem());
    fixture.detectChanges();
    component['onEdit']();
    component['onShare']();

    expect(portal.openStacked).not.toHaveBeenCalled();
  });

  it('passes the owner share code when changing a shared item', async () => {
    confirm.open.mockReturnValue(of(true));
    fixture.componentRef.setInput('collectionItem', buildItem({ ownerShareCode: 'owner-code' }));
    fixture.detectChanges();
    component['form'].title().value.set('Updated Shared Title');

    await component['onSaveChanges']();

    expect(api.updateByExternalId).toHaveBeenCalledWith(
      'omdb',
      'tt1234567',
      expect.objectContaining({ title: 'Updated Shared Title' }),
      'testhash',
      'owner-code'
    );
  });

  it('passes the owner share code when deleting a shared item', () => {
    confirm.open.mockReturnValue(of(true));
    fixture.componentRef.setInput('collectionItem', buildItem({ ownerShareCode: 'owner-code' }));
    fixture.detectChanges();

    component['onDelete']();

    expect(api.deleteByExternalId).toHaveBeenCalledWith('omdb', 'tt1234567', 'testhash', 'owner-code');
  });

  it('computes genre and tags text from draft item', () => {
    expect(component['genreText']()).toBe('Drama, Thriller');
    expect(component['tagsText']()).toBe('#action');
  });

  it('keeps the former watch later tag in editable tag text', () => {
    fixture.componentRef.setInput('collectionItem', buildItem({ tags: [MOVIE_TAG, '#action', WATCH_LATER_TAG] }));
    fixture.detectChanges();
    component.ngOnInit();

    expect(component['tagsText']()).toBe(`${MOVIE_TAG} #action ${WATCH_LATER_TAG}`);
  });

  it('keeps the former wishlist tag in editable tag text', () => {
    fixture.componentRef.setInput('collectionItem', buildItem({ tags: [MOVIE_TAG, '#action', WISHLIST_TAG] }));
    fixture.detectChanges();
    component.ngOnInit();

    expect(component['tagsText']()).toBe(`${MOVIE_TAG} #action ${WISHLIST_TAG}`);
  });

  it('keeps completed in editable tag text', () => {
    fixture.componentRef.setInput('collectionItem', buildItem({ tags: [MOVIE_TAG, COMPLETED_TAG, '#action'] }));
    fixture.detectChanges();
    component.ngOnInit();

    expect(component['tagsText']()).toBe(`${MOVIE_TAG} ${COMPLETED_TAG} #action`);
  });

  it('keeps favorite in editable tag text', () => {
    fixture.componentRef.setInput('collectionItem', buildItem({ tags: [MOVIE_TAG, FAVORITE_TAG, '#action'] }));
    fixture.detectChanges();
    component.ngOnInit();

    expect(component['tagsText']()).toBe(`${MOVIE_TAG} ${FAVORITE_TAG} #action`);
  });

  it('keeps watched as editable custom tag text', () => {
    fixture.componentRef.setInput('collectionItem', buildItem({ tags: [MOVIE_TAG, CUSTOM_WATCHED_TAG, '#action'] }));
    fixture.detectChanges();
    component.ngOnInit();

    expect(component['tagsText']()).toBe(`${MOVIE_TAG} ${CUSTOM_WATCHED_TAG} #action`);
  });

  it('keeps the former watch later tag in detail tags', () => {
    fixture.componentRef.setInput('collectionItem', buildItem({ tags: [MOVIE_TAG, '#action', WATCH_LATER_TAG] }));
    fixture.detectChanges();

    expect(component['detailTags']()).toEqual([MOVIE_TAG, '#action', WATCH_LATER_TAG]);
  });

  it('keeps the former wishlist tag in detail tags', () => {
    fixture.componentRef.setInput('collectionItem', buildItem({ tags: [MOVIE_TAG, '#action', WISHLIST_TAG] }));
    fixture.detectChanges();

    expect(component['detailTags']()).toEqual([MOVIE_TAG, '#action', WISHLIST_TAG]);
  });

  it('keeps completed in detail tags', () => {
    fixture.componentRef.setInput('collectionItem', buildItem({ tags: [MOVIE_TAG, COMPLETED_TAG, '#action'] }));
    fixture.detectChanges();

    expect(component['detailTags']()).toEqual([MOVIE_TAG, COMPLETED_TAG, '#action']);
  });

  it('keeps favorite in detail tags', () => {
    fixture.componentRef.setInput('collectionItem', buildItem({ tags: [MOVIE_TAG, FAVORITE_TAG, '#action'] }));
    fixture.detectChanges();

    expect(component['detailTags']()).toEqual([MOVIE_TAG, FAVORITE_TAG, '#action']);
  });

  it('shows watched as a custom detail tag', () => {
    fixture.componentRef.setInput('collectionItem', buildItem({ tags: [MOVIE_TAG, CUSTOM_WATCHED_TAG, '#action'] }));
    fixture.detectChanges();

    expect(component['detailTags']()).toEqual([MOVIE_TAG, CUSTOM_WATCHED_TAG, '#action']);
  });

  it('uses N/A when tracking episode progress is not set', () => {
    fixture.componentRef.setInput('collectionItem', buildItem({ listType: 'tracking', tags: [SERIES_TAG] }));
    fixture.detectChanges();

    expect(component['episodeProgressText']()).toBe('Fallback.NotAvailable');
  });

  it('does not load series tracking data for tracking movies', () => {
    fixture.componentRef.setInput('collectionItem', buildItem({ listType: 'tracking', contentType: 'movie' }));
    fixture.detectChanges();
    component.ngOnInit();

    expect(api.getTrackingSeasonsByExternalId).not.toHaveBeenCalled();
    expect(api.getTrackingCompletedEpisodesByExternalId).not.toHaveBeenCalled();
  });

  it('loads watched episodes on init for tracking items', () => {
    api.getTrackingCompletedEpisodesByExternalId.mockReturnValue(
      of({
        completedEpisodes: [{ season: 1, episode: 2 }],
        lastCompletedEpisode: { season: 1, episode: 2 },
        item: { hash: 'testhash' },
      })
    );
    fixture.componentRef.setInput('collectionItem', buildItem({ listType: 'tracking', tags: [SERIES_TAG] }));
    fixture.detectChanges();
    component.ngOnInit();

    expect(api.getTrackingCompletedEpisodesByExternalId).toHaveBeenCalledWith('omdb', 'tt1234567');
    expect(component['completedEpisodes']()).toEqual([{ season: 1, episode: 2 }]);
    expect(component['episodeProgressText']()).toBe('S01E02');
  });

  it('loads shared owner tracking data using owner share code', () => {
    fixture.componentRef.setInput(
      'collectionItem',
      buildItem({ listType: 'tracking', tags: [SERIES_TAG], ownerShareCode: 'owner-code' })
    );
    fixture.detectChanges();

    component.ngOnInit();

    expect(api.getTrackingSeasonsByExternalId).toHaveBeenCalledWith('omdb', 'tt1234567', 'owner-code');
    expect(api.getTrackingCompletedEpisodesByExternalId).toHaveBeenCalledWith('omdb', 'tt1234567', 'owner-code');
  });

  it('opens watched episodes dialog on manage watched episodes', () => {
    fixture.componentRef.setInput('collectionItem', buildItem({ listType: 'tracking', tags: [SERIES_TAG] }));
    fixture.detectChanges();
    component['completedEpisodes'].set([{ season: 1, episode: 2 }]);

    component['onManageCompletedEpisodes']();

    expect(portal.openStacked).toHaveBeenCalledWith(
      expect.any(Function),
      expect.objectContaining({
        imdbId: 'tt1234567',
        externalProvider: 'omdb',
        externalItemId: 'tt1234567',
        itemTitle: 'Test Movie',
        canUpdate: true,
        saved: expect.any(Function),
      })
    );
  });

  it.each(['catalog/123', `catalog/${'日'.repeat(504)}`])(
    'passes the primary OMDb identity to both tracking dialogs without an IMDb ID (case %#)',
    (externalItemId) => {
      fixture.componentRef.setInput(
        'collectionItem',
        buildItem({ listType: 'tracking', tags: [SERIES_TAG], IMDbId: undefined, externalItemId })
      );
      fixture.detectChanges();

      component['onManageSeriesMetadata']();
      component['onManageCompletedEpisodes']();

      expect(portal.openStacked).toHaveBeenCalledTimes(2);
      for (const [, inputs] of portal.openStacked.mock.calls) {
        expect(inputs).toMatchObject({ externalProvider: 'omdb', externalItemId });
      }
    }
  );

  it('threads shared owner code to tracking management dialogs', () => {
    sharesState.setState('incoming', [
      {
        ownerUserShareCode: 'owner-code',
        ownerDisplayName: null,
        ownerAvatarRevision: null,
        ownerUsername: 'Owner',
        grants: [
          {
            listType: 'tracking',
            contentType: 'series',
            canRead: true,
            canCreate: false,
            canUpdate: true,
            canDelete: false,
            readMode: 'all',
          },
        ],
      },
    ]);
    fixture.componentRef.setInput(
      'collectionItem',
      buildItem({ listType: 'tracking', tags: [SERIES_TAG], ownerShareCode: 'owner-code' })
    );
    fixture.detectChanges();

    component['onManageSeriesMetadata']();
    component['onManageCompletedEpisodes']();

    expect(portal.openStacked).toHaveBeenNthCalledWith(
      1,
      SeriesSeasonMetadataDialog,
      expect.objectContaining({ ownerShareCode: 'owner-code', canUpdate: true })
    );
    expect(portal.openStacked).toHaveBeenNthCalledWith(
      2,
      expect.any(Function),
      expect.objectContaining({ ownerShareCode: 'owner-code' })
    );
  });

  it('reports all episodes completed only when every available episode is completed', () => {
    fixture.componentRef.setInput('collectionItem', buildItem({ listType: 'tracking', tags: [SERIES_TAG] }));
    fixture.detectChanges();
    component['seriesSeasons'].set([{ season: 1, episodes: 2 }]);
    component['seriesSeasonsHash'].set('loaded');
    component['completedEpisodes'].set([{ season: 1, episode: 1 }]);
    component['completedEpisodesHash'].set('loaded');

    expect(component['allEpisodesCompleted']()).toBe(false);

    component['completedEpisodes'].set([
      { season: 1, episode: 1 },
      { season: 1, episode: 2 },
    ]);

    expect(component['allEpisodesCompleted']()).toBe(true);
    component['completedEpisodesHash'].set('different');
    expect(component['allEpisodesCompleted']()).toBe(false);
  });

  it('does not report all episodes completed without season metadata', () => {
    fixture.componentRef.setInput('collectionItem', buildItem({ listType: 'tracking', tags: [SERIES_TAG] }));
    fixture.detectChanges();
    component['seriesSeasons'].set([]);
    component['seriesSeasonsHash'].set('loaded');
    component['completedEpisodes'].set([{ season: 1, episode: 1 }]);
    component['completedEpisodesHash'].set('loaded');

    expect(component['allEpisodesCompleted']()).toBe(false);
  });

  it('uses completed tag while completed episode data is loading', () => {
    fixture.componentRef.setInput(
      'collectionItem',
      buildItem({ listType: 'tracking', tags: [SERIES_TAG, COMPLETED_TAG] })
    );
    fixture.detectChanges();

    expect(component['allEpisodesCompleted']()).toBe(true);
  });

  it('opens the manual series metadata dialog', () => {
    api.getTrackingSeasonsByExternalId.mockReturnValue(
      of({ seasons: [{ season: 1, episodes: 2 }], item: { hash: 'read-hash' } })
    );
    fixture.componentRef.setInput('collectionItem', buildItem({ listType: 'tracking', tags: [SERIES_TAG] }));
    fixture.detectChanges();
    component.ngOnInit();

    component['onManageSeriesMetadata']();

    expect(portal.openStacked).toHaveBeenCalledWith(SeriesSeasonMetadataDialog, {
      imdbId: 'tt1234567',
      externalProvider: 'omdb',
      externalItemId: 'tt1234567',
      itemTitle: 'Test Movie',
      canUpdate: true,
      initialHash: 'read-hash',
      initialSeasons: [{ season: 1, episodes: 2 }],
      saved: expect.any(Function),
    });
  });

  it('waits for the saved seasons before opening the manual editor', async () => {
    const seasons = [
      { season: 1, episodes: 3 },
      { season: 2, episodes: 4 },
    ];
    const initial = new Subject<{ seasons: typeof seasons; item: { hash: string } }>();
    api.getTrackingSeasonsByExternalId.mockReturnValue(initial);
    fixture.componentRef.setInput(
      'collectionItem',
      buildItem({ contentType: 'series', listType: 'tracking', IMDbId: undefined, externalItemId: 'catalog/123' })
    );
    await fixture.whenStable();
    component.ngOnInit();
    component['onManageSeriesMetadata']();
    expect(api.getTrackingSeasonsByExternalId).toHaveBeenCalledOnce();
    expect(portal.openStacked).not.toHaveBeenCalled();

    initial.next({ seasons, item: { hash: 'loaded' } });
    component['onManageSeriesMetadata']();
    expect(portal.openStacked).toHaveBeenCalledExactlyOnceWith(
      SeriesSeasonMetadataDialog,
      expect.objectContaining({ initialSeasons: seasons, initialHash: 'loaded' })
    );
  });

  it('retries failed season reads without treating a failure as an empty season list', async () => {
    const retry = new Subject<{ seasons: { season: number; episodes: number }[]; item: { hash: string } }>();
    api.getTrackingSeasonsByExternalId
      .mockReturnValueOnce(throwError(() => new Error('Unavailable')))
      .mockReturnValueOnce(retry);
    fixture.componentRef.setInput('collectionItem', buildItem({ contentType: 'series', listType: 'tracking' }));
    await fixture.whenStable();
    component.ngOnInit();
    component['onManageSeriesMetadata']();
    component['onManageSeriesMetadata']();
    expect(api.getTrackingSeasonsByExternalId).toHaveBeenCalledTimes(2);
    expect(portal.openStacked).not.toHaveBeenCalled();

    const seasons = [{ season: 1, episodes: 3 }];
    retry.next({ seasons, item: { hash: 'retried' } });
    expect(portal.openStacked).toHaveBeenCalledExactlyOnceWith(
      SeriesSeasonMetadataDialog,
      expect.objectContaining({ initialSeasons: seasons, initialHash: 'retried' })
    );
  });

  it.each(['success', 'failure'])('keeps the saved episode revision after a late initial read: %s', async (outcome) => {
    const item = buildItem({ contentType: 'series', listType: 'tracking' });
    const seasons = [{ season: 1, episodes: 3, titles: ['Pilot'] }];
    const initialSeasons = new Subject<{ seasons: typeof seasons; item: CollectionItemModel }>();
    const initialProgress = new Subject<{
      completedEpisodes: { season: number; episode: number }[];
      item: CollectionItemModel;
    }>();
    api.getTrackingSeasonsByExternalId.mockReturnValue(initialSeasons);
    api.getTrackingCompletedEpisodesByExternalId.mockReturnValue(initialProgress);
    fixture.componentRef.setInput('collectionItem', item);
    await fixture.whenStable();
    component.ngOnInit();
    component['onManageCompletedEpisodes']();
    const inputs = portal.openStacked.mock.calls[0][1];
    inputs.saved([{ season: 1, episode: 3 }], { ...item, hash: 'saved' }, seasons);
    initialSeasons.next({ seasons: [], item });
    if (outcome === 'success') initialProgress.next({ completedEpisodes: [], item });
    else initialProgress.error(new Error('Unavailable'));

    component['onManageSeriesMetadata']();
    expect(portal.openStacked.mock.calls[1][1].initialSeasons).toEqual(seasons);
    expect(portal.openStacked.mock.calls[1][1].initialHash).toBe('saved');
    expect(component['episodeProgressText']()).toBe('S01E03');
    expect(component['completedEpisodesHash']()).toBe('saved');
    expect(component.collectionItem().hash).toBe('saved');
  });

  it('uses the progress returned by provider refresh instead of assigning the new hash to cached episodes', async () => {
    const item = buildItem({ contentType: 'series', listType: 'tracking' });
    const seasons = [{ season: 1, episodes: 2 }];
    api.getTrackingSeasonsByExternalId.mockReturnValue(of({ seasons, item }));
    api.getTrackingCompletedEpisodesByExternalId.mockReturnValue(
      of({ completedEpisodes: [{ season: 1, episode: 1 }], item })
    );
    fixture.componentRef.setInput('collectionItem', item);
    await fixture.whenStable();
    component.ngOnInit();
    expect(component['episodeProgressText']()).toBe('S01E01');
    component['onManageSeriesMetadata']();
    const editor = portal.openStacked.mock.calls[0][1];
    editor.saved(seasons, { ...item, hash: 'refreshed' }, [{ season: 1, episode: 2 }]);
    expect(component['episodeProgressText']()).toBe('S01E02');
    expect(component['completedEpisodesHash']()).toBe('refreshed');
    editor.saved(seasons, { ...item, hash: 'cleared' }, []);
    expect(component['completedEpisodes']()).toEqual([]);
    expect(component['completedEpisodesHash']()).toBe('cleared');
  });

  it.each(['before', 'after'])('prunes progress loaded %s a season reduction in the item dialog', async (timing) => {
    const item = buildItem({ contentType: 'series', listType: 'tracking' });
    const progress = {
      item,
      completedEpisodes: [
        { season: 1, episode: 1 },
        { season: 1, episode: 3 },
      ],
    };
    const initialProgress = new Subject<typeof progress>();
    api.getTrackingCompletedEpisodesByExternalId
      .mockReturnValueOnce(initialProgress)
      .mockReturnValue(of({ completedEpisodes: [progress.completedEpisodes[0]], item: { ...item, hash: 'reduced' } }));
    fixture.componentRef.setInput('collectionItem', item);
    await fixture.whenStable();
    component.ngOnInit();
    component['onManageSeriesMetadata']();
    if (timing === 'before') initialProgress.next(progress);
    portal.openStacked.mock.calls[0][1].saved([{ season: 1, episodes: 1 }], { ...item, hash: 'reduced' });
    if (timing === 'after') initialProgress.next(progress);

    expect(component['episodeProgressText']()).toBe('S01E01');
    expect(component.collectionItem().hash).toBe('reduced');
    expect(component['completedEpisodesHash']()).toBe('reduced');
  });

  it('deletes an item after confirmation', () => {
    const spinnerSetState = vi.spyOn(spinnerLoadingState, 'setState');
    confirm.open.mockReturnValue(of(true));

    component['onDelete']();

    expect(confirm.open).toHaveBeenCalledWith('Confirm.Delete', {
      destructive: true,
      confirmationText: 'Test Movie',
      actionLabel: 'DeleteFromCollection',
    });
    expect(api.deleteByExternalId).toHaveBeenCalledWith('omdb', 'tt1234567', 'testhash', undefined);
    expect(collectionService.deleteCollectionItem).toHaveBeenCalledWith(
      expect.objectContaining({ externalProvider: 'omdb', externalItemId: 'tt1234567' }),
      undefined
    );
    expect(collectionService.triggerReload).toHaveBeenCalled();
    expect(portal.closeAll).toHaveBeenCalled();
    expect(router.navigate).toHaveBeenCalledWith([], {
      queryParams: { item: null, itemOwner: null },
      queryParamsHandling: 'merge',
      replaceUrl: true,
    });
    expect(spinnerSetState).toHaveBeenCalledWith('show', true);
    expect(spinnerSetState).toHaveBeenCalledWith('show', false);
    expect(toastState.state.message()).toBe('Toast.DeleteItem');
  });

  it('does not delete when confirmation is declined', () => {
    confirm.open.mockReturnValue(of(false));

    component['onDelete']();

    expect(api.deleteByExternalId).not.toHaveBeenCalled();
    expect(collectionService.deleteCollectionItem).not.toHaveBeenCalled();
    expect(portal.closeAll).not.toHaveBeenCalled();
    expect(toastState.state.message()).toBe('');
  });

  it('saves changes directly and updates state', async () => {
    const spinnerSetState = vi.spyOn(spinnerLoadingState, 'setState');
    confirm.open.mockReturnValue(of(true));
    component['form'].title().value.set('Updated Title');

    await component['onSaveChanges']();

    expect(confirm.open).not.toHaveBeenCalled();
    expect(api.updateByExternalId).toHaveBeenCalledWith(
      'omdb',
      'tt1234567',
      expect.objectContaining({ title: 'Updated Title' }),
      'testhash',
      undefined
    );
    expect(collectionService.updateCollectionItem).toHaveBeenCalledWith(
      expect.objectContaining({ externalProvider: 'omdb', externalItemId: 'tt1234567' }),
      expect.any(Object),
      undefined,
      'library'
    );
    expect(collectionService.triggerReload).toHaveBeenCalled();
    expect(spinnerSetState).toHaveBeenCalledWith('show', true);
    expect(spinnerSetState).toHaveBeenCalledWith('show', false);
    expect(toastState.state.message()).toBe('Toast.EditItem');
    expect(component['editMode']()).toBe(false);
  });

  it('saves tracking item changes against the tracking list', async () => {
    confirm.open.mockReturnValue(of(true));
    fixture.componentRef.setInput('collectionItem', buildItem({ listType: 'tracking', watched: true }));
    fixture.detectChanges();
    component.ngOnInit();
    component['form'].title().value.set('Updated Title');

    await component['onSaveChanges']();

    expect(api.updateByExternalId).toHaveBeenCalledWith(
      'omdb',
      'tt1234567',
      expect.objectContaining({ title: 'Updated Title' }),
      'testhash',
      undefined,
      'tracking'
    );
  });

  it('revalidates book progress when the sibling field recovers the range', async () => {
    fixture.componentRef.setInput(
      'collectionItem',
      buildItem({
        listType: 'tracking',
        contentType: 'book',
        externalProvider: 'openlibrary',
        externalItemId: '9780306406157',
        IMDbId: undefined,
        progressCurrent: 50,
        progressTotal: 100,
      })
    );
    fixture.detectChanges();
    component.ngOnInit();
    component['onEdit']();

    component['form'].progressCurrent().value.set(150);
    fixture.detectChanges();
    await fixture.whenStable();

    expect(component['formErrors'].progressCurrent.progressRange()).toBe(true);
    expect(component['form']().valid()).toBe(false);

    component['form'].progressTotal().value.set(200);
    fixture.detectChanges();
    await fixture.whenStable();

    expect(component['formErrors'].progressCurrent.progressRange()).toBe(false);
    expect(component['formErrors'].progressTotal.progressRange()).toBe(false);
    expect(component['form']().valid()).toBe(true);
  });

  it('saves books list item changes against the books list list', async () => {
    confirm.open.mockReturnValue(of(true));
    fixture.componentRef.setInput(
      'collectionItem',
      buildItem({ listType: 'books', contentType: 'book', externalProvider: 'openlibrary' })
    );
    fixture.detectChanges();
    component.ngOnInit();
    component['form'].title().value.set('Updated Book');

    await component['onSaveChanges']();

    expect(api.updateByExternalId).toHaveBeenCalledWith(
      'openlibrary',
      'tt1234567',
      expect.objectContaining({ title: 'Updated Book', contentType: 'book' }),
      'testhash',
      undefined,
      'books'
    );
  });

  it('saves music list item changes against the music list', async () => {
    confirm.open.mockReturnValue(of(true));
    fixture.componentRef.setInput(
      'collectionItem',
      buildItem({
        listType: 'music',
        contentType: 'album',
        externalProvider: 'musicbrainz',
        externalItemId: '98e4d2ce-0a1b-4ead-8f9a-39c576f979b2',
      })
    );
    fixture.detectChanges();
    component.ngOnInit();
    component['form'].title().value.set('Updated Album');

    await component['onSaveChanges']();

    expect(api.updateByExternalId).toHaveBeenCalledWith(
      'musicbrainz',
      '98e4d2ce-0a1b-4ead-8f9a-39c576f979b2',
      expect.objectContaining({ title: 'Updated Album', contentType: 'album' }),
      'testhash',
      undefined,
      'music'
    );
  });

  it('saves edited external ratings', async () => {
    confirm.open.mockReturnValue(of(true));
    component['form'].rate().value.set('8.6');
    component['form'].rottenTomatoesRate().value.set('97%');
    component['form'].metacriticRate().value.set('86/100');

    await component['onSaveChanges']();

    expect(api.updateByExternalId).toHaveBeenCalledWith(
      'omdb',
      'tt1234567',
      expect.objectContaining({ rate: '8.6', rottenTomatoesRate: '97%', metacriticRate: '86/100' }),
      'testhash',
      undefined
    );
  });

  it('reloads tracker state for the saved content type and ignores the earlier lookup', async () => {
    const pending = new Subject<CollectionItemsPageModel>();
    api.getMatchedItems.mockReturnValueOnce(pending);
    component.ngOnInit();
    const tracker = buildApiItem({ listType: 'tracking', contentType: 'series' });
    api.getMatchedItems.mockReturnValueOnce(of({ items: [tracker], page: { hasMore: false } }));
    api.updateByExternalId.mockReturnValueOnce(of({ item: buildApiItem({ contentType: 'series' }) }));
    confirm.open.mockReturnValue(of(true));
    component['form'].contentType().value.set('series');

    await component['onSaveChanges']();
    pending.error(new Error('stale request'));

    expect(component['trackingItem']()).toEqual(tracker);
    expect(toastState.state.message()).toBe('Toast.EditItem');
    expect(api.updateByExternalId).toHaveBeenCalledWith(
      'omdb',
      'tt1234567',
      expect.objectContaining({ contentType: 'series' }),
      'testhash',
      undefined
    );
  });

  it('validates edited IMDb rate format', async () => {
    for (const validRate of ['', '0', '0.0', '8.5', '10', '10.0']) {
      component['form'].rate().value.set(validRate);
      expect(component['formErrors'].rate.rateFormat()).toBe(false);
    }

    for (const invalidRate of ['10.1', '8.55', '-1', 'abc']) {
      component['form'].rate().value.set(invalidRate);
      expect(component['formErrors'].rate.rateFormat()).toBe(true);
    }

    await component['onSaveChanges']();

    expect(confirm.open).not.toHaveBeenCalled();
    expect(api.updateByExternalId).not.toHaveBeenCalled();
  });

  it('validates edited Rotten Tomatoes rate format', async () => {
    for (const validRate of ['', '0%', '96%', '100%']) {
      component['form'].rottenTomatoesRate().value.set(validRate);
      expect(component['formErrors'].rottenTomatoesRate.rateFormat()).toBe(false);
    }

    for (const invalidRate of ['101%', '96', '96.5%', 'abc']) {
      component['form'].rottenTomatoesRate().value.set(invalidRate);
      expect(component['formErrors'].rottenTomatoesRate.rateFormat()).toBe(true);
    }

    await component['onSaveChanges']();

    expect(confirm.open).not.toHaveBeenCalled();
    expect(api.updateByExternalId).not.toHaveBeenCalled();
  });

  it('validates edited Metacritic rate format', async () => {
    for (const validRate of ['', '0/100', '59/100', '100/100']) {
      component['form'].metacriticRate().value.set(validRate);
      expect(component['formErrors'].metacriticRate.rateFormat()).toBe(false);
    }

    for (const invalidRate of ['101/100', '59', '59/10', '59%', 'abc']) {
      component['form'].metacriticRate().value.set(invalidRate);
      expect(component['formErrors'].metacriticRate.rateFormat()).toBe(true);
    }

    await component['onSaveChanges']();

    expect(confirm.open).not.toHaveBeenCalled();
    expect(api.updateByExternalId).not.toHaveBeenCalled();
  });

  it.each([
    { field: 'title', value: 'Renamed', genre: ['Drama, Film', 'Életrajz'], tags: ['#movie night', '#screen,blue'] },
    { field: 'genreText', value: 'Drama, Comedy', genre: ['Drama', 'Comedy'], tags: ['#movie night', '#screen,blue'] },
    { field: 'tagsText', value: '#new #other', genre: ['Drama, Film', 'Életrajz'], tags: ['#new', '#other'] },
  ] as const)('only parses changed lists when editing $field', async ({ field, value, genre, tags }) => {
    const item = buildItem({ genre: ['Drama, Film', 'Életrajz'], tags: ['#movie night', '#screen,blue'] });
    fixture.componentRef.setInput('collectionItem', item);
    component.ngOnInit();
    component['onEdit']();
    component['form'][field]().value.set(value);

    await component['onSaveChanges']();

    expect(api.updateByExternalId.mock.calls[0][2]).toMatchObject({
      title: field === 'title' ? value : item.title,
      genre,
      tags,
    });
  });

  it('preserves favorite when saving regular edits', async () => {
    confirm.open.mockReturnValue(of(true));
    fixture.componentRef.setInput('collectionItem', buildItem({ tags: [MOVIE_TAG, FAVORITE_TAG, '#action'] }));
    fixture.detectChanges();
    component.ngOnInit();
    component['form'].title().value.set('Updated Title');

    await component['onSaveChanges']();

    expect(api.updateByExternalId).toHaveBeenCalledWith(
      'omdb',
      'tt1234567',
      expect.objectContaining({ tags: [MOVIE_TAG, FAVORITE_TAG, '#action'], favorite: true }),
      'testhash',
      undefined
    );
  });

  it('preserves completed when saving regular edits', async () => {
    confirm.open.mockReturnValue(of(true));
    fixture.componentRef.setInput('collectionItem', buildItem({ tags: [MOVIE_TAG, COMPLETED_TAG, '#action'] }));
    fixture.detectChanges();
    component.ngOnInit();
    component['form'].title().value.set('Updated Title');

    await component['onSaveChanges']();

    expect(api.updateByExternalId).toHaveBeenCalledWith(
      'omdb',
      'tt1234567',
      expect.objectContaining({ tags: [MOVIE_TAG, COMPLETED_TAG, '#action'] }),
      'testhash',
      undefined
    );
  });

  it('clears external ratings when changing the IMDb ID', async () => {
    confirm.open.mockReturnValue(of(true));
    fixture.componentRef.setInput(
      'collectionItem',
      buildItem({
        rottenTomatoesRate: '96%',
        metacriticRate: '85/100',
        externalIds: [
          { source: 'omdb', id: 'tt1234567' },
          { source: 'imdb', id: 'tt1234567' },
        ],
      })
    );
    fixture.detectChanges();
    component.ngOnInit();
    component['form'].IMDbId().value.set('tt7654321');

    await component['onSaveChanges']();

    expect(api.updateByExternalId).toHaveBeenCalledWith(
      'omdb',
      'tt1234567',
      expect.objectContaining({
        IMDbId: 'tt7654321',
        rottenTomatoesRate: '',
        metacriticRate: '',
        externalIds: [
          { source: 'omdb', id: 'tt7654321' },
          { source: 'imdb', id: 'tt7654321' },
        ],
      }),
      'testhash',
      undefined
    );
  });

  it('extracts IMDb id from URL when saving edited identity', async () => {
    confirm.open.mockReturnValue(of(true));
    const updated = buildApiItem({ IMDbId: 'tt7654321', externalItemId: 'tt7654321' });
    api.updateByExternalId.mockReturnValue(of({ item: updated }));
    fixture.componentRef.setInput(
      'collectionItem',
      buildItem({
        externalIds: [
          { source: 'omdb', id: 'tt1234567' },
          { source: 'imdb', id: 'tt1234567' },
        ],
      })
    );
    fixture.detectChanges();
    component.ngOnInit();
    component['form'].IMDbId().value.set('https://www.imdb.com/title/tt7654321/');

    await component['onSaveChanges']();

    expect(api.getMatchedItems).toHaveBeenLastCalledWith(
      expect.objectContaining({ identities: [{ source: 'omdb', id: 'tt7654321' }] })
    );
    expect(api.updateByExternalId).toHaveBeenCalledWith(
      'omdb',
      'tt1234567',
      expect.objectContaining({
        IMDbId: 'tt7654321',
        externalItemId: 'tt7654321',
        externalIds: [
          { source: 'omdb', id: 'tt7654321' },
          { source: 'imdb', id: 'tt7654321' },
        ],
      }),
      'testhash',
      undefined
    );
  });

  it('preserves an edited draft when discard confirmation is declined', async () => {
    confirm.open.mockReturnValue(of(false));
    component['editMode'].set(true);
    component['form'].title().value.set('Updated Title');
    component['form'].title().markAsDirty();

    await component['onDiscardEdits']();

    expect(api.updateByExternalId).not.toHaveBeenCalled();
    expect(collectionService.updateCollectionItem).not.toHaveBeenCalled();
    expect(component['editMode']()).toBe(true);
    expect(component['form'].title().value()).toBe('Updated Title');
    confirm.open.mockReturnValue(of(true));
    await component['onDiscardEdits']();
    expect(component['editMode']()).toBe(false);
  });

  it('does not save when title is empty', async () => {
    component['form'].title().value.set('  ');

    await component['onSaveChanges']();

    expect(confirm.open).not.toHaveBeenCalled();
    expect(api.updateByExternalId).not.toHaveBeenCalled();
    expect(toastState.state.message()).toBe('');
  });

  it('does not save when IMDbId is empty', async () => {
    component['form'].IMDbId().value.set('  ');

    await component['onSaveChanges']();

    expect(confirm.open).not.toHaveBeenCalled();
    expect(api.updateByExternalId).not.toHaveBeenCalled();
    expect(toastState.state.message()).toBe('');
  });

  it('saves former virtual tags as custom tags', async () => {
    confirm.open.mockReturnValue(of(true));
    component['form'].tagsText().value.set(CUSTOM_UNWATCHED_TAG);

    await component['onSaveChanges']();

    expect(api.updateByExternalId).toHaveBeenCalledWith(
      'omdb',
      'tt1234567',
      expect.objectContaining({ tags: [CUSTOM_UNWATCHED_TAG], contentType: 'movie' }),
      'testhash',
      undefined
    );
  });

  it('saves former server-managed tags as custom tags', async () => {
    confirm.open.mockReturnValue(of(true));
    component['form'].tagsText().value.set(COMPLETED_TAG);

    await component['onSaveChanges']();

    expect(api.updateByExternalId).toHaveBeenCalledWith(
      'omdb',
      'tt1234567',
      expect.objectContaining({ tags: [COMPLETED_TAG], contentType: 'movie' }),
      'testhash',
      undefined
    );
  });

  it('saves former user action tags as custom tags', async () => {
    confirm.open.mockReturnValue(of(true));
    component['form'].tagsText().value.set(FAVORITE_TAG);

    await component['onSaveChanges']();

    expect(api.updateByExternalId).toHaveBeenCalledWith(
      'omdb',
      'tt1234567',
      expect.objectContaining({ tags: [FAVORITE_TAG], contentType: 'movie' }),
      'testhash',
      undefined
    );
  });

  it('saves former watch later tags as custom tags', async () => {
    confirm.open.mockReturnValue(of(true));
    component['form'].tagsText().value.set(WATCH_LATER_TAG);

    await component['onSaveChanges']();

    expect(api.updateByExternalId).toHaveBeenCalledWith(
      'omdb',
      'tt1234567',
      expect.objectContaining({ tags: [WATCH_LATER_TAG], contentType: 'movie' }),
      'testhash',
      undefined
    );
  });

  it('saves former wishlist tags as custom tags', async () => {
    confirm.open.mockReturnValue(of(true));
    component['form'].tagsText().value.set(WISHLIST_TAG);

    await component['onSaveChanges']();

    expect(api.updateByExternalId).toHaveBeenCalledWith(
      'omdb',
      'tt1234567',
      expect.objectContaining({ tags: [WISHLIST_TAG], contentType: 'movie' }),
      'testhash',
      undefined
    );
  });

  it('updates watch later items against the watch later list', async () => {
    confirm.open.mockReturnValue(of(true));
    fixture.componentRef.setInput('collectionItem', buildItem({ listType: 'up-next' }));
    fixture.detectChanges();
    component.ngOnInit();
    component['form'].tagsText().value.set('#later');

    await component['onSaveChanges']();

    expect(api.updateByExternalId).toHaveBeenCalledWith(
      'omdb',
      'tt1234567',
      expect.objectContaining({ tags: ['#later'] }),
      'testhash',
      undefined,
      'up-next'
    );
  });

  it('updates wishlist items against the wishlist list', async () => {
    confirm.open.mockReturnValue(of(true));
    fixture.componentRef.setInput('collectionItem', buildItem({ listType: 'wishlist' }));
    fixture.detectChanges();
    component.ngOnInit();
    component['form'].tagsText().value.set('#wishlist-custom');

    await component['onSaveChanges']();

    expect(api.updateByExternalId).toHaveBeenCalledWith(
      'omdb',
      'tt1234567',
      expect.objectContaining({ tags: ['#wishlist-custom'] }),
      'testhash',
      undefined,
      'wishlist'
    );
  });

  it('saves custom tags without a type tag', async () => {
    confirm.open.mockReturnValue(of(true));
    component['form'].tagsText().value.set('#action');

    await component['onSaveChanges']();

    expect(confirm.open).not.toHaveBeenCalled();
    expect(api.updateByExternalId).toHaveBeenCalledWith(
      'omdb',
      'tt1234567',
      expect.objectContaining({ tags: ['#action'], contentType: 'movie' }),
      'testhash',
      undefined
    );
  });

  it('saves former type tags as custom tags', async () => {
    confirm.open.mockReturnValue(of(true));
    component['form'].tagsText().value.set(`${SERIES_TAG} #drama`);

    await component['onSaveChanges']();

    expect(api.updateByExternalId).toHaveBeenCalledWith(
      'omdb',
      'tt1234567',
      expect.objectContaining({ tags: [SERIES_TAG, '#drama'], contentType: 'movie' }),
      'testhash',
      undefined
    );
  });

  it('allows tracker actions for library series items', () => {
    fixture.componentRef.setInput('collectionItem', buildItem({ tags: [SERIES_TAG] }));
    fixture.detectChanges();

    expect(component['permissionWatch']()).toBe(true);
  });

  it('marks item as watched by copying it to tracking', async () => {
    const spinnerSetState = vi.spyOn(spinnerLoadingState, 'setState');

    await component['onMarkAsFinished']();

    expect(api.addCompletedItemByExternalId).toHaveBeenCalledWith('omdb', 'tt1234567', undefined, undefined);
    expect(component['inTracking']()).toBe(true);
    expect(component['trackingItem']()?.hash).toBe('newhash');
    expect(collectionService.addCollectionItem).toHaveBeenCalledWith(
      expect.objectContaining({ listType: 'tracking' }),
      true
    );
    expect(spinnerSetState).toHaveBeenCalledWith('show', true);
    expect(spinnerSetState).toHaveBeenCalledWith('show', false);
    expect(toastState.state.message()).toBe('Toast.EditItem');
  });

  it('does not run tracking actions when the feature is disabled', async () => {
    TestBed.inject(mainStateToken).setState('collectionFeaturePreferences', {
      ...initialMainState.collectionFeaturePreferences,
      tracking: false,
    });

    await component['onMarkAsFinished']();

    fixture.componentRef.setInput(
      'collectionItem',
      buildItem({ listType: 'up-next', ownerShareCode: 'own-code', tags: [MOVIE_TAG] })
    );
    fixture.detectChanges();
    await component['onMoveToFinished']();

    fixture.componentRef.setInput('collectionItem', buildItem({ tags: [MOVIE_TAG], watched: true }));
    fixture.detectChanges();
    await component['onMarkAsUnfinished']();

    expect(api.addCompletedItemByExternalId).not.toHaveBeenCalled();
    expect(api.deleteCompletedItemByExternalId).not.toHaveBeenCalled();
  });

  it('moves watch later movie items to tracking', async () => {
    const spinnerSetState = vi.spyOn(spinnerLoadingState, 'setState');
    sharesState.setState('userShareCode', 'own-code');
    fixture.componentRef.setInput(
      'collectionItem',
      buildItem({ listType: 'up-next', ownerShareCode: 'own-code', tags: [MOVIE_TAG] })
    );
    fixture.detectChanges();
    component.ngOnInit();

    await component['onMoveToFinished']();

    expect(component['translations'].moveToFinished()).toBe('MoveToFinished');
    expect(api.addCompletedItemByExternalId).toHaveBeenCalledWith('omdb', 'tt1234567', 'own-code', 'up-next');
    expect(collectionService.addCollectionItem).toHaveBeenCalledWith(
      expect.objectContaining({ listType: 'tracking' }),
      true
    );
    expect(collectionService.deleteCollectionItem).toHaveBeenCalledWith(
      expect.objectContaining({ externalProvider: 'omdb', externalItemId: 'tt1234567' }),
      'own-code',
      'up-next'
    );
    expect(component['inFinished']()).toBe(true);
    expect(component['trackingItem']()?.hash).toBe('newhash');
    expect(spinnerSetState).toHaveBeenCalledWith('show', true);
    expect(spinnerSetState).toHaveBeenCalledWith('show', false);
    expect(portal.closeAll).toHaveBeenCalled();
    expect(router.navigate).toHaveBeenCalledWith([], {
      queryParams: { item: null, itemOwner: null },
      queryParamsHandling: 'merge',
      replaceUrl: true,
    });
  });

  it('moves watch later series items to tracking', async () => {
    const spinnerSetState = vi.spyOn(spinnerLoadingState, 'setState');
    sharesState.setState('userShareCode', 'own-code');
    fixture.componentRef.setInput(
      'collectionItem',
      buildItem({ listType: 'up-next', ownerShareCode: 'own-code', tags: [SERIES_TAG] })
    );
    fixture.detectChanges();
    component.ngOnInit();

    await component['onMoveToTracking']();

    expect(component['translations'].moveToTracking()).toBe('MoveToTracking');
    expect(api.addTrackingItemByExternalId).toHaveBeenCalledWith('omdb', 'tt1234567', 'up-next', 'own-code');
    expect(collectionService.addCollectionItem).toHaveBeenCalledWith(
      expect.objectContaining({ listType: 'tracking' }),
      true
    );
    expect(collectionService.deleteCollectionItem).toHaveBeenCalledWith(
      expect.objectContaining({ externalProvider: 'omdb', externalItemId: 'tt1234567' }),
      'own-code',
      'up-next'
    );
    expect(component['inTracking']()).toBe(true);
    expect(component['trackingItem']()?.hash).toBe('newhash');
    expect(spinnerSetState).toHaveBeenCalledWith('show', true);
    expect(spinnerSetState).toHaveBeenCalledWith('show', false);
    expect(portal.closeAll).toHaveBeenCalled();
    expect(router.navigate).toHaveBeenCalledWith([], {
      queryParams: { item: null, itemOwner: null },
      queryParamsHandling: 'merge',
      replaceUrl: true,
    });
  });

  it.each(['movie', 'series'] as const)(
    'copies a shared Up Next %s without removing its source',
    async (contentType) => {
      sharesState.setState('userShareCode', 'own-code');
      fixture.componentRef.setInput(
        'collectionItem',
        buildItem({ contentType, listType: 'up-next', ownerShareCode: 'owner-code' })
      );
      await fixture.whenStable();

      if (contentType === 'movie') {
        expect(component['translations'].moveToFinished()).toBe('CopyToTrackingAsCompleted');
        await component['onMoveToFinished']();
        expect(api.addCompletedItemByExternalId).toHaveBeenCalledWith('omdb', 'tt1234567', 'owner-code', 'up-next');
      } else {
        expect(component['translations'].moveToTracking()).toBe('CopyToTracking');
        await component['onMoveToTracking']();
        expect(api.addTrackingItemByExternalId).toHaveBeenCalledWith('omdb', 'tt1234567', 'up-next', 'owner-code');
      }

      expect(collectionService.addCollectionItem).toHaveBeenCalledWith(
        expect.objectContaining({ ownerShareCode: 'own-code' }),
        true
      );
      expect(collectionService.deleteCollectionItem).not.toHaveBeenCalled();
      expect(collectionService.triggerReload).toHaveBeenCalled();
    }
  );

  it('copies library series items to tracking without deleting the source', async () => {
    const spinnerSetState = vi.spyOn(spinnerLoadingState, 'setState');
    fixture.componentRef.setInput(
      'collectionItem',
      buildItem({ listType: 'library', ownerShareCode: 'owner-code', tags: [SERIES_TAG] })
    );
    fixture.detectChanges();
    component.ngOnInit();

    await component['onCopyToTracking']();

    expect(api.addTrackingItemByExternalId).toHaveBeenCalledWith('omdb', 'tt1234567', undefined, 'owner-code');
    expect(collectionService.addCollectionItem).toHaveBeenCalledWith(
      expect.objectContaining({ listType: 'tracking' }),
      true
    );
    expect(collectionService.deleteCollectionItem).not.toHaveBeenCalled();
    expect(component['inTracking']()).toBe(true);
    expect(component['trackingItem']()?.hash).toBe('newhash');
    expect(collectionService.triggerReload).toHaveBeenCalled();
    expect(spinnerSetState).toHaveBeenCalledWith('show', true);
    expect(spinnerSetState).toHaveBeenCalledWith('show', false);
  });

  it('marks music list albums completed with music source context', async () => {
    fixture.componentRef.setInput(
      'collectionItem',
      buildItem({
        listType: 'music',
        contentType: 'album',
        externalProvider: 'musicbrainz',
        externalItemId: '98e4d2ce-0a1b-4ead-8f9a-39c576f979b2',
        ownerShareCode: 'owner-code',
      })
    );
    fixture.detectChanges();

    await component['onMarkAsFinished']();

    expect(api.addCompletedItemByExternalId).toHaveBeenCalledWith(
      'musicbrainz',
      '98e4d2ce-0a1b-4ead-8f9a-39c576f979b2',
      'owner-code',
      'music'
    );
  });

  it('moves watch later album items to completed tracking', async () => {
    fixture.componentRef.setInput(
      'collectionItem',
      buildItem({
        listType: 'up-next',
        contentType: 'album',
        ownerShareCode: 'own-code',
        externalProvider: 'musicbrainz',
        externalItemId: '98e4d2ce-0a1b-4ead-8f9a-39c576f979b2',
      })
    );
    fixture.detectChanges();
    component.ngOnInit();

    await component['onMoveToFinished']();

    expect(api.addCompletedItemByExternalId).toHaveBeenCalledWith(
      'musicbrainz',
      '98e4d2ce-0a1b-4ead-8f9a-39c576f979b2',
      'own-code',
      'up-next'
    );
    expect(collectionService.deleteCollectionItem).toHaveBeenCalledWith(
      expect.objectContaining({
        externalProvider: 'musicbrainz',
        externalItemId: '98e4d2ce-0a1b-4ead-8f9a-39c576f979b2',
      }),
      'own-code',
      'up-next'
    );
  });

  it('moves watch later album items to tracking', async () => {
    fixture.componentRef.setInput(
      'collectionItem',
      buildItem({
        listType: 'up-next',
        contentType: 'album',
        ownerShareCode: 'own-code',
        externalProvider: 'musicbrainz',
        externalItemId: '98e4d2ce-0a1b-4ead-8f9a-39c576f979b2',
      })
    );
    fixture.detectChanges();
    component.ngOnInit();

    await component['onMoveToTracking']();

    expect(api.addTrackingItemByExternalId).toHaveBeenCalledWith(
      'musicbrainz',
      '98e4d2ce-0a1b-4ead-8f9a-39c576f979b2',
      'up-next',
      'own-code'
    );
  });

  it('copies music list albums to tracking without deleting the source', async () => {
    fixture.componentRef.setInput(
      'collectionItem',
      buildItem({
        listType: 'music',
        contentType: 'album',
        ownerShareCode: 'owner-code',
        externalProvider: 'musicbrainz',
        externalItemId: '98e4d2ce-0a1b-4ead-8f9a-39c576f979b2',
      })
    );
    fixture.detectChanges();
    component.ngOnInit();

    await component['onCopyToTracking']();

    expect(api.addTrackingItemByExternalId).toHaveBeenCalledWith(
      'musicbrainz',
      '98e4d2ce-0a1b-4ead-8f9a-39c576f979b2',
      'music',
      'owner-code'
    );
    expect(collectionService.deleteCollectionItem).not.toHaveBeenCalled();
  });

  it('does not run tracking actions when the feature is disabled', async () => {
    TestBed.inject(mainStateToken).setState('collectionFeaturePreferences', {
      ...initialMainState.collectionFeaturePreferences,
      tracking: false,
    });
    fixture.componentRef.setInput('collectionItem', buildItem({ listType: 'library', tags: [SERIES_TAG] }));
    fixture.detectChanges();

    await component['onCopyToTracking']();

    fixture.componentRef.setInput(
      'collectionItem',
      buildItem({ listType: 'up-next', ownerShareCode: 'own-code', tags: [SERIES_TAG] })
    );
    fixture.detectChanges();
    await component['onMoveToTracking']();

    fixture.componentRef.setInput('collectionItem', buildItem({ listType: 'library', tags: [SERIES_TAG] }));
    fixture.detectChanges();
    component['trackingItem'].set(buildApiItem({ listType: 'tracking', contentType: 'series' }));
    await component['onRemoveFromTracking']();

    expect(api.addTrackingItemByExternalId).not.toHaveBeenCalled();
    expect(api.deleteByExternalId).not.toHaveBeenCalled();
  });

  it('does not re-save when already watched', async () => {
    fixture.componentRef.setInput('collectionItem', buildItem({ tags: [MOVIE_TAG], watched: true }));
    fixture.detectChanges();
    component.ngOnInit();
    confirm.open.mockReturnValue(of(true));

    await component['onMarkAsFinished']();

    expect(confirm.open).not.toHaveBeenCalled();
    expect(api.addCompletedItemByExternalId).not.toHaveBeenCalled();
  });

  it('does not mark wishlist items as watched', async () => {
    fixture.componentRef.setInput('collectionItem', buildItem({ listType: 'wishlist', tags: [MOVIE_TAG] }));
    fixture.detectChanges();
    component.ngOnInit();
    confirm.open.mockReturnValue(of(true));

    await component['onMarkAsFinished']();

    expect(confirm.open).not.toHaveBeenCalled();
    expect(api.addCompletedItemByExternalId).not.toHaveBeenCalled();
  });

  it('marks item as unwatched by removing the tracking item', async () => {
    const spinnerSetState = vi.spyOn(spinnerLoadingState, 'setState');
    const tracker = buildApiItem({ listType: 'tracking', watched: true });
    api.getMatchedItems.mockReturnValue(of({ items: [tracker], page: { hasMore: false } }));
    fixture.componentRef.setInput('collectionItem', buildItem({ watched: true, tags: [MOVIE_TAG, '#action'] }));
    fixture.detectChanges();
    component.ngOnInit();

    await component['onMarkAsUnfinished']();

    expect(api.deleteCompletedItemByExternalId).toHaveBeenCalledWith(
      'omdb',
      'tt1234567',
      tracker.hash,
      expect.objectContaining({ listType: 'library' })
    );
    expect(collectionService.deleteCollectionItem).toHaveBeenCalledWith(tracker, undefined, 'tracking');
    expect(component['inTracking']()).toBe(false);
    expect(component['trackingItem']()).toBeUndefined();
    expect(spinnerSetState).toHaveBeenCalledWith('show', true);
    expect(spinnerSetState).toHaveBeenCalledWith('show', false);
    expect(toastState.state.message()).toBe('Toast.EditItem');
  });

  it('refreshes stale movie completion without removing an already unfinished tracker', async () => {
    const tracker = buildApiItem({ listType: 'tracking', watched: false });
    api.getMatchedItems.mockReturnValue(of({ items: [tracker], page: { hasMore: false } }));
    fixture.componentRef.setInput('collectionItem', buildItem({ watched: true }));
    await fixture.whenStable();

    await component['onMarkAsUnfinished']();

    expect(api.deleteCompletedItemByExternalId).not.toHaveBeenCalled();
    expect(collectionService.deleteCollectionItem).not.toHaveBeenCalled();
    expect(component['finished']()).toBe(false);
    expect(component['trackingItem']()).toEqual(tracker);
  });

  it('marks book as unfinished by clearing completion on the tracking twin', async () => {
    const tracker = buildApiItem({
      listType: 'tracking',
      contentType: 'book',
      externalProvider: 'openlibrary',
      externalItemId: '9780306406157',
      progressCurrent: 23,
      watched: true,
    });
    const unfinished = { ...tracker, watched: false, watchedAt: null, hash: 'after-undo' };
    api.getMatchedItems
      .mockReturnValueOnce(of({ items: [tracker], page: { hasMore: false } }))
      .mockReturnValueOnce(of({ items: [tracker], page: { hasMore: false } }))
      .mockReturnValue(of({ items: [unfinished], page: { hasMore: false } }));
    fixture.componentRef.setInput(
      'collectionItem',
      buildItem({
        listType: 'books',
        watched: true,
        tags: [],
        contentType: 'book',
        externalProvider: 'openlibrary',
        externalItemId: '9780306406157',
      })
    );
    component.ngOnInit();
    await fixture.whenStable();

    await component['onMarkAsUnfinished']();

    expect(api.deleteCompletedItemByExternalId).toHaveBeenCalledWith(
      'openlibrary',
      '9780306406157',
      tracker.hash,
      expect.objectContaining({ listType: 'books' })
    );
    expect(collectionService.deleteCollectionItem).not.toHaveBeenCalled();
    expect(collectionService.updateCollectionItem).toHaveBeenNthCalledWith(
      1,
      tracker,
      unfinished,
      undefined,
      'tracking'
    );
    expect(collectionService.updateCollectionItem).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ listType: 'books' }),
      expect.objectContaining({ listType: 'books', watched: false }),
      undefined,
      'books'
    );

    confirm.open.mockReturnValue(of(true));
    await component['onRemoveFromTracking']();
    expect(api.deleteByExternalId).toHaveBeenCalledWith(
      'openlibrary',
      tracker.externalItemId,
      unfinished.hash,
      undefined,
      'tracking',
      component.collectionItem()
    );
  });

  it('reloads instead of inventing a tracker hash if the lookup after undo fails', async () => {
    const book = {
      contentType: 'book',
      externalProvider: 'openlibrary',
      externalItemId: 'OL123W',
      watched: true,
    } as const;
    const tracker = buildApiItem({ ...book, listType: 'tracking' });
    fixture.componentRef.setInput('collectionItem', buildItem({ ...book, listType: 'books' }));
    await fixture.whenStable();
    api.getMatchedItems
      .mockReturnValueOnce(of({ items: [tracker], page: { hasMore: false } }))
      .mockReturnValueOnce(of({ items: [tracker], page: { hasMore: false } }))
      .mockReturnValueOnce(throwError(() => new Error('offline')));
    component.ngOnInit();

    await component['onMarkAsUnfinished']();

    expect(api.deleteCompletedItemByExternalId).toHaveBeenCalledOnce();
    expect(collectionService.triggerReload).toHaveBeenCalledOnce();
    expect(collectionService.updateCollectionItem).not.toHaveBeenCalled();
    expect(toastState.state.message()).toBe('Toast.TrackingMatchError');
    expect(spinnerLoadingState.state.show()).toBe(false);
  });

  it('clears a shared work through the viewer’s tracked edition and keeps its progress', async () => {
    const externalIds = [{ source: 'isbn' as const, id: '9780306406157' }];
    const source = buildItem({
      listType: 'books',
      contentType: 'book',
      externalProvider: 'openlibrary',
      externalItemId: 'OL123W',
      externalIds,
      watched: true,
      ownerShareCode: 'owner-code',
    });
    const tracker = buildApiItem({
      listType: 'tracking',
      contentType: 'book',
      externalProvider: 'openlibrary',
      externalItemId: '9780306406157',
      progressCurrent: 11,
      progressTotal: 99,
      watched: true,
      watchedAt: '2026-01-01',
    });
    const unfinished = { ...tracker, watched: false, watchedAt: null, hash: 'after-undo' };
    api.getMatchedItems
      .mockReturnValueOnce(of({ items: [tracker], page: { hasMore: false } }))
      .mockReturnValueOnce(of({ items: [tracker], page: { hasMore: false } }))
      .mockReturnValue(of({ items: [unfinished], page: { hasMore: false } }));
    fixture.componentRef.setInput('collectionItem', source);
    component.ngOnInit();
    await fixture.whenStable();

    await component['onMarkAsUnfinished']();

    expect(api.getMatchedItems).toHaveBeenCalledWith({
      identities: [{ source: 'openlibrary', id: 'OL123W' }, ...externalIds],
      limit: 1,
      filters: { listType: 'tracking', shared: 'mine' },
    });
    expect(api.deleteCompletedItemByExternalId).toHaveBeenCalledWith(
      'openlibrary',
      '9780306406157',
      tracker.hash,
      source
    );
    expect(collectionService.updateCollectionItem).toHaveBeenCalledWith(tracker, unfinished, undefined, 'tracking');
    expect(component.collectionItem()).toEqual({ ...source, watched: false });
    expect(component['trackingItem']()).toEqual(unfinished);
  });

  it.each([
    { contentType: 'movie', hasMore: true },
    { contentType: 'series', hasMore: false },
  ] as const)(
    'does not undo a conflicting shared match: $contentType, hasMore=$hasMore',
    async ({ contentType, hasMore }) => {
      fixture.componentRef.setInput('collectionItem', buildItem({ watched: true, ownerShareCode: 'owner-code' }));
      api.getMatchedItems.mockReturnValue(
        of({ items: [buildApiItem({ listType: 'tracking', contentType, watchedAt: '2026-01-01' })], page: { hasMore } })
      );
      await fixture.whenStable();

      await component['onMarkAsUnfinished']();

      expect(api.deleteCompletedItemByExternalId).not.toHaveBeenCalled();
      expect(component['finished']()).toBe(true);
      expect(toastState.state.message()).toBe('Toast.TrackingMatchError');
      expect(spinnerLoadingState.state.show()).toBe(false);
    }
  );

  it('keeps the movie and its completion when the server finds a conflict outside Tracking', async () => {
    const tracker = buildApiItem({ listType: 'tracking', externalItemId: 'tt1000011', watched: true });
    const source = buildItem({
      watched: true,
      ownerShareCode: 'owner-code',
      externalIds: [{ source: 'omdb', id: tracker.externalItemId }],
    });
    api.getMatchedItems.mockReturnValue(of({ items: [tracker], page: { hasMore: false } }));
    api.deleteCompletedItemByExternalId.mockReturnValue(throwError(() => ({ status: 409 })));
    fixture.componentRef.setInput('collectionItem', source);
    component.ngOnInit();
    await fixture.whenStable();

    await component['onMarkAsUnfinished']();

    expect(api.deleteCompletedItemByExternalId).toHaveBeenCalledWith(
      'omdb',
      tracker.externalItemId,
      tracker.hash,
      source
    );
    expect(collectionService.deleteCollectionItem).not.toHaveBeenCalled();
    expect(collectionService.updateCollectionItem).not.toHaveBeenCalled();
    expect(component['finished']()).toBe(true);
    expect(toastState.state.message()).toBe('Toast.TrackingMatchError');
    expect(spinnerLoadingState.state.show()).toBe(false);
  });

  it('does not use a new match as the baseline while the initial tracker read is pending', async () => {
    const tracker = buildApiItem({ listType: 'tracking', watched: true });
    fixture.componentRef.setInput('collectionItem', buildItem({ watched: true }));
    api.getMatchedItems
      .mockReturnValueOnce(new Subject<CollectionItemsPageModel>())
      .mockReturnValueOnce(of({ items: [tracker], page: { hasMore: false } }));
    component.ngOnInit();
    await component['onMarkAsUnfinished']();
    expect(api.deleteCompletedItemByExternalId).not.toHaveBeenCalled();
    expect(component['finished']()).toBe(true);
  });

  it('refuses to clear a replacement tracker even if it is still completed', async () => {
    const tracker = buildApiItem({ listType: 'tracking', watched: true });
    fixture.componentRef.setInput('collectionItem', buildItem({ watched: true }));
    api.getMatchedItems
      .mockReturnValueOnce(of({ items: [tracker], page: { hasMore: false } }))
      .mockReturnValueOnce(of({ items: [{ ...tracker, hash: 'replacement' }], page: { hasMore: false } }));
    component.ngOnInit();
    await component['onMarkAsUnfinished']();
    expect(api.deleteCompletedItemByExternalId).not.toHaveBeenCalled();
    expect(component['finished']()).toBe(true);
    expect(toastState.state.message()).toBe('Toast.TrackingMatchError');
  });

  it('reports a failed tracking lookup without clearing completion', async () => {
    fixture.componentRef.setInput('collectionItem', buildItem({ watched: true }));
    api.getMatchedItems.mockReturnValue(throwError(() => new Error('offline')));
    await fixture.whenStable();

    await component['onMarkAsUnfinished']();

    expect(api.deleteCompletedItemByExternalId).not.toHaveBeenCalled();
    expect(toastState.state.message()).toBe('Toast.TrackingMatchError');
    expect(spinnerLoadingState.state.show()).toBe(false);
  });

  it('ignores a tracking match when the dialog closed before the lookup finished', async () => {
    fixture.componentRef.setInput('collectionItem', buildItem({ watched: true }));
    const tracker = buildApiItem({ listType: 'tracking', watched: true });
    api.getMatchedItems.mockReturnValue(of({ items: [tracker], page: { hasMore: false } }));
    await fixture.whenStable();

    const clearing = component['onMarkAsUnfinished']();
    fixture.destroy();
    await clearing;

    expect(api.deleteCompletedItemByExternalId).not.toHaveBeenCalled();
    expect(toastState.state.message()).toBe('');
  });

  it('marks album as unfinished by clearing completion on the tracking twin', async () => {
    const tracker = buildApiItem({
      listType: 'tracking',
      contentType: 'album',
      externalProvider: 'musicbrainz',
      externalItemId: 'f509c5ff-ad54-4dde-b61e-24f750965835',
      watched: true,
    });
    fixture.componentRef.setInput(
      'collectionItem',
      buildItem({
        listType: 'music',
        watched: true,
        tags: [],
        contentType: 'album',
        externalProvider: 'musicbrainz',
        externalItemId: 'f509c5ff-ad54-4dde-b61e-24f750965835',
        IMDbId: undefined,
      })
    );
    await fixture.whenStable();
    const unfinished = { ...tracker, watched: false, watchedAt: null, hash: 'album-after-undo' };
    api.getMatchedItems
      .mockReturnValueOnce(of({ items: [tracker], page: { hasMore: false } }))
      .mockReturnValueOnce(of({ items: [tracker], page: { hasMore: false } }))
      .mockReturnValue(of({ items: [unfinished], page: { hasMore: false } }));
    component.ngOnInit();

    await component['onMarkAsUnfinished']();

    expect(api.deleteCompletedItemByExternalId).toHaveBeenCalledWith(
      'musicbrainz',
      'f509c5ff-ad54-4dde-b61e-24f750965835',
      tracker.hash,
      expect.objectContaining({ listType: 'music' })
    );
    expect(collectionService.deleteCollectionItem).not.toHaveBeenCalled();
    expect(collectionService.updateCollectionItem).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ listType: 'tracking', externalItemId: 'f509c5ff-ad54-4dde-b61e-24f750965835' }),
      unfinished,
      undefined,
      'tracking'
    );
    expect(collectionService.updateCollectionItem).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ listType: 'music' }),
      expect.objectContaining({ listType: 'music', watched: false }),
      undefined,
      'music'
    );
  });

  it.each([true, false])('sets favorite to %s using saved metadata, not form values', async (favorite) => {
    const item = buildItem({
      favorite: !favorite,
      genre: ['Drama, Film', 'Életrajz'],
      tags: ['#movie night', '#screen,blue'],
    });
    fixture.componentRef.setInput('collectionItem', item);
    component.ngOnInit();
    component['form'].title().value.set('Unsaved title');

    if (favorite) await component['onMarkAsFavorite']();
    else await component['onRemoveFavorite']();

    expect(api.updateByExternalId.mock.calls[0][2]).toMatchObject({
      favorite,
      title: item.title,
      genre: item.genre,
      tags: item.tags,
    });
  });

  it('marks item as favorite and saves', async () => {
    confirm.open.mockReturnValue(of(true));

    await component['onMarkAsFavorite']();

    expect(confirm.open).not.toHaveBeenCalled();
    expect(api.updateByExternalId).toHaveBeenCalledWith(
      'omdb',
      'tt1234567',
      expect.objectContaining({ favorite: true, tags: ['#action'] }),
      'testhash',
      undefined
    );
    expect(toastState.state.message()).toBe('Toast.FavoriteAdded');
  });

  it('does not re-save when already favorite', async () => {
    fixture.componentRef.setInput('collectionItem', buildItem({ tags: [MOVIE_TAG, FAVORITE_TAG] }));
    fixture.detectChanges();
    component.ngOnInit();
    confirm.open.mockReturnValue(of(true));

    await component['onMarkAsFavorite']();

    expect(confirm.open).not.toHaveBeenCalled();
    expect(api.updateByExternalId).not.toHaveBeenCalled();
  });

  it('keeps favorite state unchanged and clears loading when saving fails', async () => {
    api.updateByExternalId.mockReturnValue(throwError(() => new Error('Update failed')));
    await expect(component['onMarkAsFavorite']()).rejects.toThrow('Update failed');
    expect(component.collectionItem().favorite).toBe(false);
    expect(spinnerLoadingState.state.show()).toBe(false);
    expect(collectionService.updateCollectionItem).not.toHaveBeenCalled();
  });

  it('does not mark wishlist items as favorite', async () => {
    fixture.componentRef.setInput('collectionItem', buildItem({ listType: 'wishlist', tags: [MOVIE_TAG] }));
    fixture.detectChanges();
    component.ngOnInit();
    confirm.open.mockReturnValue(of(true));

    await component['onMarkAsFavorite']();

    expect(confirm.open).not.toHaveBeenCalled();
    expect(api.updateByExternalId).not.toHaveBeenCalled();
  });

  it('removes favorite and saves', async () => {
    fixture.componentRef.setInput('collectionItem', buildItem({ tags: [MOVIE_TAG, FAVORITE_TAG, '#action'] }));
    fixture.detectChanges();
    component.ngOnInit();
    confirm.open.mockReturnValue(of(true));

    await component['onRemoveFavorite']();

    expect(confirm.open).not.toHaveBeenCalled();
    expect(api.updateByExternalId).toHaveBeenCalledWith(
      'omdb',
      'tt1234567',
      expect.objectContaining({ favorite: false, tags: [MOVIE_TAG, FAVORITE_TAG, '#action'] }),
      'testhash',
      undefined
    );
    expect(toastState.state.message()).toBe('Toast.FavoriteRemoved');
  });

  it('updates year to interval when valid', () => {
    component['form'].year().value.set('2026-2028');
    expect(component['form'].year().value()).toBe('2026-2028');
  });

  it('updates year to null when empty', () => {
    component['form'].year().value.set(null);
    expect(component['form'].year().value()).toBeNull();
  });

  it('sets posterImageFailed on image error', () => {
    expect(component['posterImageFailed']()).toBe(false);
    component['onPosterImageError']();
    expect(component['posterImageFailed']()).toBe(true);
  });

  it('uses translated poster alt text', () => {
    expect(component['translations'].altPoster()).toBe('Alt.Poster');
    expect(translate.translate).toHaveBeenCalledWith('Alt.Poster', { title: 'Test Movie' });
  });

  it('computes proxy image urls', () => {
    const apiState = TestBed.inject(apiStateToken);
    apiState.setState('apiUrl', 'http://localhost:3000');
    fixture.detectChanges();

    expect(component['imageUrl']()).toContain('/images/proxy?url=');
    expect(component['draftImageUrl']()).toContain('/images/proxy?url=');
  });

  it('computes trailer, imdb, and web search urls', () => {
    expect(component['trailerUrl']()).toContain('youtube.com');
    expect(component['imdbUrl']()).toBe('https://www.imdb.com/title/tt1234567/');
    expect(component['webSearchUrl']()).toContain('duckduckgo.com');
  });

  it('loads tracking state for library series on init', () => {
    const externalIds = [{ source: 'imdb' as const, id: 'tt1234567' }];
    fixture.componentRef.setInput('collectionItem', buildItem({ tags: [SERIES_TAG], externalIds }));
    fixture.detectChanges();
    component.ngOnInit();

    expect(api.getMatchedItems).toHaveBeenLastCalledWith({
      identities: [{ source: 'omdb', id: 'tt1234567' }, ...externalIds],
      limit: 1,
      filters: { listType: 'tracking', shared: 'mine' },
    });
  });

  it.each([
    ['up-next', 'movie'],
    ['up-next', 'series'],
    ['library', 'movie'],
    ['library', 'series'],
  ] as const)('loads the viewer’s tracker for a %s %s on init', (listType, contentType) => {
    const tracker = buildApiItem({ listType: 'tracking', contentType });
    api.getMatchedItems.mockReturnValue(of({ items: [tracker], page: { hasMore: false } }));
    fixture.componentRef.setInput('collectionItem', buildItem({ listType, contentType }));

    component.ngOnInit();

    expect(api.getMatchedItems).toHaveBeenLastCalledWith({
      identities: [{ source: 'omdb', id: 'tt1234567' }],
      limit: 1,
      filters: { listType: 'tracking', shared: 'mine' },
    });
    expect(component['inTracking']()).toBe(true);
    expect(component['trackingItem']()).toEqual(tracker);
  });

  it('keeps a pending tracker lookup across a favorite change for the same series', async () => {
    const matches = new Subject<CollectionItemsPageModel>();
    const series = buildApiItem({ contentType: 'series' });
    const tracker = buildApiItem({ contentType: 'series', listType: 'tracking' });
    fixture.componentRef.setInput('collectionItem', series);
    api.getMatchedItems.mockReturnValueOnce(matches);
    api.updateByExternalId.mockReturnValueOnce(of({ item: { ...series, favorite: true } }));
    component.ngOnInit();

    await component['onMarkAsFavorite']();
    matches.next({ items: [tracker], page: { hasMore: false, nextCursor: null, limit: 1 } });
    matches.complete();

    expect(component['favorite']()).toBe(true);
    expect(component['trackingItem']()).toEqual(tracker);
  });

  it('does not overwrite a new tracker with the pending initial lookup', async () => {
    const matches = new Subject<CollectionItemsPageModel>();
    api.getMatchedItems.mockReturnValueOnce(matches);
    fixture.componentRef.setInput('collectionItem', buildItem({ contentType: 'series' }));
    component.ngOnInit();

    await component['onCopyToTracking']();
    matches.next({ items: [], page: { hasMore: false, nextCursor: null, limit: 1 } });
    matches.complete();

    expect(component['inTracking']()).toBe(true);
    expect(component['trackingItem']()?.hash).toBe('newhash');
  });

  it.each(['same', 'only-last', 'different', 'revised', 'more'])(
    'checks every batch for a unique tracker: %s',
    (match) => {
      const tracker = buildApiItem({ listType: 'tracking' });
      const externalIds = Array.from({ length: 6000 }, (_, index) => ({
        source: 'omdb' as const,
        id: `alias-${index}`,
      }));
      const last = { ...tracker };
      if (match === 'different') last.externalItemId = 'other';
      if (match === 'revised') last.hash = 'changed';
      api.getMatchedItems
        .mockClear()
        .mockReturnValueOnce(of({ items: match === 'only-last' ? [] : [tracker], page: { hasMore: false } }))
        .mockReturnValueOnce(of({ items: [last], page: { hasMore: match === 'more' } }));
      fixture.componentRef.setInput('collectionItem', buildItem({ externalIds }));
      component.ngOnInit();
      expect(api.getMatchedItems.mock.calls.map(([request]) => request.identities.length)).toEqual([6000, 1]);
      expect(api.getMatchedItems.mock.calls[1][0].identities).toEqual([externalIds.at(-1)]);
      expect(component['trackingItem']()).toEqual(match === 'same' || match === 'only-last' ? tracker : undefined);
    }
  );

  it('fits long UTF-8 identities into the proxy body limit without dropping aliases', () => {
    const externalIds = Array.from({ length: 1500 }, (_, index) => ({
      source: 'omdb' as const,
      id: `${'語'.repeat(500)}${index}`,
    }));
    api.getMatchedItems.mockClear();
    fixture.componentRef.setInput('collectionItem', buildItem({ externalIds }));
    component.ngOnInit();
    const requests = api.getMatchedItems.mock.calls.map(([request]) => request);
    for (const request of requests)
      expect(new TextEncoder().encode(JSON.stringify(request)).length).toBeLessThanOrEqual(1024 * 1024);
    expect(requests.flatMap((request) => request.identities)).toEqual([
      { source: 'omdb', id: 'tt1234567' },
      ...externalIds,
    ]);
  });

  it('does not present an ambiguous tracker as a removable match', () => {
    const tracker = buildApiItem({ listType: 'tracking', contentType: 'series' });
    api.getMatchedItems.mockReturnValue(of({ items: [tracker], page: { hasMore: true } }));
    fixture.componentRef.setInput('collectionItem', buildItem({ contentType: 'series' }));
    component.ngOnInit();

    expect(component['inTracking']()).toBe(false);
  });

  it('reports an initial tracking lookup failure without enabling removal', () => {
    api.getMatchedItems.mockReturnValue(throwError(() => new Error('offline')));
    component.ngOnInit();

    expect(component['inTracking']()).toBe(false);
    expect(toastState.state.message()).toBe('Toast.TrackingMatchError');
  });

  it('computes inTracking false when API says tracking does not exist', () => {
    fixture.componentRef.setInput('collectionItem', buildItem({ tags: [SERIES_TAG] }));
    fixture.detectChanges();
    component.ngOnInit();

    expect(component['inTracking']()).toBe(false);
  });

  it.each([true, false])('uses actual tracker completion for the Up Next Finish action: %s', (watched) => {
    const tracker = buildApiItem({ listType: 'tracking', watched });
    api.getMatchedItems.mockReturnValue(of({ items: [tracker], page: { hasMore: false } }));
    fixture.componentRef.setInput('collectionItem', buildItem({ listType: 'up-next', tags: [MOVIE_TAG] }));
    component.ngOnInit();

    expect(component['inFinished']()).toBe(watched);
    expect(component['inTracking']()).toBe(true);
  });

  it('removes from tracking after confirmation', async () => {
    const spinnerSetState = vi.spyOn(spinnerLoadingState, 'setState');
    const tracker = buildApiItem({ listType: 'tracking', contentType: 'series', hash: 'tracker-hash' });
    api.getMatchedItems.mockReturnValue(of({ items: [tracker], page: { hasMore: false } }));
    fixture.componentRef.setInput('collectionItem', buildItem({ tags: [SERIES_TAG] }));
    fixture.detectChanges();
    component.ngOnInit();
    confirm.open.mockReturnValue(of(true));

    await component['onRemoveFromTracking']();

    expect(confirm.open).toHaveBeenCalledWith('Confirm.Delete', {
      destructive: true,
      confirmationText: 'Test Movie',
      actionLabel: 'DeleteFromTracking',
    });
    expect(api.deleteByExternalId).toHaveBeenCalledWith(
      'omdb',
      'tt1234567',
      'tracker-hash',
      undefined,
      'tracking',
      component.collectionItem()
    );
    expect(collectionService.deleteCollectionItem).toHaveBeenCalledWith(
      expect.objectContaining({ externalProvider: 'omdb', externalItemId: 'tt1234567' }),
      undefined,
      'tracking'
    );
    expect(collectionService.triggerReload).toHaveBeenCalled();
    expect(spinnerSetState).toHaveBeenCalledWith('show', true);
    expect(spinnerSetState).toHaveBeenCalledWith('show', false);
    expect(toastState.state.message()).toBe('Toast.DeleteItem');
    expect(component['inTracking']()).toBe(false);
    expect(component['trackingItem']()).toBeUndefined();
  });

  it('keeps the tracker when the source becomes ambiguous during confirmation', async () => {
    const tracker = buildApiItem({ listType: 'tracking', contentType: 'series' });
    const source = buildItem({ contentType: 'series', ownerShareCode: 'owner-code' });
    api.getMatchedItems.mockReturnValue(of({ items: [tracker], page: { hasMore: false } }));
    fixture.componentRef.setInput('collectionItem', source);
    component.ngOnInit();
    const confirmation = new Subject<boolean>();
    confirm.open.mockReturnValue(confirmation);
    await component['onRemoveFromTracking']();
    api.deleteByExternalId.mockReturnValue(throwError(() => ({ status: 409 })));
    confirmation.next(true);
    expect(api.deleteByExternalId).toHaveBeenCalledWith(
      'omdb',
      tracker.externalItemId,
      tracker.hash,
      undefined,
      'tracking',
      source
    );
    expect(collectionService.deleteCollectionItem).not.toHaveBeenCalled();
    expect(component['inTracking']()).toBe(true);
    expect(toastState.state.message()).toBe('Toast.TrackingMatchError');
    expect(spinnerLoadingState.state.show()).toBe(false);
  });

  it('does not remove from tracking when confirmation is declined', async () => {
    const tracker = buildApiItem({ listType: 'tracking', contentType: 'series', hash: 'tracker-hash' });
    api.getMatchedItems.mockReturnValue(of({ items: [tracker], page: { hasMore: false } }));
    fixture.componentRef.setInput('collectionItem', buildItem({ tags: [SERIES_TAG] }));
    fixture.detectChanges();
    component.ngOnInit();
    confirm.open.mockReturnValue(of(false));

    await component['onRemoveFromTracking']();

    expect(confirm.open).toHaveBeenCalledOnce();
    expect(api.deleteByExternalId).not.toHaveBeenCalled();
    expect(collectionService.deleteCollectionItem).not.toHaveBeenCalled();
    expect(toastState.state.message()).toBe('');
  });

  it('never offers to delete a tracked movie from an owned series with the same ID', async () => {
    const movie = buildApiItem({ listType: 'tracking', contentType: 'movie' });
    api.getMatchedItems.mockReturnValue(of({ items: [movie], page: { hasMore: false } }));
    fixture.componentRef.setInput('collectionItem', buildItem({ contentType: 'series' }));
    component.ngOnInit();
    confirm.open.mockReturnValue(of(true));

    await component['onRemoveFromTracking']();

    expect(component['inTracking']()).toBe(false);
    expect(confirm.open).not.toHaveBeenCalled();
    expect(api.deleteByExternalId).not.toHaveBeenCalled();
  });

  it.each([{ hash: 'edited' }, { externalItemId: 'other-edition' }])(
    'does not confirm deletion after the tracker changes: %j',
    async (change) => {
      const tracker = buildApiItem({ listType: 'tracking', contentType: 'series' });
      api.getMatchedItems
        .mockReturnValueOnce(of({ items: [tracker], page: { hasMore: false } }))
        .mockReturnValueOnce(of({ items: [{ ...tracker, ...change }], page: { hasMore: false } }));
      fixture.componentRef.setInput('collectionItem', buildItem({ contentType: 'series' }));
      component.ngOnInit();
      expect(component['inTracking']()).toBe(true);

      await component['onRemoveFromTracking']();

      expect(confirm.open).not.toHaveBeenCalled();
      expect(api.deleteByExternalId).not.toHaveBeenCalled();
      expect(toastState.state.message()).toBe('Toast.TrackingMatchError');
    }
  );

  it('confirms and removes the viewer’s aliased tracker, not the shared source', async () => {
    const tracker = buildApiItem({
      listType: 'tracking',
      contentType: 'book',
      title: 'My edition',
      externalProvider: 'openlibrary',
      externalItemId: '9780306406157',
      watched: true,
    });
    fixture.componentRef.setInput(
      'collectionItem',
      buildItem({
        listType: 'books',
        contentType: 'book',
        externalProvider: 'openlibrary',
        externalItemId: 'OL123W',
        watched: true,
        ownerShareCode: 'owner-code',
        externalIds: [{ source: 'isbn', id: tracker.externalItemId }],
      })
    );
    api.getMatchedItems.mockReturnValue(of({ items: [tracker], page: { hasMore: false } }));
    component.ngOnInit();
    confirm.open.mockReturnValue(of(true));
    await fixture.whenStable();

    await component['onRemoveFromTracking']();

    expect(confirm.open).toHaveBeenCalledWith(
      'Confirm.Delete',
      expect.objectContaining({ confirmationText: tracker.title })
    );
    expect(api.deleteByExternalId).toHaveBeenCalledWith(
      'openlibrary',
      tracker.externalItemId,
      tracker.hash,
      undefined,
      'tracking',
      expect.objectContaining({
        externalProvider: 'openlibrary',
        externalItemId: 'OL123W',
        ownerShareCode: 'owner-code',
      })
    );
    expect(collectionService.deleteCollectionItem).toHaveBeenCalledWith(tracker, undefined, 'tracking');
    expect(component['finished']()).toBe(false);
    expect(component['inTracking']()).toBe(false);
  });

  it('opens the watching item dialog from a library series already in watching', async () => {
    const watchingItem = buildApiItem({ listType: 'tracking', tags: [SERIES_TAG], hash: 'watching-hash' });
    api.getMatchedItems.mockReturnValue(
      of({ items: [watchingItem], page: { limit: 1, hasMore: false, nextCursor: null } })
    );
    fixture.componentRef.setInput('collectionItem', buildItem({ tags: [SERIES_TAG] }));
    fixture.detectChanges();
    component.ngOnInit();

    await component['onOpenInTracking']();

    expect(api.getMatchedItems).toHaveBeenCalledWith({
      identities: [{ source: 'omdb', id: 'tt1234567' }],
      limit: 1,
      filters: { listType: 'tracking', shared: 'mine' },
    });
    expect(portal.closeAll).toHaveBeenCalled();
    expect(portal.open).not.toHaveBeenCalled();
    expect(router.navigate).toHaveBeenCalledWith(['/collection', 'tracking'], {
      queryParams: { item: 'omdb:tt1234567', itemOwner: 'own-code' },
    });
  });

  it('clears the item query param when the dialog closes', () => {
    component['onDialogClosed']();

    expect(router.navigate).toHaveBeenCalledWith([], {
      queryParams: { item: null, itemOwner: null },
      queryParamsHandling: 'merge',
      replaceUrl: true,
    });
  });

  it('validates user rating precision and range', () => {
    component['form'].userRate().value.set(8.5);
    expect(component['formErrors'].userRate.userRate()).toBe(false);
    expect(component['formErrors'].userRate.min()).toBe(false);
    expect(component['formErrors'].userRate.max()).toBe(false);

    component['form'].userRate().value.set(8.55);
    expect(component['formErrors'].userRate.userRate()).toBe(true);

    component['form'].userRate().value.set(-0.1);
    expect(component['formErrors'].userRate.min()).toBe(true);

    component['form'].userRate().value.set(10.1);
    expect(component['formErrors'].userRate.max()).toBe(true);
  });

  it('uses share code as library name when owner username is unavailable', () => {
    sharesState.setState('incoming', [
      {
        ownerUserShareCode: 'owner-code',
        ownerDisplayName: null,
        ownerAvatarRevision: null,
        ownerUsername: null,
        grants: [],
      },
    ]);
    fixture.componentRef.setInput('collectionItem', buildItem({ ownerShareCode: 'owner-code' }));
    fixture.detectChanges();

    expect(component['library']()).toBe('owner-code');
  });

  it.each([
    [null, null, 'Fallback.NotAvailable'],
    [25, 100, '25 / 100'],
    [25, null, '25'],
    [null, 100, '100'],
  ] as const)('formats book progress %s of %s', (progressCurrent, progressTotal, expected) => {
    fixture.componentRef.setInput(
      'collectionItem',
      buildItem({
        listType: 'tracking',
        contentType: 'book',
        externalProvider: 'openlibrary',
        externalItemId: '9780306406157',
        IMDbId: undefined,
        progressCurrent,
        progressTotal,
      })
    );
    fixture.detectChanges();

    expect(component['progressText']()).toBe(expected);
  });

  it('shows progress fields for tracking albums', () => {
    fixture.componentRef.setInput(
      'collectionItem',
      buildItem({
        listType: 'tracking',
        contentType: 'album',
        externalProvider: 'musicbrainz',
        externalItemId: 'f509c5ff-ad54-4dde-b61e-24f750965835',
        IMDbId: undefined,
        progressCurrent: 4,
        progressTotal: 10,
      })
    );
    fixture.detectChanges();

    expect(component['showProgress']()).toBe(true);
    expect(component['progressText']()).toBe('4 / 10');
    expect(component['translations'].pagesRead()).toBe('TracksPlayed');
    expect(component['translations'].totalPages()).toBe('TotalTracks');
    expect(component['translations'].readingProgress()).toBe('ListeningProgress');
  });

  it('falls back to Open Library item ID when ISBN identity is unavailable', () => {
    fixture.componentRef.setInput(
      'collectionItem',
      buildItem({
        listType: 'books',
        contentType: 'book',
        externalProvider: 'openlibrary',
        externalItemId: '9780306406157',
        externalIds: [],
      })
    );
    fixture.detectChanges();

    expect(component['isbn']()).toBe('9780306406157');
  });

  it('omits IMDb link when item has no IMDb ID', () => {
    fixture.componentRef.setInput('collectionItem', buildItem({ IMDbId: undefined }));
    fixture.detectChanges();

    expect(component['imdbUrl']()).toBe('');
  });

  it('deletes tracking items with tracking list context', () => {
    confirm.open.mockReturnValue(of(true));
    fixture.componentRef.setInput('collectionItem', buildItem({ listType: 'tracking', tags: [SERIES_TAG] }));
    fixture.detectChanges();

    component['onDelete']();

    expect(api.deleteByExternalId).toHaveBeenCalledWith('omdb', 'tt1234567', 'testhash', undefined, 'tracking');
    expect(collectionService.deleteCollectionItem).toHaveBeenCalledWith(
      expect.objectContaining({ listType: 'tracking' }),
      undefined,
      'tracking'
    );
  });

  it('leaves draft unchanged when read-only mode has no saved item', () => {
    component['onEdit']();
    component['form'].title().value.set('Draft');
    component['lastSavedItem'].set(null);

    component['onReadOnly']();

    expect(component['form'].title().value()).toBe('Draft');
    expect(component['editMode']()).toBe(false);
  });

  it('marks books completed with books source context', async () => {
    fixture.componentRef.setInput(
      'collectionItem',
      buildItem({
        listType: 'books',
        contentType: 'book',
        externalProvider: 'openlibrary',
        externalItemId: '9780306406157',
      })
    );
    fixture.detectChanges();

    await component['onMarkAsFinished']();

    expect(api.addCompletedItemByExternalId).toHaveBeenCalledWith('openlibrary', '9780306406157', undefined, 'books');
  });

  it('uses existing identities and keeps dialog closed when tracking match is absent', async () => {
    const externalIds = [{ source: 'imdb' as const, id: 'tt1234567' }];
    fixture.componentRef.setInput('collectionItem', buildItem({ tags: [SERIES_TAG], externalIds }));
    fixture.detectChanges();
    component['trackingItem'].set(buildApiItem({ listType: 'tracking', contentType: 'series' }));

    await component['onOpenInTracking']();

    expect(api.getMatchedItems).toHaveBeenCalledWith({
      identities: [{ source: 'omdb', id: 'tt1234567' }, ...externalIds],
      limit: 1,
      filters: { listType: 'tracking', shared: 'mine' },
    });
    expect(portal.open).not.toHaveBeenCalled();
  });

  it('does not remove tracking twin without its hash', async () => {
    fixture.componentRef.setInput('collectionItem', buildItem({ tags: [SERIES_TAG] }));
    fixture.detectChanges();
    component['trackingItem'].set(buildApiItem({ listType: 'tracking', contentType: 'series', hash: '' }));

    await component['onRemoveFromTracking']();

    expect(confirm.open).not.toHaveBeenCalled();
    expect(api.deleteByExternalId).not.toHaveBeenCalled();
  });

  it('passes non-OMDb identity and applies saved metadata item updates', () => {
    const trackingItem = buildItem({
      listType: 'tracking',
      tags: [SERIES_TAG],
      externalProvider: 'openlibrary',
      externalItemId: '9780306406157',
    });
    fixture.componentRef.setInput('collectionItem', trackingItem);
    fixture.detectChanges();

    component['onManageSeriesMetadata']();
    const metadataInputs = portal.openStacked.mock.calls[0][1] as {
      externalProvider: string;
      externalItemId: string;
      saved: (seasons: Array<{ season: number; episodes: number }>, item?: CollectionItemModel) => void;
    };
    const updatedItem = buildItem({ ...trackingItem, title: 'Updated Series' });
    metadataInputs.saved([{ season: 1, episodes: 2 }], updatedItem);

    expect(metadataInputs).toEqual(
      expect.objectContaining({ externalProvider: 'openlibrary', externalItemId: '9780306406157' })
    );
    expect(component.collectionItem().title).toBe('Updated Series');
    expect(collectionService.updateCollectionItem).toHaveBeenCalled();
  });

  it('uses the committed episode revision and its seasons for the next metadata edit', () => {
    fixture.componentRef.setInput(
      'collectionItem',
      buildItem({
        listType: 'tracking',
        tags: [SERIES_TAG],
        externalProvider: 'openlibrary',
        externalItemId: '9780306406157',
      })
    );
    fixture.detectChanges();

    component['onManageCompletedEpisodes']();
    const completedInputs = portal.openStacked.mock.calls[0][1] as {
      externalProvider: string;
      externalItemId: string;
      saved: (
        episodes: Array<{ season: number; episode: number }>,
        item: CollectionItemModel,
        seasons: Array<{ season: number; episodes: number }>
      ) => void;
    };
    const saved = { ...component.collectionItem(), hash: 'committed' };
    const seasons = [{ season: 1, episodes: 3 }];
    completedInputs.saved([{ season: 1, episode: 1 }], saved, seasons);

    expect(completedInputs).toEqual(
      expect.objectContaining({ externalProvider: 'openlibrary', externalItemId: '9780306406157' })
    );
    expect(component['completedEpisodes']()).toEqual([{ season: 1, episode: 1 }]);
    expect(component.collectionItem()).toEqual(saved);
    component['onManageSeriesMetadata']();
    expect(portal.openStacked.mock.calls[1][1]).toMatchObject({ initialHash: 'committed', initialSeasons: seasons });
  });
});
