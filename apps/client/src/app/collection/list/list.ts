import { DOCUMENT } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  effect,
  ElementRef,
  inject,
  input,
  OnDestroy,
  output,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { ApiService } from '@services/api/api-service';
import { apiStateToken } from '@services/api/api-store';
import { PortalService } from '@services/portal-service';
import { WebstorageService } from '@services/webstorage/webstorage-service';
import { STORAGE_COLLECTION_LIST_ORDER_PREFERENCES } from '@shared/constants/storage-const';
import {
  CollectionItemOrderBy,
  CollectionItemOrderDirection,
  CollectionItemsPageModel,
  CollectionListTypeModel,
} from '@shared/models/api-model';
import { NgxSignalTranslateService } from 'ngx-signal-translate';
import { ActivatedRoute, convertToParamMap, Router } from '@angular/router';
import {
  asyncScheduler,
  catchError,
  debounceTime,
  EMPTY,
  expand,
  finalize,
  fromEvent,
  last,
  Observable,
  Subscription,
} from 'rxjs';
import { FloatActionsService } from '../../main/float-actions/float-actions-service';
import { mainCollectionStateToken } from '../../main/main-collection-store';
import { mainStateToken } from '../../main/main-store';
import { SharesLoaderService } from '../../shares/shares-loader-service';
import { sharesStateToken } from '../../shares/shares-store';
import { CollectionItemModel, CollectionListDataSource, CollectionListOrderPreference } from '../collection-model';
import { collectionStateToken } from '../collection-store';
import { FloatActionButtons } from '../float-action-buttons/float-action-buttons';
import { FloatActionFilter } from '../float-action-buttons/float-action-buttons-model';
import { FloatActionButtonsService } from '../float-action-buttons/float-action-buttons-service';
import { ItemDialog } from '../item/item-dialog/item-dialog';
import { NewItemDialog } from '../item/new-item-dialog/new-item-dialog';
import {
  clearCollectionItemQuery,
  COLLECTION_ITEM_OWNER_QUERY_PARAM,
  COLLECTION_ITEM_QUERY_PARAM,
  parseCollectionItemQueryValue,
} from '../utils/collection-item-route-util';
import { COLLECTION_LIST_PAGE_SIZE, COLLECTION_SEARCH_DEBOUNCE_MS, FLOAT_ACTION_SCROLLING_IDLE_MS } from './list-const';
import { getAllowedAddContentTypes } from './list-util';
import { ListItemSkeleton } from './list-item-skeleton/list-item-skeleton';
import { ListItem } from './list-item/list-item';

