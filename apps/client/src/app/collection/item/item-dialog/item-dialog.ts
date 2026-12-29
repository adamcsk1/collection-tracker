import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  ElementRef,
  inject,
  Injector,
  model,
  OnInit,
  signal,
} from '@angular/core';
import { Router } from '@angular/router';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { form, FormField, FormRoot, max, min, submit, validate } from '@angular/forms/signals';
import { Autocomplete } from '@components/autocomplete/autocomplete';
import { DialogShell } from '@components/dialog-shell/dialog-shell';
import { Input } from '@components/input/input';
import { Select } from '@components/select/select';
import { spinnerLoadingStateToken } from '@components/spinner-loading/spinner-loading-store';
import { Textarea } from '@components/textarea/textarea';
import { toastStateToken } from '@components/toast/toast-store';
import { ApiService } from '@services/api/api-service';
import { apiStateToken } from '@services/api/api-store';
import { ConfirmService } from '@services/confirm-service';
import { PortalService } from '@services/portal-service';
import {
  MAX_COLLECTION_MATCHED_ITEM_IDENTITIES,
  MAX_TRACKER_LOOKUP_BODY_BYTES,
} from '@shared/constants/collection-matched-items-api-const';
import {
  CollectionItemChangeApiModel,
  CollectionMatchedItemsApiRequestModel,
  TrackingSeasonMetadataModel,
  TrackingCompletedEpisodeModel,
} from '@shared/models/api-model';
import { toCollectionItemChange } from '@shared/utils/collection-item-change-util';
import { parseGenreText, parseTagText } from '@shared/utils/collection-item-text-util';
import {
  isImdbShapedExternalItemId,
  mergeExternalIds,
  mergeImdbExternalId,
} from '@shared/utils/external-metadata-identity-util';
import { normalizeIMDbRating } from '@shared/utils/external-metadata-ratings-util';
import { resolveImdbId } from '@shared/utils/imdb-id-util';
import { NgxSignalTranslateService } from 'ngx-signal-translate';
import { catchError, finalize, firstValueFrom, forkJoin, map, mergeMap, Observable, of, Subscription } from 'rxjs';
import { sharesStateToken } from '../../../shares/shares-store';
import { mainStateToken } from '../../../main/main-store';
import { CollectionItemModel } from '../../collection-model';
import { CollectionService } from '../../collection-service';
import { clearCollectionItemQuery, setCollectionItemQuery } from '../../utils/collection-item-route-util';
import { SeriesSeasonMetadataDialog } from '../../tracking/series-season-metadata-dialog/series-season-metadata-dialog';
import { CompletedEpisodesDialog } from '../../tracking/completed-episodes-dialog/completed-episodes-dialog';
import { getProxyImageUrl } from '@shared/utils/proxy-image-url-util';
import { episodesInSeasons, formatTrackingEpisode } from '../../tracking/utils/tracking-progress-util';
import {
  buildItemFormFromChange,
  validateOptionalIMDbRateFormat,
  validateOptionalMetacriticRateFormat,
  validateOptionalRottenTomatoesRateFormat,
} from '../item-form/item-form-util';
import { ItemFormModel } from '../item-form/item-form-model';
import { GenreSuggestionsProvider, TagSuggestionsProvider } from '../item-form/suggestion/item-autocomplete-providers';
import { ItemDialogActions } from './item-dialog-actions';
import { ItemDialogDetail } from './item-dialog-detail';
import { ItemShareDialog } from '../item-share-dialog/item-share-dialog';
import { buildIMDbUrl, buildTrailerUrl, buildWebSearchUrl } from './utils/item-dialog-util';

