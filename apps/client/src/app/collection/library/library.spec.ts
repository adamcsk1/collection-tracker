import { signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, Router } from '@angular/router';
import { AutocompleteService } from '@components/autocomplete/autocomplete';
import { ApiService } from '@services/api/api-service';
import { PortalService } from '@services/portal-service';
import { NgxSimpleSignalStoreService, provideStore } from 'ngx-simple-signal-store';
import { BehaviorSubject, of } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FloatActionsService } from '../../main/float-actions/float-actions-service';
import {
  initialMainCollectionState,
  mainCollectionStateToken,
  type MainCollectionState,
} from '../../main/main-collection-store';
import { initialMainState, mainStateToken } from '../../main/main-store';
import { collectionStateToken, initialCollectionState, type CollectionState } from '../collection-store';
import { AiSearchService } from '../search/ai-search-service';
import { CollectionLibrary } from './library';

vi.mock('marked', () => ({ marked: vi.fn(() => '') }));

describe('Collection library component', () => {
  let fixture: ComponentFixture<CollectionLibrary>;
  let collectionState: NgxSimpleSignalStoreService<CollectionState>;
  let mainCollectionState: NgxSimpleSignalStoreService<MainCollectionState>;
  let floatActions: FloatActionsService;
  let queryParamMap: BehaviorSubject<ReturnType<typeof convertToParamMap>>;

  const api = {
    searchItems: vi.fn(() => of({ items: [], page: { limit: 50, hasMore: false, nextCursor: null } })),
    getMatchedItems: vi.fn(() => of({ items: [], page: { limit: 50, hasMore: false, nextCursor: null } })),
    getRandomItem: vi.fn(),
  };

  const createFixture = (queryParams: Record<string, unknown> = {}) => {
    queryParamMap = new BehaviorSubject(convertToParamMap(queryParams));
    TestBed.configureTestingModule({
      imports: [CollectionLibrary],
      providers: [
        provideStore(initialMainCollectionState, mainCollectionStateToken),
        provideStore(initialCollectionState, collectionStateToken),
        provideStore(initialMainState, mainStateToken),
        { provide: ApiService, useValue: api },
        { provide: PortalService, useValue: { open: vi.fn() } },
        { provide: AutocompleteService, useValue: { search: vi.fn() } },
        {
          provide: AiSearchService,
          useFactory: () => ({
            getMatchedIds: () => of({ status: 'idle' }),
            searchInProgress: signal(false),
            checkAiAvailable: vi.fn(() => of(true)),
          }),
        },
        {
          provide: ActivatedRoute,
          useValue: { snapshot: { queryParams }, queryParamMap },
        },
        { provide: Router, useValue: { navigate: vi.fn(() => Promise.resolve(true)) } },
      ],
    });

    TestBed.overrideComponent(CollectionLibrary, {
      set: {
        template: '<ng-template #floatSearch></ng-template>',
      },
    });

    fixture = TestBed.createComponent(CollectionLibrary);
    collectionState = fixture.debugElement.injector.get(collectionStateToken);
    mainCollectionState = fixture.debugElement.injector.get(mainCollectionStateToken);
    floatActions = TestBed.inject(FloatActionsService);
    fixture.detectChanges();
  };

  beforeEach(() => {
    createFixture();
  });

  it('syncs search text from store to the control', async () => {
    collectionState.setState('searchText', 'neo');
    fixture.detectChanges();

    expect(fixture.componentInstance['searchTextModel']()).toBe('neo');
  });

  it('persists search text changes back to the store', async () => {
    fixture.componentInstance['searchTextModel'].set('trinity');
    fixture.detectChanges();

    expect(collectionState.state.searchText()).toBe('trinity');
  });

  it('derives media state from route filters', () => {
    expect(fixture.componentInstance['activeMediaChip']()).toBe('all');
    expect(fixture.componentInstance['emptyIcon']()).toBe('local_library');
    expect(fixture.componentInstance['translations'].placeholderReply()).toBe('Placeholder.Reply');
    expect(fixture.componentInstance['translations'].placeholderSearchInCollection()).toBe(
      'Placeholder.SearchInCollection'
    );

    queryParamMap.next(convertToParamMap({ type: 'book' }));
    fixture.detectChanges();

    expect(fixture.componentInstance['activeMediaChip']()).toBe('book');
    expect(fixture.componentInstance['emptyIcon']()).toBe('menu_book');
    expect(fixture.componentInstance['forceStandardSearch']()).toBe(true);
  });

  it('initializes search text from query params and keeps the URL filter', () => {
    const routerNavigate = vi.fn(() => Promise.resolve(true));
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      imports: [CollectionLibrary],
      providers: [
        provideStore(initialMainCollectionState, mainCollectionStateToken),
        provideStore(initialCollectionState, collectionStateToken),
        provideStore(initialMainState, mainStateToken),
        { provide: ApiService, useValue: api },
        { provide: PortalService, useValue: { open: vi.fn() } },
        { provide: AutocompleteService, useValue: { search: vi.fn() } },
        {
          provide: AiSearchService,
          useFactory: () => ({
            getMatchedIds: () => of({ status: 'idle' }),
            searchInProgress: signal(false),
            checkAiAvailable: vi.fn(() => of(true)),
          }),
        },
        {
          provide: ActivatedRoute,
          useValue: {
            snapshot: { queryParams: { search: '#action' } },
            queryParamMap: of(convertToParamMap({ search: '#action' })),
          },
        },
        { provide: Router, useValue: { navigate: routerNavigate } },
      ],
    });

    TestBed.overrideComponent(CollectionLibrary, {
      set: {
        template: '<ng-template #floatSearch></ng-template>',
      },
    });

    const freshFixture = TestBed.createComponent(CollectionLibrary);
    const freshState = freshFixture.debugElement.injector.get(collectionStateToken);
    freshFixture.detectChanges();

    expect(freshState.state.searchText()).toBe('#action');
    expect(freshState.state.forceStandardSearch()).toBe(true);
    expect(routerNavigate).not.toHaveBeenCalled();
  });

  it('clears search text when query params no longer contain a search filter', () => {
    queryParamMap.next(convertToParamMap({ search: '#action' }));
    fixture.detectChanges();
    expect(collectionState.state.searchText()).toBe('#action');
    expect(collectionState.state.forceStandardSearch()).toBe(true);

    queryParamMap.next(convertToParamMap({}));
    fixture.detectChanges();

    expect(collectionState.state.searchText()).toBe('');
  });

  it('forces standard search when query params contain structured filters', () => {
    queryParamMap.next(convertToParamMap({ type: 'movie' }));
    fixture.detectChanges();

    expect(collectionState.state.searchText()).toBe('');
    expect(collectionState.state.forceStandardSearch()).toBe(true);
  });

  it('clears AI filter when standard search is used', () => {
    collectionState.setState('aiSearchPromptText', 'sci-fi');
    collectionState.setState('forceStandardSearch', false);

    fixture.componentInstance['onSearchFromUser']();

    expect(collectionState.state.aiSearchPromptText()).toBe('');
    expect(collectionState.state.forceStandardSearch()).toBe(true);
  });

  it('clears AI filter when a suggestion is accepted', () => {
    collectionState.setState('aiSearchPromptText', 'sci-fi');
    collectionState.setState('forceStandardSearch', false);

    fixture.componentInstance['onSearchAccepted']();

    expect(collectionState.state.aiSearchPromptText()).toBe('');
    expect(collectionState.state.forceStandardSearch()).toBe(true);
  });

  it('calls searchItems with library listType when AI filter is inactive', () => {
    collectionState.setState('aiSearchPromptText', '');
    collectionState.setState('forceStandardSearch', false);

    fixture.componentInstance['collectionDataSource']({
      reset: false,
      cursor: null,
      limit: 50,
      searchText: '',
      orderBy: 'createdAt',
      orderDirection: 'desc',
    });

    expect(api.searchItems).toHaveBeenCalledWith(
      { listType: 'library', orderBy: 'createdAt', orderDirection: 'desc' },
      null,
      50
    );
    expect(api.getMatchedItems).not.toHaveBeenCalled();
  });

  it('registers and clears the float search template', () => {
    expect(floatActions.searchTemplate()).toBeTruthy();

    fixture.destroy();

    expect(floatActions.searchTemplate()).toBeNull();
  });

  it('keeps main collection reload trigger available for AI results', () => {
    expect(mainCollectionState.state.reloadTrigger()).toBe(0);
  });

  it('writes a random library item to the query string', () => {
    const router = TestBed.inject(Router);
    api.getRandomItem.mockReturnValue(
      of({
        image: '',
        title: 'Random',
        titleLower: 'random',
        genre: [],
        IMDbId: 'tt-random',
        externalProvider: 'omdb',
        externalItemId: 'tt-random',
        tags: [],
        year: null,
        rate: '',
        rottenTomatoesRate: '',
        metacriticRate: '',
        userRate: null,
        hash: '',
        actors: '',
        plot: '',
        listType: 'library',
        contentType: 'movie',
        favorite: false,
        watchedAt: null,
        ownerShareCode: 'own-code',
      })
    );

    fixture.componentInstance['onRandomPick']();

    expect(router.navigate).toHaveBeenCalledWith([], {
      queryParams: { item: 'omdb:tt-random', itemOwner: 'own-code' },
      queryParamsHandling: 'merge',
    });
  });

  it('navigates to the random item list when it is not library', () => {
    const router = TestBed.inject(Router);
    api.getRandomItem.mockReturnValue(
      of({
        image: '',
        title: 'Random Tracking',
        titleLower: 'random tracking',
        genre: [],
        IMDbId: 'tt-track',
        externalProvider: 'omdb',
        externalItemId: 'tt-track',
        tags: [],
        year: null,
        rate: '',
        rottenTomatoesRate: '',
        metacriticRate: '',
        userRate: null,
        hash: '',
        actors: '',
        plot: '',
        listType: 'tracking',
        contentType: 'movie',
        favorite: false,
        watchedAt: null,
        ownerShareCode: 'own-code',
      })
    );

    fixture.componentInstance['onRandomPick']();

    expect(router.navigate).toHaveBeenCalledWith(['/collection', 'tracking'], {
      queryParams: { item: 'omdb:tt-track', itemOwner: 'own-code' },
    });
  });
});