@Component({
  selector: 'ct-list',
  imports: [ListItem, ListItemSkeleton],
  templateUrl: './list.html',
  styleUrl: './list.css',
  providers: [SharesLoaderService],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class List implements OnDestroy {
  private readonly document = inject(DOCUMENT);
  private readonly ngxSignalTranslate = inject(NgxSignalTranslateService);
  private readonly mainCollectionState = inject(mainCollectionStateToken);
  private readonly collectionState = inject(collectionStateToken);
  private readonly apiState = inject(apiStateToken);
  private readonly portal = inject(PortalService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly sharesLoader = inject(SharesLoaderService);
  private readonly sharesState = inject(sharesStateToken);
  private readonly floatActions = inject(FloatActionsService);
  private readonly actionButtons = inject(FloatActionButtonsService);
  private readonly webstorage = inject(WebstorageService);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  private readonly api = inject(ApiService);
  private readonly mainState = inject(mainStateToken);
  private readonly queryParamMap = toSignal(this.route.queryParamMap, {
    initialValue: convertToParamMap(this.route.snapshot.queryParams ?? {}),
  });
  private openedItemKey: string | null = null;
  protected readonly debouncedSearchText = signal('');
  private readonly routeSearchVersion = signal(0);
  private lastRouteSearchText: string | null = null;
  protected readonly translations = {
    clearFilters: computed(() => this.ngxSignalTranslate.translate('ClearFilters')),
    activeFilters: computed(() => this.ngxSignalTranslate.translate('ActiveFilters')),
    listGuidance: computed(() => {
      switch (this.listType()) {
        case 'wishlist':
          return this.ngxSignalTranslate.translate('Message.ListGuidance.Wishlist');
        case 'up-next':
          return this.ngxSignalTranslate.translate('Message.ListGuidance.UpNext');
        case 'tracking':
          return this.ngxSignalTranslate.translate('Message.ListGuidance.Tracking');
        case 'books':
          return this.ngxSignalTranslate.translate('Message.ListGuidance.Books');
        case 'music':
          return this.ngxSignalTranslate.translate('Message.ListGuidance.Music');
        default:
          return this.ngxSignalTranslate.translate('Message.ListGuidance.Library');
      }
    }),
    collection: computed(() => this.ngxSignalTranslate.translate('Collection')),
    messageEmptyCollection: computed(() => this.ngxSignalTranslate.translate('Message.EmptyCollection')),
    messageAddFirstCollectionItem: computed(() => this.ngxSignalTranslate.translate('Message.AddFirstCollectionItem')),
    messageAiSearchError: computed(() => this.ngxSignalTranslate.translate('Message.AiSearchError')),
    messageEmptySearch: computed(() => this.ngxSignalTranslate.translate('Message.EmptySearch')),
    messageSearchError: computed(() => this.ngxSignalTranslate.translate('Message.SearchError')),
    retry: computed(() => this.ngxSignalTranslate.translate('Retry')),
  };
  protected readonly visibleCollection = signal<CollectionItemModel[]>([]);
  protected readonly activeFilters = computed(() => {
    const keys: Record<FloatActionFilter, string> = {
      movie: 'Movies',
      series: 'Series',
      book: 'Books',
      album: 'Music',
      unwatched: 'Unwatched',
      favorite: 'Favorites',
      completed: 'Completed',
      uncompleted: 'Uncompleted',
      sharedMine: 'FilterSharedMine',
      sharedOnly: 'FilterSharedOnly',
    };
    return this.getActiveFilterActions()
      .filter(
        (filter) =>
          !(this.listType() === 'books' && filter === 'book') && !(this.listType() === 'music' && filter === 'album')
      )
      .map((filter) => {
        const valueLabel = this.ngxSignalTranslate.translate(keys[filter]);
        const label = ['movie', 'series', 'book', 'album'].includes(filter)
          ? this.ngxSignalTranslate.translate('Filter.Media', { media: valueLabel })
          : valueLabel;
        return {
          value: filter,
          label,
          removeLabel: this.ngxSignalTranslate.translate('Filter.Remove', { filter: label }),
        };
      });
  });
  protected readonly hasActiveFilters = computed(
    () => this.activeFilters().length > 0 || !!this.collectionState.state.searchText().trim() || this.aiFilterActive()
  );
  protected readonly showClearFilters = computed(
    () => this.activeFilters().length > 1 || !!this.collectionState.state.searchText().trim() || this.aiFilterActive()
  );
  protected readonly collectionLength = signal(0);
  protected readonly emptySearchResult = signal(false);
  private readonly nextCursor = signal<string | null>(null);
  protected readonly hasMore = signal(true);
  protected readonly orderBy = signal<CollectionItemOrderBy>('createdAt');
  protected readonly orderDirection = signal<CollectionItemOrderDirection>('desc');
  protected readonly apiLoadNetworkStatus = this.apiState.state.loadNetworkStatus;
  protected readonly scrollContainer = viewChild<ElementRef>('scrollContainer');
  protected readonly scrollToTopAvailable = signal(false);
  protected readonly scrolling = signal(false);
  protected readonly isInternalCollectionPrefiltered = computed(() => this.listType() !== 'library');
  protected readonly aiFilterActive = computed(
    () =>
      !!this.collectionState.state.aiSearchPromptText().trim() &&
      !this.collectionState.state.forceStandardSearch() &&
      !this.routeSearchText().trim() &&
      !this.routeFilterKey()
  );
  public readonly hideFloatActions = input(false);
  public readonly showAddButton = input(true);
  public readonly showRandomPickButton = input(true);
  public readonly orderStorageKey = input('');
  public readonly routeSearchText = input('');
  public readonly routeFilterKey = input('');
  public readonly listType = input<CollectionListTypeModel>('library');
  public readonly emptyIcon = input('local_library');
  public readonly dataSource = input.required<CollectionListDataSource>();
  public readonly randomPick = output<void>();
  public readonly showFunctions = output<void>();
  private scrollingIdleSubscription: Subscription | null = null;
  private loadRequestId = 0;
  private pendingLoadRequestId: number | null = null;
  private failedAiRequestWasReset: boolean | null = null;

  constructor() {
    this.sharesLoader.load(this.destroyRef);
    this.actionButtons.setCallbacks({
      addNew: (focusFallback) => this.onAddNew(focusFallback),
      randomPick: () => this.onRandomPick(),
      toggleOrderBy: () => this.onToggleOrderBy(),
      toggleOrderDirection: () => this.onToggleOrderDirection(),
      applyFilter: (filter) => this.onApplyFilter(filter),
      showFunctions: () => this.onShowFunctions(),
    });
    this.floatActions.setScrollToTopCallback(() => this.onResetScrollPosition());
    this.floatActions.setActionsComponent(FloatActionButtons);

    effect((onCleanup) => {
      const searchText = this.collectionState.state.searchText();
      const routeSearchVersion = untracked(() => this.routeSearchVersion());
      const subscription = asyncScheduler.schedule(() => {
        if (this.routeSearchVersion() === routeSearchVersion) {
          this.debouncedSearchText.set(searchText);
        }
      }, COLLECTION_SEARCH_DEBOUNCE_MS);

      onCleanup(() => subscription.unsubscribe());
    });

    effect(() => {
      const routeSearchText = this.routeSearchText();
      untracked(() => {
        if (this.lastRouteSearchText === null) {
          this.lastRouteSearchText = routeSearchText;
          if (routeSearchText) {
            this.routeSearchVersion.update((version) => version + 1);
          }
        } else if (this.lastRouteSearchText !== routeSearchText) {
          this.lastRouteSearchText = routeSearchText;
          this.routeSearchVersion.update((version) => version + 1);
        }

        if (this.debouncedSearchText() !== routeSearchText) {
          this.debouncedSearchText.set(routeSearchText);
        }
      });
    });

    effect((onCleanup) => {
      const itemValue = this.queryParamMap().get(COLLECTION_ITEM_QUERY_PARAM);
      const owner = this.queryParamMap().get(COLLECTION_ITEM_OWNER_QUERY_PARAM);
      const listType = this.listType();
      const subscription = untracked(() => this.syncOpenedCollectionItem(itemValue, owner, listType));
      onCleanup(() => subscription?.unsubscribe());
    });

    effect(() => {
      const storageKey = this.getOrderStorageKey();
      const queryParamMap = this.queryParamMap();
      untracked(() =>
        this.applyOrderPreference(storageKey, queryParamMap.get('orderBy'), queryParamMap.get('orderDirection'))
      );
    });

    effect(() => {
      const searchText = this.debouncedSearchText();
      const orderBy = this.orderBy();
      const orderDirection = this.orderDirection();
      this.routeFilterKey();
      this.mainCollectionState.state.reloadTrigger();
      untracked(() => this.loadItems(true, searchText, orderBy, orderDirection));
    });

    effect(() => {
      this.debouncedSearchText();
      this.orderBy();
      this.orderDirection();
      this.routeFilterKey();
      this.onResetScrollPosition();
    });

    effect(() => {
      this.writeOrderPreference(this.getOrderStorageKey(), {
        orderBy: this.orderBy(),
        orderDirection: this.orderDirection(),
      });
    });

    effect(() => {
      const showActions = !this.hideFloatActions();
      this.floatActions.updateConfig({
        scrollToTopAvailable: this.scrollToTopAvailable(),
        actionsAvailable: showActions,
        scrolling: this.scrolling(),
      });
      this.actionButtons.updateConfig({
        collectionLength: this.collectionLength(),
        showActions: showActions,
        showAddButton: this.showAddButton(),
        showRandomPickButton: this.showRandomPickButton() && !this.isInternalCollectionPrefiltered(),
        showOrderButtons: showActions,
        filterActions: this.getFilterActions(),
        activeFilterActions: this.getActiveFilterActions(),
        orderBy: this.orderBy(),
        orderDirection: this.orderDirection(),
      });
    });
  }

  public ngOnDestroy(): void {
    this.scrollingIdleSubscription?.unsubscribe();
    this.floatActions.resetActions();
    this.actionButtons.reset();
    if (this.openedItemKey) this.portal.closeAll();
  }

  protected onRandomPick(): void {
    this.randomPick.emit();
  }

  protected onAddNew(focusFallback?: () => HTMLElement | null): void {
    const listType = this.listType();
    const activeFilters = this.getActiveFilterActions();
    const lockedType =
      activeFilters.includes('book') || listType === 'books'
        ? ('book' as const)
        : activeFilters.includes('album') || listType === 'music'
          ? ('album' as const)
          : activeFilters.includes('movie')
            ? ('movie' as const)
            : activeFilters.includes('series')
              ? ('series' as const)
              : undefined;
    const booksEnabled = this.mainState.state.collectionFeaturePreferences().books;
    const musicEnabled = this.mainState.state.collectionFeaturePreferences().music;
    const openingUrl = this.router.url;
    this.portal.open(
      NewItemDialog,
      {
        upNext: listType === 'up-next',
        wishlist: listType === 'wishlist',
        tracking: listType === 'tracking',
        books: lockedType === 'book',
        music: lockedType === 'album',
        allowedContentTypes: getAllowedAddContentTypes(listType, lockedType, booksEnabled, musicEnabled),
      },
      ...(focusFallback
        ? [() => (!this.destroyRef.destroyed && this.router.url === openingUrl ? focusFallback() : null)]
        : [])
    );
  }

  protected onScroll(): void {
    const element = this.scrollContainer()?.nativeElement;
    if (!element) return;

    this.scrollToTopAvailable.set(element.scrollTop !== 0);
    this.markScrolling();

    if (!this.hasMore() || this.pendingLoadRequestId !== null) return;
    const distanceFromBottom = element.scrollHeight - element.scrollTop - element.clientHeight;
    if (distanceFromBottom < 200) {
      this.loadItems(false, this.debouncedSearchText(), this.orderBy(), this.orderDirection());
    }
  }

  protected onToggleOrderBy(): void {
    this.orderBy.update((orderBy) => (orderBy === 'createdAt' ? 'alphabet' : 'createdAt'));
    this.syncOrderQueryParams();
  }

  protected onToggleOrderDirection(): void {
    this.orderDirection.update((orderDirection) => (orderDirection === 'asc' ? 'desc' : 'asc'));
    this.syncOrderQueryParams();
  }

  protected onApplyFilter(filter: FloatActionFilter): void {
    const active = this.getActiveFilterActions().includes(filter);

    const queryParams: Record<string, string | null> =
      filter === 'movie' || filter === 'series' || filter === 'book' || filter === 'album'
        ? { type: active ? null : filter }
        : filter === 'unwatched'
          ? { watched: active ? null : 'false' }
          : filter === 'favorite'
            ? { favorite: active ? null : 'true' }
            : filter === 'sharedMine' || filter === 'sharedOnly'
              ? {
                  shared: active ? null : filter === 'sharedMine' ? 'mine' : 'shared',
                }
              : { completed: active ? null : filter === 'completed' ? 'true' : 'false' };

    void this.router.navigate([], { queryParams, queryParamsHandling: 'merge' });
  }

  protected onClearFilters(): void {
    this.collectionState.setState('searchText', '');
    this.collectionState.setState('aiSearchPromptText', '');
    this.collectionState.setState('forceStandardSearch', true);
    void this.router.navigate([], {
      queryParams: { search: null, type: null, watched: null, favorite: null, completed: null, shared: null },
      queryParamsHandling: 'merge',
    });
    this.focusSearch();
  }

  protected onRemoveFilter(filter: FloatActionFilter): void {
    this.onApplyFilter(filter);
    this.focusSearch();
  }

  private focusSearch(): void {
    this.floatActions.focusSearch();
  }

  protected onShowFunctions(): void {
    if (this.isInternalCollectionPrefiltered()) return;
    this.showFunctions.emit();
  }

  protected onRetrySearch(): void {
    if (this.aiFilterActive()) {
      if (this.failedAiRequestWasReset === false) {
        this.loadItems(false, this.debouncedSearchText(), this.orderBy(), this.orderDirection());
        return;
      }

      this.collectionState.setState('aiSearchSendVersion', this.collectionState.state.aiSearchSendVersion() + 1);
      return;
    }

    this.mainCollectionState.setState('reloadTrigger', this.mainCollectionState.state.reloadTrigger() + 1);
  }

  protected onResetScrollPosition(): void {
    const element = this.scrollContainer()?.nativeElement;
    if (!element) return;

    element.scrollTo({
      top: 0,
      left: 1000,
      behavior: 'smooth',
    });
    if (typeof element.addEventListener === 'function') {
      const subscription = fromEvent(element, 'scroll')
        .pipe(debounceTime(500), takeUntilDestroyed(this.destroyRef))
        .subscribe(() => {
          this.scrollToTopAvailable.set(element.scrollTop !== 0);
          subscription.unsubscribe();
        });
    }
  }

  private loadItems(
    reset: boolean,
    searchText = this.collectionState.state.searchText(),
    orderBy = this.orderBy(),
    orderDirection = this.orderDirection()
  ): void {
    const requestId = ++this.loadRequestId;
    const aiRequest = this.aiFilterActive();
    if (reset) this.emptySearchResult.set(false);
    this.pendingLoadRequestId = requestId;
    this.getItemsRequest(reset, searchText, orderBy, orderDirection)
      .pipe(
        catchError(() => {
          if (requestId === this.loadRequestId) {
            this.failedAiRequestWasReset = aiRequest ? reset : null;
            if (reset && aiRequest) {
              this.visibleCollection.set([]);
              this.collectionLength.set(0);
              this.nextCursor.set(null);
              this.hasMore.set(false);
            }
            this.apiState.setState('loadNetworkStatus', 'error');
          }
          return EMPTY;
        }),
        finalize(() => {
          if (this.pendingLoadRequestId === requestId) {
            this.pendingLoadRequestId = null;
          }
        }),
        takeUntilDestroyed(this.destroyRef)
      )
      .subscribe((response) => {
        if (requestId === this.loadRequestId) {
          this.applyItemsResponse(response, reset);
          if (reset) {
            this.emptySearchResult.set(
              this.apiLoadNetworkStatus() === 'finished' &&
                response.items.length === 0 &&
                (!!searchText.trim() || !!this.routeFilterKey() || aiRequest)
            );
          }
        }
      });
  }

  private getItemsRequest(
    reset: boolean,
    searchText: string,
    orderBy: CollectionItemOrderBy,
    orderDirection: CollectionItemOrderDirection
  ): Observable<CollectionItemsPageModel> {
    const cursor = reset ? null : this.nextCursor();
    const limit = COLLECTION_LIST_PAGE_SIZE;
    this.apiState.setState('loadNetworkStatus', 'pending');

    const request = this.dataSource()({ reset, cursor, limit, searchText, orderBy, orderDirection });

    return request;
  }

  private markScrolling(): void {
    this.scrolling.set(true);
    this.scrollingIdleSubscription?.unsubscribe();
    this.scrollingIdleSubscription = asyncScheduler.schedule(() => {
      this.scrolling.set(false);
      this.scrollingIdleSubscription = null;
    }, FLOAT_ACTION_SCROLLING_IDLE_MS);
  }

  private applyItemsResponse(response: CollectionItemsPageModel, reset: boolean): void {
    const malformedContinuation = response.page.hasMore && response.page.nextCursor === null;
    this.failedAiRequestWasReset = null;
    this.visibleCollection.set(reset ? response.items : [...this.visibleCollection(), ...response.items]);
    this.collectionLength.set(this.visibleCollection().length);
    this.nextCursor.set(response.page.nextCursor);
    this.hasMore.set(malformedContinuation ? false : response.page.hasMore);
    this.apiState.setState('loadNetworkStatus', malformedContinuation ? 'error' : 'finished');
  }

  private getOrderStorageKey(): string {
    return this.orderStorageKey() || this.listType();
  }

  private applyOrderPreference(
    storageKey: string,
    orderByParam: string | null,
    orderDirectionParam: string | null
  ): void {
    const urlPreference = this.parseOrderQuery(orderByParam, orderDirectionParam);
    const preference = urlPreference ?? this.readOrderPreference(storageKey);
    this.orderBy.set(preference.orderBy);
    this.orderDirection.set(preference.orderDirection);
  }

  private parseOrderQuery(
    orderByParam: string | null,
    orderDirectionParam: string | null
  ): CollectionListOrderPreference | null {
    const orderBy = orderByParam === 'alphabet' || orderByParam === 'createdAt' ? orderByParam : null;
    const orderDirection = orderDirectionParam === 'asc' || orderDirectionParam === 'desc' ? orderDirectionParam : null;
    if (!orderBy && !orderDirection) return null;

    return {
      orderBy: orderBy ?? 'createdAt',
      orderDirection: orderDirection ?? 'desc',
    };
  }

  private syncOrderQueryParams(): void {
    void this.router.navigate([], {
      queryParams: {
        orderBy: this.orderBy() === 'createdAt' ? null : this.orderBy(),
        orderDirection: this.orderDirection() === 'desc' ? null : this.orderDirection(),
      },
      queryParamsHandling: 'merge',
    });
  }

  private syncOpenedCollectionItem(
    itemValue: string | null,
    owner: string | null,
    listType: CollectionListTypeModel
  ): Subscription | undefined {
    const key = JSON.stringify([listType, itemValue, owner]);
    if (this.openedItemKey === key) return;
    if (this.openedItemKey) {
      this.portal.closeAll();
      this.openedItemKey = null;
    }
    if (!itemValue) return;

    const identity = parseCollectionItemQueryValue(itemValue);
    if (!identity) {
      clearCollectionItemQuery(this.router, true);
      return;
    }

    const matchesSelection = (item: CollectionItemModel) =>
      item.ownerShareCode === owner && item.externalProvider === identity.source && item.externalItemId === identity.id;
    const loadPage = (cursor?: string) =>
      this.api.getMatchedItems({
        identities: [identity],
        limit: owner === null ? 1 : COLLECTION_LIST_PAGE_SIZE,
        filters: { listType },
        cursor,
      });

    return loadPage()
      .pipe(
        expand(({ items, page }) =>
          owner !== null && page.nextCursor && !items.some(matchesSelection) ? loadPage(page.nextCursor) : EMPTY
        ),
        last(),
        catchError(() => {
          clearCollectionItemQuery(this.router, true);
          return EMPTY;
        })
      )
      .subscribe(({ items, page }) => {
        const item = owner === null ? items[0] : items.find(matchesSelection);
        if (!item || (owner === null && page.hasMore)) {
          clearCollectionItemQuery(this.router, true);
          return;
        }
        this.portal.open(ItemDialog, { collectionItem: item });
        this.openedItemKey = key;
      });
  }

  private getFilterActions(): FloatActionFilter[] {
    if (this.hideFloatActions()) return [];

    const sharedFilters = this.hasIncomingReadableShares() ? (['sharedMine', 'sharedOnly'] as const) : [];

    switch (this.listType()) {
      case 'library': {
        // Media scope is the always-visible chips; float keeps status filters only.
        const active = this.getActiveFilterActions();
        if (active.includes('book') || active.includes('album')) return ['favorite', ...sharedFilters];
        return ['unwatched', 'favorite', ...sharedFilters];
      }
      case 'up-next':
      case 'wishlist':
        // Media scope uses chips on these hubs.
        return [...sharedFilters];
      case 'tracking':
        return ['completed', 'uncompleted', ...sharedFilters];
      case 'books':
      case 'music':
        return ['favorite', ...sharedFilters];
    }
  }

  private hasIncomingReadableShares(): boolean {
    const listType = this.listType();
    return this.sharesState.state.incoming().some((share) =>
      share.grants.some((grant) => {
        if (!grant.canRead) return false;
        if (listType === 'library')
          return grant.listType === 'library' || grant.listType === 'books' || grant.listType === 'music';
        return grant.listType === listType;
      })
    );
  }

  private getActiveFilterActions(): FloatActionFilter[] {
    const routeFilterKey = this.routeFilterKey();
    if (!routeFilterKey) {
      if (this.listType() === 'books') return ['book'];
      if (this.listType() === 'music') return ['album'];
      return [];
    }

    try {
      const filters = JSON.parse(routeFilterKey) as {
        type?: unknown;
        favorite?: unknown;
        watched?: unknown;
        completed?: unknown;
        shared?: unknown;
      };
      const activeFilters: FloatActionFilter[] = [
        ...(filters.type === 'movie' ? (['movie'] as const) : []),
        ...(filters.type === 'series' ? (['series'] as const) : []),
        ...(filters.type === 'book' ? (['book'] as const) : []),
        ...(filters.type === 'album' ? (['album'] as const) : []),
        ...(filters.watched === false ? (['unwatched'] as const) : []),
        ...(filters.favorite === true ? (['favorite'] as const) : []),
        ...(filters.completed === true ? (['completed'] as const) : []),
        ...(filters.completed === false ? (['uncompleted'] as const) : []),
        ...(filters.shared === 'mine' ? (['sharedMine'] as const) : []),
        ...(filters.shared === 'shared' ? (['sharedOnly'] as const) : []),
      ];

      return this.listType() === 'books'
        ? ['book', ...activeFilters.filter((filter) => filter !== 'movie' && filter !== 'series' && filter !== 'book')]
        : activeFilters;
    } catch {
      return this.listType() === 'books' ? ['book'] : [];
    }
  }

  private readOrderPreference(storageKey: string): CollectionListOrderPreference {
    const preferences = this.readOrderPreferences();
    return this.normalizeOrderPreference(preferences[storageKey]);
  }

  private writeOrderPreference(storageKey: string, preference: CollectionListOrderPreference): void {
    const preferences = this.readOrderPreferences();
    preferences[storageKey] = preference;
    this.webstorage.setItem(STORAGE_COLLECTION_LIST_ORDER_PREFERENCES, JSON.stringify(preferences));
  }

  private readOrderPreferences(): Record<string, Partial<CollectionListOrderPreference> | undefined> {
    const storedValue = this.webstorage.getItem(STORAGE_COLLECTION_LIST_ORDER_PREFERENCES, 'local');
    if (!storedValue) return {};

    try {
      const parsedValue = JSON.parse(storedValue) as unknown;
      return parsedValue && typeof parsedValue === 'object'
        ? (parsedValue as Record<string, Partial<CollectionListOrderPreference> | undefined>)
        : {};
    } catch {
      return {};
    }
  }

  private normalizeOrderPreference(
    preference: Partial<CollectionListOrderPreference> | undefined
  ): CollectionListOrderPreference {
    return {
      orderBy: preference?.orderBy === 'alphabet' ? 'alphabet' : 'createdAt',
      orderDirection: preference?.orderDirection === 'asc' ? 'asc' : 'desc',
    };
  }
}