@Component({
  selector: 'ct-item-dialog',
  imports: [
    FormField,
    FormRoot,
    DialogShell,
    Autocomplete,
    Input,
    Select,
    Textarea,
    ItemDialogDetail,
    ItemDialogActions,
    GenreSuggestionsProvider,
    TagSuggestionsProvider,
  ],
  templateUrl: './item-dialog.html',
  styleUrl: './item-dialog.css',
  host: {
    class: 'dialog',
  },
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ItemDialog implements OnInit {
  private readonly collectionService = inject(CollectionService);
  private readonly router = inject(Router);
  private readonly portal = inject(PortalService);
  private readonly sharesState = inject(sharesStateToken);
  private readonly toastState = inject(toastStateToken);
  private readonly spinnerLoadingState = inject(spinnerLoadingStateToken);
  private readonly ngxSignalTranslate = inject(NgxSignalTranslateService);
  private readonly confirm = inject(ConfirmService);
  private readonly api = inject(ApiService);
  private readonly apiState = inject(apiStateToken);
  private readonly destroyRef = inject(DestroyRef);
  private readonly injector = inject(Injector);
  private readonly elementRef: ElementRef<HTMLElement> = inject(ElementRef);
  private readonly mainState = inject(mainStateToken);
  private readonly lastSavedItem = signal<CollectionItemChangeApiModel | null>(null);
  public readonly canDiscard = async (): Promise<boolean> => {
    if (!this.editMode() || !this.form().dirty()) return true;
    return firstValueFrom(this.confirm.open(this.ngxSignalTranslate.translate('Confirm.DiscardChanges')));
  };

  protected async onDiscardEdits(): Promise<void> {
    if (await this.canDiscard()) this.onReadOnly();
  }
  protected readonly translations = {
    titleCollectionItem: computed(() => this.ngxSignalTranslate.translate('Title.CollectionItem')),
    titleTrackingItem: computed(() => this.ngxSignalTranslate.translate('Title.TrackingItem')),
    titleBooksItem: computed(() => this.ngxSignalTranslate.translate('Title.BooksItem')),
    titleMusicItem: computed(() => this.ngxSignalTranslate.translate('Title.MusicItem')),
    titleUpNextItem: computed(() => this.ngxSignalTranslate.translate('Title.UpNextItem')),
    titleWishlistItem: computed(() => this.ngxSignalTranslate.translate('Title.WishlistItem')),
    labelTitle: computed(() => this.ngxSignalTranslate.translate('Title')),
    labelIMDbId: computed(() => this.ngxSignalTranslate.translate('IMDbId')),
    labelYear: computed(() => this.ngxSignalTranslate.translate('Year')),
    plannedYear: computed(() => this.ngxSignalTranslate.translate('Statistics.PlannedYear')),
    plannedYearHint: computed(() => this.ngxSignalTranslate.translate('Statistics.PlannedYearHint')),
    validationPlannedYear: computed(() => this.ngxSignalTranslate.translate('Statistics.ValidationYear')),
    labelIMDbRate: computed(() => this.ngxSignalTranslate.translate('IMDbRate')),
    labelMetacriticRate: computed(() => this.ngxSignalTranslate.translate('Metacritic')),
    labelRottenTomatoesRate: computed(() => this.ngxSignalTranslate.translate('RottenTomatoes')),
    labelUserRate: computed(() => this.ngxSignalTranslate.translate('UserRate')),
    labelImageUrl: computed(() => this.ngxSignalTranslate.translate('ImageUrl')),
    altImageExample: computed(() => this.ngxSignalTranslate.translate('Alt.ImageExample')),
    altPoster: computed(() => this.ngxSignalTranslate.translate('Alt.Poster', { title: this.collectionItem().title })),
    genre: computed(() => this.ngxSignalTranslate.translate('Genre')),
    subjects: computed(() => this.ngxSignalTranslate.translate('Subjects')),
    hintSeparateGenres: computed(() => this.ngxSignalTranslate.translate('Hint.SeparateGenres')),
    tags: computed(() => this.ngxSignalTranslate.translate('Tags')),
    watchedUpTo: computed(() => this.ngxSignalTranslate.translate('WatchedUpTo')),
    readingProgress: computed(() =>
      this.ngxSignalTranslate.translate(this.album() ? 'ListeningProgress' : 'ReadingProgress')
    ),
    pagesRead: computed(() => this.ngxSignalTranslate.translate(this.album() ? 'TracksPlayed' : 'PagesRead')),
    totalPages: computed(() => this.ngxSignalTranslate.translate(this.album() ? 'TotalTracks' : 'TotalPages')),
    manageCompletedEpisodes: computed(() => this.ngxSignalTranslate.translate('ManageCompletedEpisodes')),
    hintSeparateTags: computed(() => this.ngxSignalTranslate.translate('Hint.SeparateTags')),
    actors: computed(() => this.ngxSignalTranslate.translate('Actors')),
    artists: computed(() => this.ngxSignalTranslate.translate('Artists')),
    authors: computed(() => this.ngxSignalTranslate.translate('Authors')),
    plot: computed(() => this.ngxSignalTranslate.translate('Plot')),
    description: computed(() => this.ngxSignalTranslate.translate('Description')),
    isbn: computed(() => this.ngxSignalTranslate.translate('ISBN')),
    mbid: computed(() => this.ngxSignalTranslate.translate('MBID')),
    type: computed(() => this.ngxSignalTranslate.translate('Type')),
    movies: computed(() => this.ngxSignalTranslate.translate('Movies')),
    seriesLabel: computed(() => this.ngxSignalTranslate.translate('Series')),
    fallbackUnknownYear: computed(() => this.ngxSignalTranslate.translate('Fallback.UnknownYear')),
    fallbackNotAvailable: computed(() => this.ngxSignalTranslate.translate('Fallback.NotAvailable')),
    links: computed(() => this.ngxSignalTranslate.translate('Links')),
    linkYouTubeTrailer: computed(() => this.ngxSignalTranslate.translate('Link.YouTubeTrailer')),
    linkWebSearch: computed(() => this.ngxSignalTranslate.translate('Link.WebSearch')),
    opensInNewTab: computed(() => this.ngxSignalTranslate.translate('Aria.OpensInNewTab')),
    backToDetails: computed(() => this.ngxSignalTranslate.translate('BackToDetails')),
    save: computed(() => this.ngxSignalTranslate.translate('Save')),
    edit: computed(() => {
      switch (this.collectionItem().listType) {
        case 'tracking':
          return this.ngxSignalTranslate.translate('EditTrackingItem');
        case 'books':
          return this.ngxSignalTranslate.translate('EditBooksItem');
        case 'music':
          return this.ngxSignalTranslate.translate('EditMusicItem');
        case 'up-next':
          return this.ngxSignalTranslate.translate('EditUpNextItem');
        case 'wishlist':
          return this.ngxSignalTranslate.translate('EditWishlistItem');
        default:
          return this.ngxSignalTranslate.translate('EditCollectionItem');
      }
    }),
    markAsFavorite: computed(() => this.ngxSignalTranslate.translate('MarkAsFavorite')),
    markAsUnfinished: computed(() => this.ngxSignalTranslate.translate('MarkAsUnfinished')),
    markAsFinished: computed(() => this.ngxSignalTranslate.translate('MarkAsFinished')),
    copyToTracking: computed(() => this.ngxSignalTranslate.translate('CopyToTracking')),
    moveToFinished: computed(() =>
      this.ngxSignalTranslate.translate(this.isOwnItem() ? 'MoveToFinished' : 'CopyToTrackingAsCompleted')
    ),
    moveToTracking: computed(() =>
      this.ngxSignalTranslate.translate(this.isOwnItem() ? 'MoveToTracking' : 'CopyToTracking')
    ),
    openInTracking: computed(() => this.ngxSignalTranslate.translate('OpenInTracking')),
    trackingMatchError: computed(() => this.ngxSignalTranslate.translate('Toast.TrackingMatchError')),
    manageSeriesMetadata: computed(() => this.ngxSignalTranslate.translate('ManageSeriesMetadata')),
    removeFavorite: computed(() => this.ngxSignalTranslate.translate('RemoveFavorite')),
    removeFromTracking: computed(() => this.ngxSignalTranslate.translate('RemoveFromTracking')),
    share: computed(() => this.ngxSignalTranslate.translate('ShareItem')),
    delete: computed(() => {
      switch (this.collectionItem().listType) {
        case 'tracking':
          return this.ngxSignalTranslate.translate('DeleteFromTracking');
        case 'books':
          return this.ngxSignalTranslate.translate('DeleteFromBooks');
        case 'music':
          return this.ngxSignalTranslate.translate('DeleteFromMusic');
        case 'up-next':
          return this.ngxSignalTranslate.translate('DeleteFromUpNext');
        case 'wishlist':
          return this.ngxSignalTranslate.translate('DeleteFromWishlist');
        default:
          return this.ngxSignalTranslate.translate('DeleteFromCollection');
      }
    }),
    shared: computed(() => this.ngxSignalTranslate.translate('Shared')),
    validationRequired: computed(() => this.ngxSignalTranslate.translate('Validation.Required')),
    validationIMDbRate: computed(() => this.ngxSignalTranslate.translate('Validation.IMDbRate')),
    validationMetacriticRate: computed(() => this.ngxSignalTranslate.translate('Validation.MetacriticRate')),
    validationRottenTomatoesRate: computed(() => this.ngxSignalTranslate.translate('Validation.RottenTomatoesRate')),
    validationUserRate: computed(() => this.ngxSignalTranslate.translate('Validation.UserRate')),
    validationProgressRange: computed(() =>
      this.ngxSignalTranslate.translate(this.album() ? 'Validation.TracksProgressRange' : 'Validation.ProgressRange')
    ),
    ratings: computed(() => this.ngxSignalTranslate.translate('Ratings')),
  };
  protected readonly formModel = signal<ItemFormModel>({
    title: '',
    IMDbId: '',
    year: null,
    plannedYear: null,
    rate: '',
    rottenTomatoesRate: '',
    metacriticRate: '',
    userRate: null,
    image: '',
    genreText: '',
    tagsText: '',
    actors: '',
    plot: '',
    contentType: 'movie',
    progressCurrent: null,
    progressTotal: null,
  });
  protected readonly form = form(
    this.formModel,
    (item) => {
      validate(item.title, ({ value }) => (value()?.trim() ? undefined : { kind: 'required' }));
      validate(item.IMDbId, ({ value }) =>
        !this.canEditImdbIdentity() || value()?.trim() ? undefined : { kind: 'required' }
      );
      validate(item.rate, ({ value }) => validateOptionalIMDbRateFormat(value()));
      if (item.plannedYear)
        validate(item.plannedYear, ({ value }) => {
          const year = value();
          return year == null || (Number.isInteger(year) && year >= 1000 && year <= 9999)
            ? undefined
            : { kind: 'plannedYear' };
        });
      validate(item.rottenTomatoesRate, ({ value }) => validateOptionalRottenTomatoesRateFormat(value()));
      validate(item.metacriticRate, ({ value }) => validateOptionalMetacriticRateFormat(value()));
      min(item.userRate, 0, { error: { kind: 'min' } });
      max(item.userRate, 10, { error: { kind: 'max' } });
      validate(item.userRate, ({ value }) => {
        const userRate = value();
        if (userRate === null) return undefined;
        return Math.abs(userRate * 10 - Math.round(userRate * 10)) <= 1e-9 ? undefined : { kind: 'userRate' };
      });
      min(item.progressCurrent, 0, { error: { kind: 'min' } });
      min(item.progressTotal, 1, { error: { kind: 'min' } });
      validate(item.progressCurrent, ({ value, valueOf }) => {
        const progressCurrent = value();
        const progressTotal = valueOf(item.progressTotal);
        if (progressCurrent === null || progressTotal === null) return undefined;
        return progressCurrent <= progressTotal ? undefined : { kind: 'progressRange' };
      });
      validate(item.progressTotal, ({ value, valueOf }) => {
        const progressTotal = value();
        const progressCurrent = valueOf(item.progressCurrent);
        if (progressCurrent === null || progressTotal === null) return undefined;
        return progressCurrent <= progressTotal ? undefined : { kind: 'progressRange' };
      });
    },
    {
      submission: {
        action: async () => this.doSave(),
      },
    }
  );
  protected readonly formErrors = {
    title: {
      required: computed(() =>
        this.form
          .title()
          .errors()
          .some((error) => error.kind === 'required')
      ),
    },
    IMDbId: {
      required: computed(() =>
        this.form
          .IMDbId()
          .errors()
          .some((error) => error.kind === 'required')
      ),
    },
    rate: {
      rateFormat: computed(() =>
        this.form
          .rate()
          .errors()
          .some((error) => error.kind === 'rateFormat')
      ),
    },
    rottenTomatoesRate: {
      rateFormat: computed(() =>
        this.form
          .rottenTomatoesRate()
          .errors()
          .some((error) => error.kind === 'rateFormat')
      ),
    },
    metacriticRate: {
      rateFormat: computed(() =>
        this.form
          .metacriticRate()
          .errors()
          .some((error) => error.kind === 'rateFormat')
      ),
    },
    userRate: {
      min: computed(() =>
        this.form
          .userRate()
          .errors()
          .some((error) => error.kind === 'min')
      ),
      max: computed(() =>
        this.form
          .userRate()
          .errors()
          .some((error) => error.kind === 'max')
      ),
      userRate: computed(() =>
        this.form
          .userRate()
          .errors()
          .some((error) => error.kind === 'userRate')
      ),
    },
    progressCurrent: {
      progressRange: computed(() =>
        this.form
          .progressCurrent()
          .errors()
          .some((error) => error.kind === 'progressRange')
      ),
    },
    progressTotal: {
      progressRange: computed(() =>
        this.form
          .progressTotal()
          .errors()
          .some((error) => error.kind === 'progressRange')
      ),
    },
  };
  protected readonly genreText = computed(() => this.form.genreText().value());
  protected readonly tagsText = computed(() => this.form.tagsText().value());
  protected readonly contentTypeOptions = computed(() => [
    { text: this.translations.movies(), value: 'movie' },
    { text: this.translations.seriesLabel(), value: 'series' },
  ]);
  protected readonly seriesSeasons = signal<TrackingSeasonMetadataModel[]>([]);
  protected readonly completedEpisodes = signal<TrackingCompletedEpisodeModel[]>([]);
  private readonly seriesSeasonsHash = signal<string | undefined>(undefined);
  protected readonly seriesSeasonsLoading = signal(false);
  private readonly completedEpisodesHash = signal<string | undefined>(undefined);
  private readonly trackingItem = signal<CollectionItemModel | undefined>(undefined);
  private trackerLookup?: Subscription;
  protected readonly allEpisodesCompleted = computed(() => {
    if (!this.seriesSeasonsHash() || this.seriesSeasonsHash() !== this.completedEpisodesHash())
      return this.collectionItem().watchedAt !== null;

    const seasons = this.seriesSeasons();
    if (!seasons.length) return false;

    const completedSet = new Set(this.completedEpisodes().map((episode) => `${episode.season}-${episode.episode}`));
    for (const season of seasons) {
      for (let episode = 1; episode <= season.episodes; episode++) {
        if (!completedSet.has(`${season.season}-${episode}`)) return false;
      }
    }
    return true;
  });
  protected readonly lastCompletedEpisode = computed(() => {
    const episodes = this.completedEpisodes();
    if (!episodes.length) return null;
    const last = episodes[episodes.length - 1];
    return { season: last.season, episode: last.episode };
  });
  protected readonly detailTags = computed(() => this.collectionItem().tags);
  protected readonly episodeProgressText = computed(() => {
    return formatTrackingEpisode(this.lastCompletedEpisode()) ?? this.translations.fallbackNotAvailable();
  });
  protected readonly editMode = signal(false);
  protected readonly posterImageFailed = signal(false);
  protected readonly isShared = computed(() => {
    const item = this.collectionItem();
    return this.sharesState.state.incoming().some((share) => share.ownerUserShareCode === item.ownerShareCode);
  });
  protected readonly owner = computed(
    () =>
      this.sharesState.state
        .incoming()
        .find((share) => share.ownerUserShareCode === this.collectionItem().ownerShareCode) ?? null
  );
  protected readonly showSharedIcon = computed(
    () => this.mainState.state.collectionListDisplayPreferences().showSharedIcon
  );
  protected readonly isOwnItem = computed(() => {
    const ownerShareCode = this.collectionItem().ownerShareCode;
    return !ownerShareCode || ownerShareCode === this.sharesState.state.userShareCode();
  });
  protected readonly library = computed(() => {
    const item = this.collectionItem();
    for (const share of this.sharesState.state.incoming()) {
      if (share.ownerUserShareCode === item.ownerShareCode) {
        return share.ownerDisplayName || share.ownerUsername || share.ownerUserShareCode;
      }
    }
    return '';
  });
  protected readonly permissionUpdate = computed(() => {
    const item = this.collectionItem();
    if (this.isOwnItem()) return true;
    const share = this.sharesState.state
      .incoming()
      .find((incomingShare) => incomingShare.ownerUserShareCode === item.ownerShareCode);
    return (
      share?.grants.some(
        (grant) => grant.listType === item.listType && grant.contentType === item.contentType && grant.canUpdate
      ) === true
    );
  });
  protected readonly libraryItem = computed(() => this.collectionItem().listType === 'library');
  protected readonly ownershipItem = computed(
    () =>
      this.collectionItem().listType === 'library' ||
      this.collectionItem().listType === 'books' ||
      this.collectionItem().listType === 'music'
  );
  protected readonly tracking = computed(() => this.collectionItem().listType === 'tracking');
  protected readonly inTracking = computed(() => !!this.trackingItem());
  protected readonly inFinished = computed(() => this.trackingItem()?.watched === true);
  protected readonly featurePreferences = this.mainState.state.collectionFeaturePreferences;
  protected readonly books = computed(() => this.collectionItem().listType === 'books');
  protected readonly music = computed(() => this.collectionItem().listType === 'music');
  protected readonly book = computed(() => this.collectionItem().contentType === 'book');
  protected readonly album = computed(() => this.collectionItem().contentType === 'album');
  protected readonly movie = computed(() => this.collectionItem().contentType === 'movie');
  protected readonly series = computed(() => this.collectionItem().contentType === 'series');
  protected readonly isbn = computed(() => {
    const item = this.collectionItem();
    return (
      item.externalIds?.find((identity) => identity.source === 'isbn')?.id ??
      (item.externalProvider === 'openlibrary' ? item.externalItemId : '')
    );
  });
  protected readonly mbid = computed(() => {
    const item = this.collectionItem();
    return (
      item.externalIds?.find((identity) => identity.source === 'musicbrainz')?.id ??
      (item.externalProvider === 'musicbrainz' ? item.externalItemId : '')
    );
  });
  protected readonly canEditImdbIdentity = computed(() =>
    isImdbShapedExternalItemId(this.collectionItem().externalItemId)
  );
  protected readonly permissionWatch = computed(
    () =>
      (this.libraryItem() && (this.movie() || this.series())) ||
      (this.books() && this.book() && this.featurePreferences().tracking) ||
      (this.music() && this.album() && this.featurePreferences().tracking)
  );
  protected readonly permissionDelete = computed(() => {
    const item = this.collectionItem();
    if (this.isOwnItem()) return true;
    const share = this.sharesState.state
      .incoming()
      .find((incomingShare) => incomingShare.ownerUserShareCode === item.ownerShareCode);
    return (
      share?.grants.some(
        (grant) => grant.listType === item.listType && grant.contentType === item.contentType && grant.canDelete
      ) === true
    );
  });
  protected readonly finished = computed(
    () =>
      this.collectionItem().watched === true ||
      (this.tracking() && (this.movie() || this.book() || this.album()) && this.collectionItem().watchedAt !== null)
  );
  protected readonly favorite = computed(() => this.collectionItem().favorite);
  protected readonly upNext = computed(() => this.collectionItem().listType === 'up-next');
  protected readonly wishlist = computed(() => this.collectionItem().listType === 'wishlist');
  protected readonly dialogTitle = computed(() => {
    if (this.upNext()) return this.translations.titleUpNextItem();
    if (this.wishlist()) return this.translations.titleWishlistItem();
    if (this.tracking()) return this.translations.titleTrackingItem();
    if (this.books()) return this.translations.titleBooksItem();
    if (this.music()) return this.translations.titleMusicItem();
    return this.translations.titleCollectionItem();
  });
  protected readonly showProgress = computed(() => this.tracking() && (this.book() || this.album()));
  protected readonly contributorLabel = computed(() => {
    if (this.book()) return this.translations.authors();
    if (this.album()) return this.translations.artists();
    return this.translations.actors();
  });
  protected readonly progressText = computed(() => {
    const item = this.collectionItem();
    const current = item.progressCurrent;
    const total = item.progressTotal;
    if (current == null && total == null) return this.translations.fallbackNotAvailable();
    if (current != null && total != null) return `${current} / ${total}`;
    if (current != null) return `${current}`;
    return `${total}`;
  });
  protected readonly dialogIcon = computed(() => {
    if (this.book() || this.books()) return 'menu_book';
    if (this.album() || this.music()) return 'album';
    if (this.series() || this.tracking()) return 'live_tv';
    return 'movie';
  });
  protected readonly draftImageUrl = computed(() =>
    getProxyImageUrl(this.apiState.state.apiUrl(), this.form.image().value())
  );
  protected readonly imageUrl = computed(() =>
    getProxyImageUrl(this.apiState.state.apiUrl(), this.collectionItem().image)
  );
  protected readonly trailerUrl = computed(() =>
    buildTrailerUrl(this.collectionItem().title, this.collectionItem().year)
  );
  protected readonly imdbUrl = computed(() => {
    const imdbId = this.collectionItem().IMDbId;
    return imdbId ? buildIMDbUrl(imdbId) : '';
  });
  protected readonly webSearchUrl = computed(() => {
    const item = this.collectionItem();
    return buildWebSearchUrl(item.title, item.year);
  });
  public readonly collectionItem = model.required<CollectionItemModel>();

  public ngOnInit(): void {
    this.resetFormFromItem(this.collectionItem());
    this.loadTrackerStates();
    this.loadSeriesSeasons();
    this.loadCompletedEpisodes();
  }

  private setTrackingItem(item: CollectionItemModel | undefined): void {
    this.trackerLookup?.unsubscribe();
    this.trackingItem.set(item);
  }

  private loadTrackerStates(): void {
    this.setTrackingItem(undefined);
    if (!this.featurePreferences().tracking || (!this.ownershipItem() && !this.upNext())) return;
    this.trackerLookup = this.lookupTrackingItem(this.collectionItem())
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (tracker) => this.trackingItem.set(tracker),
        error: () => this.toastState.setState('message', this.translations.trackingMatchError()),
      });
  }

  private loadSeriesSeasons(openEditor = false): void {
    if (!this.tracking() || !this.series() || this.seriesSeasonsLoading()) return;
    this.seriesSeasonsLoading.set(true);
    const item = this.collectionItem();
    this.api
      .getTrackingSeasonsByExternalId(item.externalProvider, item.externalItemId, item.ownerShareCode)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: ({ seasons, item: tracker }) => {
          if (this.seriesSeasonsHash()) return;
          this.seriesSeasons.set(seasons);
          this.seriesSeasonsHash.set(tracker.hash);
          this.seriesSeasonsLoading.set(false);
          if (openEditor) this.onManageSeriesMetadata();
        },
        error: () => this.seriesSeasonsLoading.set(false),
      });
  }

  private loadCompletedEpisodes(): void {
    if (!this.tracking() || !this.series()) return;
    const item = this.collectionItem();
    const completedEpisodesRequest = item.ownerShareCode
      ? this.api.getTrackingCompletedEpisodesByExternalId(
          item.externalProvider,
          item.externalItemId,
          item.ownerShareCode
        )
      : this.api.getTrackingCompletedEpisodesByExternalId(item.externalProvider, item.externalItemId);
    completedEpisodesRequest.pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: (response) => {
        if (this.completedEpisodesHash() || item !== this.collectionItem()) return;
        this.completedEpisodes.set(response.completedEpisodes);
        this.completedEpisodesHash.set(response.item.hash);
      },
      error: () => {
        if (item === this.collectionItem()) this.completedEpisodesHash.set(undefined);
      },
    });
  }

  private resetFormFromItem(item: CollectionItemModel): void {
    const change = { ...toCollectionItemChange(item), rate: normalizeIMDbRating(item.rate) };
    this.form().reset(buildItemFormFromChange(change));
    this.lastSavedItem.set(change);
  }

  private applySyncedCollectionItem(item: CollectionItemModel): void {
    const currentItem = this.collectionItem();
    this.collectionService.updateCollectionItem(currentItem, item, currentItem.ownerShareCode, currentItem.listType);
    this.collectionItem.set(item);
    this.resetFormFromItem(item);
    this.posterImageFailed.set(false);
  }

  private buildItemFromForm(): CollectionItemChangeApiModel {
    const formValues = this.form().value();
    const currentItem = this.collectionItem();
    const savedForm = buildItemFormFromChange(currentItem);
    const canEditImdbIdentity = this.canEditImdbIdentity();
    const resolvedImdbId = canEditImdbIdentity ? resolveImdbId(formValues.IMDbId) || formValues.IMDbId.trim() : '';
    const nextImdbId = canEditImdbIdentity ? resolvedImdbId : currentItem.IMDbId;
    const imdbIdChanged = canEditImdbIdentity && resolvedImdbId !== currentItem.IMDbId;
    const nextExternalIds = imdbIdChanged
      ? mergeImdbExternalId(currentItem.externalIds, resolvedImdbId)
      : currentItem.externalIds;
    return {
      title: formValues.title,
      IMDbId: nextImdbId,
      externalProvider: currentItem.externalProvider,
      externalItemId: imdbIdChanged ? resolvedImdbId : currentItem.externalItemId,
      externalIds: nextExternalIds,
      year: formValues.year,
      plannedYear: formValues.plannedYear,
      rate: formValues.rate,
      rottenTomatoesRate: imdbIdChanged ? '' : formValues.rottenTomatoesRate,
      metacriticRate: imdbIdChanged ? '' : formValues.metacriticRate,
      userRate: formValues.userRate,
      image: formValues.image,
      genre: formValues.genreText === savedForm.genreText ? currentItem.genre : parseGenreText(formValues.genreText),
      tags: formValues.tagsText === savedForm.tagsText ? currentItem.tags : parseTagText(formValues.tagsText),
      actors: formValues.actors,
      plot: formValues.plot,
      contentType: formValues.contentType,
      favorite: currentItem.favorite,
      progressCurrent: this.showProgress() ? formValues.progressCurrent : undefined,
      progressTotal: this.showProgress() ? formValues.progressTotal : undefined,
    };
  }

  protected onDelete(): void {
    const item = this.collectionItem();
    const ownerShareCode = item.ownerShareCode;
    const listType = item.listType === 'library' ? undefined : item.listType;
    this.confirm
      .open(this.ngxSignalTranslate.translate('Confirm.Delete', { name: item.title }), {
        destructive: true,
        confirmationText: item.title,
        actionLabel: this.translations.delete(),
      })
      .pipe(
        mergeMap((confirmed) => {
          if (confirmed) {
            this.spinnerLoadingState.setState('show', true);
            const deleteRequest = listType
              ? this.api.deleteByExternalId(
                  item.externalProvider,
                  item.externalItemId,
                  item.hash,
                  ownerShareCode,
                  listType
                )
              : this.api.deleteByExternalId(item.externalProvider, item.externalItemId, item.hash, ownerShareCode);
            return deleteRequest.pipe(
              map(() => confirmed),
              finalize(() => this.spinnerLoadingState.setState('show', false))
            );
          } else return of(confirmed);
        }),
        takeUntilDestroyed(this.destroyRef)
      )
      .subscribe((confirmed) => {
        if (confirmed) {
          this.toastState.setState('message', this.ngxSignalTranslate.translate('Toast.DeleteItem'));
          if (listType) this.collectionService.deleteCollectionItem(item, ownerShareCode, listType);
          else this.collectionService.deleteCollectionItem(item, ownerShareCode);
          this.collectionService.triggerReload();
          this.closeItemAndClearQuery();
        }
      });
  }

  protected onDialogClosed(): void {
    clearCollectionItemQuery(this.router, true);
  }

  private closeItemAndClearQuery(): void {
    this.portal.closeAll();
    clearCollectionItemQuery(this.router, true);
  }

  protected onEdit(): void {
    this.editMode.set(true);
    afterNextRender(
      () => {
        if (this.editMode())
          this.elementRef.nativeElement
            .querySelector<HTMLInputElement>('[data-test-id="item-dialog-title"] input')
            ?.focus();
      },
      { injector: this.injector }
    );
  }

  protected onShare(): void {
    if (!this.isOwnItem() || this.editMode()) return;
    const item = this.collectionItem();
    this.portal.openStacked(ItemShareDialog, {
      externalProvider: item.externalProvider,
      externalItemId: item.externalItemId,
      listType: item.listType,
      itemTitle: item.title,
    });
  }

  protected onReadOnly(): void {
    const wasEditing = this.editMode();
    const lastSavedItem = this.lastSavedItem();
    if (lastSavedItem) {
      this.form().reset(buildItemFormFromChange(lastSavedItem));
    }
    this.editMode.set(false);
    if (wasEditing) {
      afterNextRender(
        () => {
          if (!this.editMode())
            this.elementRef.nativeElement.querySelector<HTMLElement>('#item-dialog-heading')?.focus();
        },
        { injector: this.injector }
      );
    }
  }

  protected onPosterImageError(): void {
    this.posterImageFailed.set(true);
  }

  protected async onSaveChanges(): Promise<void> {
    if (
      this.collectionItem().listType !== 'library' &&
      this.collectionItem().listType !== 'tracking' &&
      this.collectionItem().listType !== 'books' &&
      this.collectionItem().listType !== 'music' &&
      this.collectionItem().listType !== 'up-next' &&
      this.collectionItem().listType !== 'wishlist'
    )
      return;
    await submit(this.form);
  }

  private async doSave(
    item = this.buildItemFromForm(),
    message = this.ngxSignalTranslate.translate('Toast.EditItem')
  ): Promise<void> {
    const ownerShareCode = this.collectionItem().ownerShareCode;
    this.spinnerLoadingState.setState('show', true);
    const updateListType = this.collectionItem().listType === 'library' ? undefined : this.collectionItem().listType;
    const sourceItem = this.collectionItem();
    const updateRequest = updateListType
      ? this.api.updateByExternalId(
          sourceItem.externalProvider,
          sourceItem.externalItemId,
          item,
          sourceItem.hash,
          ownerShareCode,
          updateListType
        )
      : this.api.updateByExternalId(
          sourceItem.externalProvider,
          sourceItem.externalItemId,
          item,
          sourceItem.hash,
          ownerShareCode
        );
    const result = await firstValueFrom(
      updateRequest.pipe(finalize(() => this.spinnerLoadingState.setState('show', false)))
    );
    if (result.item) {
      this.toastState.setState('message', message);
      this.collectionService.updateCollectionItem(
        this.collectionItem(),
        result.item,
        ownerShareCode,
        this.collectionItem().listType
      );
      this.collectionService.triggerReload();
      this.collectionItem.set(result.item);
      if (this.seriesSeasonsHash() === sourceItem.hash) this.seriesSeasonsHash.set(result.item.hash);
      if (this.completedEpisodesHash() === sourceItem.hash) this.completedEpisodesHash.set(result.item.hash);
      if (
        sourceItem.externalProvider !== result.item.externalProvider ||
        sourceItem.externalItemId !== result.item.externalItemId ||
        sourceItem.contentType !== result.item.contentType
      ) {
        this.loadTrackerStates();
      }
      this.lastSavedItem.set(toCollectionItemChange(result.item));
      this.posterImageFailed.set(false);
      this.onReadOnly();
    }
  }

  protected async onMarkAsFinished(): Promise<void> {
    if (!this.featurePreferences().tracking || !this.permissionWatch() || this.finished()) return;
    this.spinnerLoadingState.setState('show', true);
    try {
      const sourceListType = this.books() ? 'books' : this.music() ? 'music' : undefined;
      const item = await firstValueFrom(
        this.api.addCompletedItemByExternalId(
          this.collectionItem().externalProvider,
          this.collectionItem().externalItemId,
          this.collectionItem().ownerShareCode,
          sourceListType
        )
      );
      this.collectionService.addCollectionItem(item.item, true);
      this.setTrackingItem(item.item);
      const updatedSource = { ...this.collectionItem(), watched: true };
      this.collectionService.updateCollectionItem(
        this.collectionItem(),
        updatedSource,
        updatedSource.ownerShareCode,
        updatedSource.listType
      );
      this.collectionService.triggerReload();
      this.collectionItem.set(updatedSource);
      this.toastState.setState('message', this.ngxSignalTranslate.translate('Toast.EditItem'));
    } finally {
      this.spinnerLoadingState.setState('show', false);
    }
  }

  protected async onMoveToFinished(): Promise<void> {
    if (!this.featurePreferences().tracking || !this.upNext() || !(this.movie() || this.book() || this.album())) return;
    await this.addUpNextToTracking(true);
  }

  protected async onMoveToTracking(): Promise<void> {
    if (!this.featurePreferences().tracking || !this.upNext() || !(this.series() || this.book() || this.album()))
      return;
    await this.addUpNextToTracking(false);
  }

  private async addUpNextToTracking(markCompleted: boolean): Promise<void> {
    const source = this.collectionItem();
    const { externalProvider, externalItemId, ownerShareCode } = source;
    this.spinnerLoadingState.setState('show', true);
    try {
      const request = markCompleted
        ? this.api.addCompletedItemByExternalId(externalProvider, externalItemId, ownerShareCode, 'up-next')
        : this.api.addTrackingItemByExternalId(externalProvider, externalItemId, 'up-next', ownerShareCode);
      const { item } = await firstValueFrom(request);
      this.collectionService.addCollectionItem(item, true);
      this.setTrackingItem(item);
      if (!ownerShareCode || ownerShareCode === item.ownerShareCode) {
        this.collectionService.deleteCollectionItem(source, ownerShareCode, 'up-next');
      }
      this.collectionService.triggerReload();
      this.closeItemAndClearQuery();
      this.toastState.setState('message', this.ngxSignalTranslate.translate('Toast.EditItem'));
    } finally {
      this.spinnerLoadingState.setState('show', false);
    }
  }

  protected async onCopyToTracking(): Promise<void> {
    if (
      !this.featurePreferences().tracking ||
      !this.ownershipItem() ||
      !(this.series() || this.book() || this.album())
    ) {
      return;
    }
    this.spinnerLoadingState.setState('show', true);
    try {
      const sourceListType = this.books() ? 'books' : this.music() ? 'music' : undefined;
      const item = await firstValueFrom(
        this.api.addTrackingItemByExternalId(
          this.collectionItem().externalProvider,
          this.collectionItem().externalItemId,
          sourceListType,
          this.collectionItem().ownerShareCode
        )
      );
      this.collectionService.addCollectionItem(item.item, true);
      this.setTrackingItem(item.item);
      this.collectionService.triggerReload();
      this.toastState.setState('message', this.ngxSignalTranslate.translate('Toast.EditItem'));
    } finally {
      this.spinnerLoadingState.setState('show', false);
    }
  }

  private lookupTrackingItem(source: CollectionItemModel): Observable<CollectionItemModel | undefined> {
    const primary = [{ source: source.externalProvider, id: source.externalItemId }];
    const identities = mergeExternalIds(primary, source.externalIds) ?? primary;
    const requests = [];
    let batchSize = MAX_COLLECTION_MATCHED_ITEM_IDENTITIES;
    for (let offset = 0; offset < identities.length;) {
      const request: CollectionMatchedItemsApiRequestModel = {
        identities: identities.slice(offset, offset + batchSize),
        limit: 1,
        filters: { listType: 'tracking', shared: 'mine' },
      };
      // Long or multibyte IDs can exceed nginx's body limit before reaching the API's count limit.
      if (request.identities.length > 1 && new Blob([JSON.stringify(request)]).size > MAX_TRACKER_LOOKUP_BODY_BYTES) {
        batchSize = Math.ceil(request.identities.length / 2);
        continue;
      }
      requests.push(this.api.getMatchedItems(request));
      offset += request.identities.length;
    }
    return forkJoin(requests).pipe(
      map((pages) => {
        let match: CollectionItemModel | undefined;
        for (const { items, page } of pages) {
          if (page.hasMore) return undefined;
          for (const tracker of items) {
            if (
              tracker.contentType !== source.contentType ||
              !tracker.hash ||
              (match && !this.sameTracker(match, tracker))
            )
              return undefined;
            match = tracker;
          }
        }
        return match;
      })
    );
  }

  private sameTracker(current: CollectionItemModel, expected: CollectionItemModel): boolean {
    return (
      current.externalProvider === expected.externalProvider &&
      current.externalItemId === expected.externalItemId &&
      current.hash === expected.hash
    );
  }

  private async findTrackingItem(source: CollectionItemModel): Promise<CollectionItemModel | undefined> {
    this.spinnerLoadingState.setState('show', true);
    const tracker = await firstValueFrom(
      this.lookupTrackingItem(source).pipe(
        catchError(() => of(undefined)),
        finalize(() => this.spinnerLoadingState.setState('show', false))
      )
    );
    if (this.destroyRef.destroyed || this.collectionItem() !== source) return;
    if (!tracker) this.toastState.setState('message', this.translations.trackingMatchError());
    return tracker;
  }

  private runTrackingDelete(request: Observable<void>): Observable<boolean> {
    this.spinnerLoadingState.setState('show', true);
    return request.pipe(
      map(() => true),
      catchError(() => {
        this.toastState.setState('message', this.translations.trackingMatchError());
        return of(false);
      }),
      finalize(() => this.spinnerLoadingState.setState('show', false))
    );
  }

  protected async onOpenInTracking(): Promise<void> {
    if (
      !this.featurePreferences().tracking ||
      !this.ownershipItem() ||
      !(this.series() || this.book() || this.album()) ||
      !this.inTracking()
    ) {
      return;
    }

    const trackingItem = await this.findTrackingItem(this.collectionItem());
    if (!trackingItem) return;
    this.portal.closeAll();
    setCollectionItemQuery(this.router, trackingItem, this.collectionItem().listType);
  }

  protected async onRemoveFromTracking(): Promise<void> {
    if (
      !this.featurePreferences().tracking ||
      !this.ownershipItem() ||
      !(this.series() || this.book() || this.album()) ||
      !this.inTracking()
    ) {
      return;
    }
    const expected = this.trackingItem();
    if (!expected?.hash) return;
    const sourceItem = this.collectionItem();
    const item = await this.findTrackingItem(sourceItem);
    if (!item) return;
    if (!this.sameTracker(item, expected)) {
      this.toastState.setState('message', this.translations.trackingMatchError());
      return;
    }

    this.confirm
      .open(this.ngxSignalTranslate.translate('Confirm.Delete', { name: item.title }), {
        destructive: true,
        confirmationText: item.title,
        actionLabel: this.ngxSignalTranslate.translate('DeleteFromTracking'),
      })
      .pipe(
        mergeMap((confirmed) =>
          confirmed && this.collectionItem() === sourceItem
            ? this.runTrackingDelete(
                this.api.deleteByExternalId(
                  item.externalProvider,
                  item.externalItemId,
                  item.hash,
                  undefined,
                  'tracking',
                  sourceItem
                )
              )
            : of(false)
        ),
        takeUntilDestroyed(this.destroyRef)
      )
      .subscribe((confirmed) => {
        if (confirmed) {
          this.toastState.setState('message', this.ngxSignalTranslate.translate('Toast.DeleteItem'));
          this.collectionService.deleteCollectionItem(item, undefined, 'tracking');
          this.setTrackingItem(undefined);
          if (this.finished()) this.collectionItem.update((source) => ({ ...source, watched: false }));
          this.collectionService.triggerReload();
        }
      });
  }

  protected async onMarkAsUnfinished(): Promise<void> {
    if (!this.featurePreferences().tracking || !this.permissionWatch() || !this.finished()) return;
    const sourceItem = this.collectionItem();
    const expected = this.trackingItem();
    const tracker = await this.findTrackingItem(sourceItem);
    if (!tracker) return;
    if (tracker.watched) {
      if (!expected || !this.sameTracker(tracker, expected)) {
        this.toastState.setState('message', this.translations.trackingMatchError());
        return;
      }
      const cleared = await firstValueFrom(
        this.runTrackingDelete(
          this.api.deleteCompletedItemByExternalId(
            tracker.externalProvider,
            tracker.externalItemId,
            tracker.hash,
            sourceItem
          )
        )
      );
      if (!cleared) return;
    }
    if (sourceItem.contentType === 'movie' && tracker.watched) {
      this.collectionService.deleteCollectionItem(tracker, undefined, 'tracking');
      this.setTrackingItem(undefined);
    } else {
      // Clearing completion returns 204, not the surviving tracker's new hash.
      const current = tracker.watched ? await this.findTrackingItem(sourceItem) : tracker;
      if (!current) {
        this.collectionService.triggerReload();
        return;
      }
      this.setTrackingItem(current);
      this.collectionService.updateCollectionItem(tracker, current, undefined, 'tracking');
    }
    const updatedSource = { ...sourceItem, watched: this.inFinished() };
    this.collectionService.updateCollectionItem(
      sourceItem,
      updatedSource,
      updatedSource.ownerShareCode,
      updatedSource.listType
    );
    this.collectionService.triggerReload();
    this.collectionItem.set(updatedSource);
    this.toastState.setState('message', this.ngxSignalTranslate.translate('Toast.EditItem'));
  }

  protected async onMarkAsFavorite(): Promise<void> {
    if (!this.ownershipItem() || this.collectionItem().favorite) return;
    await this.doSave(
      { ...toCollectionItemChange(this.collectionItem()), favorite: true },
      this.ngxSignalTranslate.translate('Toast.FavoriteAdded')
    );
  }

  protected async onRemoveFavorite(): Promise<void> {
    if (!this.ownershipItem()) return;
    await this.doSave(
      { ...toCollectionItemChange(this.collectionItem()), favorite: false },
      this.ngxSignalTranslate.translate('Toast.FavoriteRemoved')
    );
  }

  private onSeriesSaved(
    seasons: TrackingSeasonMetadataModel[],
    item: CollectionItemModel,
    episodes?: TrackingCompletedEpisodeModel[]
  ): void {
    const previousHash = this.seriesSeasonsHash();
    this.seriesSeasons.set(seasons);
    this.seriesSeasonsHash.set(item.hash);
    this.seriesSeasonsLoading.set(false);
    this.applySyncedCollectionItem(item);
    if (episodes || (previousHash && this.completedEpisodesHash() === previousHash)) {
      this.completedEpisodes.set(episodes ?? episodesInSeasons(this.completedEpisodes(), seasons));
      this.completedEpisodesHash.set(item.hash);
    } else {
      this.completedEpisodesHash.set(undefined);
      this.loadCompletedEpisodes();
    }
    this.collectionService.triggerReload();
  }

  protected onManageSeriesMetadata(): void {
    if (!this.tracking() || !this.series() || !this.permissionUpdate()) return;
    const initialHash = this.seriesSeasonsHash();
    if (!initialHash) return this.loadSeriesSeasons(true);
    const collectionItem = this.collectionItem();
    this.portal.openStacked(SeriesSeasonMetadataDialog, {
      imdbId: collectionItem.IMDbId,
      itemTitle: collectionItem.title,
      externalProvider: collectionItem.externalProvider,
      externalItemId: collectionItem.externalItemId,
      ...(collectionItem.ownerShareCode ? { ownerShareCode: collectionItem.ownerShareCode } : {}),
      canUpdate: this.permissionUpdate(),
      initialHash,
      initialSeasons: this.seriesSeasons(),
      saved: this.onSeriesSaved.bind(this),
    });
  }

  protected onManageCompletedEpisodes(): void {
    if (!this.tracking() || !this.permissionUpdate()) return;
    const collectionItem = this.collectionItem();
    this.portal.openStacked(CompletedEpisodesDialog, {
      imdbId: collectionItem.IMDbId,
      itemTitle: collectionItem.title,
      canUpdate: this.permissionUpdate(),
      externalProvider: collectionItem.externalProvider,
      externalItemId: collectionItem.externalItemId,
      ...(collectionItem.ownerShareCode ? { ownerShareCode: collectionItem.ownerShareCode } : {}),
      saved: (
        episodes: TrackingCompletedEpisodeModel[],
        item: CollectionItemModel,
        seasons: TrackingSeasonMetadataModel[]
      ) => this.onSeriesSaved(seasons, item, episodes),
    });
  }
}
