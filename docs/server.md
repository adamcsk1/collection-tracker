# Server Application

Source: [`apps/server`](../apps/server)

`apps/server` is the Fastify backend for Collection Tracker. It exposes the `/api/v1` HTTP API, serves the OpenAPI docs UI, manages authentication, and persists user content and configuration in SQLite.

## Responsibilities

- sign-up, sign-in, logout, and access-token lifecycle management
- CRUD for per-user collection items stored in SQLite, including structured media type, favorite state, matched-item, existence, random-item, and search-suggestion APIs
- tag management, user-settings, user-share, collection-list display, and collection feature preference persistence
- statistics summaries, media refresh, external rating refresh, and manage tracking data updates for movies, series, and books
- tracking list items (movies, series, books), series season metadata, completed episodes, and bulk completion updates
- SQLite database initialization and schema migrations
- external metadata proxying — forwards search and item lookups to the metadata provider service
- public aggregate health checks and authenticated resource/dependency diagnostics
- AI search proxying — embeds collection metadata for a requested `listType` (including derived watch status and series progress), applies deterministic status pre-filters for intents like unfinished/completed/favorite, retrieves semantic candidates, and forwards filtered CandidateId queries to Ollama using `ollama.config.json` in the active data folder (IMDb-backed items use raw IMDb IDs; provider-native items use `source:id`, e.g. `openlibrary:9780140328721`)
- runtime safeguards through Fastify plugins for Helmet, no-cache headers, CORS validation, request limits, form bodies, and signed cookies

## API Contract

Every REST API change must update [OpenAPI](../apps/server/public/server-api.yaml) and preserve
[MCP parity](./mcp.md#keeping-mcp-in-sync-with-the-rest-api). Each `operationId` is a public tool name. Update the
stdio contract tests and run `npm run nx -- run mcp:test` before merging.

`GET /api/v1/health` and its automatic `HEAD` response advertise `X-Tracker-Write-Contract: 4`. `HEAD` skips
diagnostics but shares the health rate limit. [MCP writes](./mcp.md#write-compatibility) use the versioned media
type `application/vnd.collection-tracker.write-v4+json`, including for bodyless requests. Unsupported versions
return `415` before the handler runs. Ordinary REST clients can keep using `application/json`.

Requests without an `Origin` header, including calls from the local MCP server, do not need a CORS grant.
Requests that supply an origin still have to match `CORS_ORIGIN` unless it is `*`. Authentication and permissions
apply independently of CORS.

The API base remains `/api/v1`, but the previous endpoint paths were replaced rather than aliased. Canonical paths are grouped by capability and resource under `/auth`, `/users/me`, `/collection-items`, `/external-metadata`, `/images`, and `/ai`. Public `GET /health` returns only aggregate status; authenticated `GET /users/me/health` returns resource and dependency diagnostics. See the OpenAPI reference for the complete path list.

Every JSON success response uses a data envelope:

```json
{
  "data": {}
}
```

For example, sign-up returns `{ "data": { "token": "..." } }`, user-token rotation returns `{ "data": { "newToken": "..." } }`, access-token creation returns `{ "data": { "accessToken": "..." } }`, and access-token listing returns `{ "data": [{ "tokenHash": "..." }] }`. Successful `204 No Content` responses and binary responses such as `GET /api/v1/images/proxy` are not enveloped.

Cursor-paginated responses use this shape and do not include an exact total:

```json
{
  "data": [],
  "page": {
    "limit": 50,
    "hasMore": false,
    "nextCursor": null
  }
}
```

Collection pagination uses SQLite keyset ordering by `createdAt` or `alphabet`, with item `id` as the deterministic tie-breaker. Supporting indexes are installed by the collection cursor-index migration. Cursors are opaque HMAC-signed tokens bound to the authenticated viewer, active filters, ordering, and matched identities; changing that context invalidates the cursor. Matched AI results retain in-memory rank order and use the last visible rank and item ID as the signed keyset boundary because rank is not a database sort key. The maximum page limit is `100`. Pagination is live rather than snapshot-isolated: changing an item's title while traversing alphabetical pages can move that item across the active boundary, so clients reset pagination after mutations.

Every JSON error uses RFC 9457 Problem Details with content type `application/problem+json`:

```json
{
  "type": "about:blank",
  "title": "Bad Request",
  "status": 400,
  "code": "HTTP_400",
  "detail": "Invalid cursor",
  "instance": "/api/v1/collection-items"
}
```

`detail` is optional and is omitted from internal-server-error responses.

`GET /api/v1/collection-items/statistics` uses the readable folded library scope. Omitting `type` returns compact
all-media totals. `type=movie|series|book|album` returns a focused summary and type-filtered tags, genres, release years,
and user-rating bands. Statistics and search resolve the viewer's tracking twins by canonical ID, external ID, or aliases
from either account. Creating or editing an item in a shared ownership list also returns the viewer's `watched` status,
not the owner's. Multiple matches or a different media type do not count as tracked. Completed movies are watched;
series partition into untracked, completed, and in progress; books and albums partition into completed, positive-progress,
and not started. Tracking rows never increase owned/readable collection totals.
Unsupported `type` values return an RFC 9457 `400 Bad Request` response instead of falling back to all-media scope.
`exactTags=true` returns a count for each stored tag spelling so that Tag Management can edit them individually.
The default combines case variants. Genre counts always combine case variants.

### Collection search

`GET /api/v1/collection-items` (`searchItems`) and `POST /api/v1/collection-items/search` (`searchItemsByFilters`)
are authenticated, read-only operations. They use the same permissions, filters, ordering and signed cursors.
Pass `page.nextCursor` as `cursor` with the same filters and order, even when switching methods. Cursors can reach
9,216 characters for alphabetical pages. Matched AI results use a separate cursor tied to the ranked identities.

- For GET, send `listFormat=repeated` and repeat `tags` or `genres` once per value to preserve literal commas.
  For example, `?listFormat=repeated&tags=%23red%2Cblue` matches one tag, `#red,blue`. Omitting `listFormat`
  keeps the legacy behavior of splitting each parameter at commas.
- For long filters or cursors, send a JSON body of up to 1 MiB with no query parameters, for example
  `{"tags":["#red,blue"],"genres":["Drama, Film"],"favorite":false,"limit":25}`. Use literal arrays, JSON
  booleans and integers. Do not send `listFormat` or nest fields under `filters`. Unknown fields and mixed
  query/body inputs return `400`; oversized bodies return `413`.

The browser and MCP `searchItems` switch to POST when the encoded URL exceeds 8,000 characters. Text searches
match literal substrings, including `%` and `_`. Search, suggestions, tag and genre filters, and statistics use
JavaScript Unicode lowercasing, including in SQLite. They do not strip accents.

## Runtime Model

- Default data folder: `.data`
- CLI flags: `--dataFolder=<path>` and `--debug=true|false`
- Startup expects `.env` in the active data folder and requires non-empty `JWT_SECRET` and `COOKIE_SECRET` values plus an explicitly configured `SALT`; `METADATA_SERVICE_URL` (or `--metadataServiceUrl`) is required and must point at the metadata provider; the server waits for that service before listen; AI search reads `ollama.config.json` from the active data folder and merges configured options over `DEFAULT_OLLAMA_OPTIONS` of `{ "temperature": 0, "top_k": 20, "num_thread": 16, "num_ctx": 16384 }`; Ollama availability is checked by the AI query API rather than during server startup
- `RATE_LIMIT` — default maximum number of requests per 1-minute window per Fastify-validated client IP. Defaults to `120` when not set. Collection entry workflow routes use their own higher per-route limit so adding several items in a row does not exhaust a small global bucket.
- `AUTH_RATE_LIMIT` — independent per-IP limit for sign-in and sign-up. Defaults to `10` when missing or invalid.
- `REFRESH_RATE_LIMIT` — independent per-IP limit for session refresh. Defaults to `60` when missing or invalid so multiple users and tabs behind one address do not share the stricter credential endpoint budget. Refresh network failures (including aborted requests), `429`, and `5xx` responses preserve the browser's logged-in state so a later request can retry. Credential rejection (`401` or `403`) still clears the session.
- `HEALTH_RATE_LIMIT` — independent per-IP limit shared by public health status and authenticated diagnostics. Defaults to `60` requests per minute when missing or invalid. Health requests do not consume the normal API budget. Health results are cached for 5 seconds.
- `IMAGE_RATE_LIMIT` — independent per-IP limit for image proxy requests and the public animated-background URL list. Defaults to `240` requests per minute when missing or invalid; requests above the limit return `429 Too Many Requests` and do not consume the normal API budget. Image fetch queue saturation or queue wait timeout instead returns `503 Service Unavailable` with `Retry-After` guidance.
- `LOG_LEVEL` — controls console log verbosity. Defaults to `info` when not set. Set to `DEBUG` to echo all log levels (info, warning, error, debug) to the console, equivalent to `--debug=true`
- `npm start` creates `.data/.env`, `.data/ollama.config.json`, and `.data/background.config.json` from [`apps/server/scripts`](../apps/server/scripts) for local development
- Production deployments should run behind an HTTPS reverse proxy; see [Docker deployment](./docker.md)
- `SALT` participates in persisted hashes and must remain unchanged after data has been created. Legacy deployments that previously omitted it can use an explicit `SALT=` value to preserve their existing hashes.

## Data Layout

- Optional `ollama-vision.config.json` configures photo recognition independently from text search and embeddings.
  Authenticated `GET /ai/vision/availability` reports readiness and `POST /ai/vision/recognize` extracts title suggestions.
  Missing or invalid vision configuration never prevents startup. See [Photo import](./photo-import.md).

- `database/collection-tracker.sqlite`
- `ollama.config.json` — Ollama host, model, embedding model, optional root-level `keep_alive`, generate options, optional `batchSize`, optional `parallelRequests`, and optional `semanticCandidateLimit` for AI search. Defaults favor a local GPU desktop (`batchSize: 16`, `parallelRequests: 2`, `semanticCandidateLimit: 120`, `num_ctx: 16384`). Pure status queries such as “unfinished series” on tracking (or favorites on any list) resolve from derived item fields without calling Ollama; unfinished/completed pre-filters apply only on the tracking list so thematic library prompts are not emptied.
- Provider replacements are configured on the [metadata provider](./metadata-provider.md), not in the server data folder.
- `background.config.json` — IMDb IDs, ISBNs, and MusicBrainz release MBIDs for the login and client animated poster background. Created with default IMDb IDs when missing. The ID arrays are never replaced; after listen the server resolves missing posters through the corresponding configured metadata provider, writes source URLs to `posters`, and caches missing images in `cache/`. Restart reuses saved `posters` and does not call metadata providers again for unchanged IDs. Public `GET /images/background` returns those cached source URLs for `/images/proxy`. Unauthenticated proxy requests only serve that allowlist from cache.
- `logs/`
- `cache/` — image proxy cache files and metadata. Uncached fetches are limited to four concurrently, 32 queued requests with a 10-second queue wait, and one 30-second deadline across DNS resolution and redirects. Empty images are rejected, each image is limited to 10 MiB, and least-recently-accessed entries are removed before writes to keep the cache within 512 MiB including estimated metadata/filesystem overhead and 10,000 entries. After listen, missing `card` (480px) and `background` (240px) WebP thumbnails are generated from cached originals without blocking startup or image reads. `GET /images/proxy?variant=` serves a thumbnail when present and falls back to the original with `Cache-Control: no-store` until the variant exists. Authenticated originals use private immutable cache headers; allowlisted background images stay publicly cacheable.

Collection items, users, tokens, settings, shares, collection-list display preferences, collection feature preferences, tracking season and completed-episode data, tags, and genres are stored in SQLite tables managed by migrations in [`apps/server/src/migrations`](../apps/server/src/migrations). Core item fields live in `collection_items`; contributor and description data use `contributors` and `description`. Provider IDs remain on each item in `external_provider` and `external_item_id`, while cross-provider aliases and canonical identity mappings live in `external_item_identities`. External ratings use `collection_item_external_ratings`, and completion timestamps use `collection_item_tracker_state`. Genres, tags, series seasons, and completed episodes remain normalized child tables keyed by collection item ID. Public API fields such as `IMDbId`, `actors`, `plot`, and `watchedAt` are compatibility projections over this storage layout rather than physical `collection_items` columns.

Migration files `039` and later contain schema SQL only. The migration runner wraps each file and its `schema_migrations` marker in one transaction. Earlier migrations retain their legacy self-managed transaction behavior.

Books use `content_type = 'book'`. Owned catalog uses `list_type = 'books'` (favorites allowed). Books also allowed on `wishlist`, `up-next`, and `tracking` (in-progress or completed via tracker state). Collection **All** merges `library` + viewer’s own books; `type=book` is books-only. Canonical list types: `library`, `wishlist`, `up-next`, `tracking`, `books`, `music`. Feature prefs: `wishlist`, `upNext`, `tracking`, `books`, `music`. Tracker state may store `progress_current` / `progress_total` for book reading progress and `completed_at` for finished items. ISBN-10/13 normalize to ISBN-13.

Albums use `content_type = 'album'`. Owned catalog uses `list_type = 'music'` (favorites allowed). Albums also allowed on `wishlist`, `up-next`, and `tracking`. Collection **All** also folds music; `type=album` is music-only. MusicBrainz release MBIDs are the canonical identity; Cover Art Archive supplies poster URLs.

## Sharing

User profiles and sanitized avatar images are stored in SQLite. Authenticated profile editing and relationship-scoped
avatar reads are documented in [User profiles](./user-profiles.md) and the OpenAPI reference.

Outgoing relationships live in `user_shares`. Each list/content grant has a read mode: `all` exposes every owned item in
the physical scope, while `selected` exposes only rows recorded in `user_share_item_selections`. Item selections reference
physical collection item IDs, so copies in different lists remain independent. Books use the `books/book` scope and albums
use the `music/album` scope even when displayed in Collection. Update and delete permissions apply only to readable selected rows. Create permission in a
selected scope automatically selects the new owner item for the recipient who created it. Bulk tracking and metadata
operations likewise process only authorized selected rows.

Owners manage an item's recipients through
`GET|PUT /api/v1/collection-items/{externalIdentitySource}/{externalIdentityId}/shares?listType=...`. Only existing
outgoing relationships are eligible, and received items cannot be re-shared. Switching a scope to `all` or `none`,
deleting an item, or changing its physical scope removes obsolete selections and prunes empty selected grants.
Migration `045` removes existing defaults without Add permission. Deleting the last selection also removes its
recipient's exact default owner. Promoting a grant to `all` keeps that default if Add permission remains.

Full import restores existing individual permissions only when the same owner, list, media type, provider and
external item ID still match. Aliases in the import cannot transfer access. Relationships and whole-scope grants
survive the import. After restoring grants, the import removes recipient defaults that no longer have Add permission
for their exact list and media type.

## Tags and tracking

- Only an omitted owner code defaults to the caller. A blank, non-string or repeated code returns `400`; an unknown
  code returns `404`. Invalid or repeated list scopes return `400` instead of selecting the library. These checks
  apply to collection item operations, tracking, bulk completion and undo, and image and rating refreshes.
- Image and external rating refreshes snapshot row IDs and versions before the first batch. Each original target
  counts once in `checked`, even if it changes or disappears. Later insertions and imported replacements are excluded.
  Refreshes recheck the original row ID, primary identity, item hash and exact update
  permission in the same transaction as each write. A failed check increments `errors` rather than `fixed`.
  A successful refresh updates only the poster or ratings and the item's hash and modification time.
- Treat the item `hash` as opaque. On tracking items it binds the row ID, content hash and progress revision.
  Migration `046` preserves existing rows and progress, but old tracker hashes no longer work. Completion, progress,
  season and episode changes advance the revision. Adding an alias or updating the shared canonical ID invalidates
  hashes on other list copies in the account. Reread the item after an upgrade or import.
- `GET` on `tracking/seasons` and `tracking/completed-episodes` returns `data.item.hash` alongside the saved data.
  Include this hash in the JSON body for either `PUT`, or in the query for `DELETE` on `tracking/seasons`,
  `tracking/completed` and `tracking/completed/from-source`. A missing hash returns `400`; a stale hash returns
  `409` without applying the change. Use the returned item hash for the next edit. After a conflict, read the
  current state and reconcile changes before trying again.
- `POST /api/v1/users/me/tags` replaces all tag configurations in one transaction. Omitted configurations are deleted;
  an empty array clears them. Tag names must be unique, and weights may be fractional. Duplicate names return `400`
  without changing existing configurations. Tags attached to collection items are unaffected. Replacements accept
  up to 1,000 configurations, with 256 Unicode code points per tag and 64 per color. A rename can shorten an
  oversized legacy tag, but the new name must fit the limit.
- Adding a readable shared item to tracking copies it to the caller's account. Only the caller's own `up-next`
  source is removed. Copies check the caller's primary IDs, canonical IDs and aliases and keep existing progress.
  A conflicting media type, ambiguous match or new copy with invalid identities or oversized fields returns `409`
  before any change. Bulk completion skips such copies. When matching sources to trackers,
  bulk completion and undo skip conflicts, including the same primary saved with different canonical IDs across lists.
- To complete a library series while copying it, use `POST /collection-items/{externalIdentitySource}/{externalIdentityId}/tracking?completeSeries=true`.
  The source can be shared, but completion targets only the caller's original tracker. The copy is saved before
  fetching missing seasons. If completion fails, for example because there are no seasons (`400`), check Tracking
  before retrying. Do not send a separate completion request against a potentially replaced tracker.
- From a library, books or music item, use `DELETE /api/v1/collection-items/{externalIdentitySource}/{externalIdentityId}/tracking/completed/from-source`
  to undo completion or `DELETE /api/v1/collection-items/{externalIdentitySource}/{externalIdentityId}/tracking/from-source`
  to remove the tracker. Use the caller's exact tracker identity in the path. Both require the source item's primary
  `sourceExternalProvider` and `sourceExternalItemId` in the query. Include `sourceOwnerShareCode` for a shared
  source. Both operations require the tracker's current `hash`. Invalid parameters return `400`. The server checks
  read permission (`403`), existence (`404`), and the unique account-wide match and hash (`409`) before writing.
  Direct deletes reject source parameters.
- By default, adding an existing series does not fetch metadata or replace its seasons or episode progress. Creation and
  completion use seasons saved during the initial metadata request instead of overwriting them, even if the
  provider fails or returns no seasons. Explicitly clearing seasons, even an already empty list, cancels pending
  initialization. Single-series completion and explicit refresh recheck the original tracking row,
  provider, external ID and update permission after fetching metadata. A removed, replaced or renamed identity
  returns `404` even if an old alias still resolves; revoked access returns `403`. Neither case changes progress.
  A shared create that loses create permission or read access to that item keeps the inserted item but skips
  metadata initialization. Creation returns the refreshed hash only for the original, still-readable tracker.
- Explicit season refresh also checks the tracking revision in the same transaction as the write. A concurrent
  season, episode or completion change returns `409`. A missing provider, failed lookup, empty or partial result,
  missing saved season or reduced episode count returns `502`. Neither error changes metadata or progress.
  Use the manual seasons `PUT` to intentionally reduce counts or remove seasons.
- Bulk completion and undo read the authorized source items and apply local changes without waiting for logging.
  A later revocation prevents subsequent requests from using the share.
- Bulk series completion snapshots the caller's trackers before fetching metadata. `trackedCount` counts rows
  inserted by the request. `progressChangedCount` excludes replacements and changes made by concurrent requests.
  Migration `047` tracks progress separately from season metadata. Season-only edits can supply custom counts
  during initialization. Any intervening progress change or explicit clear, even back to empty, causes individual
  completion to return `409` and bulk completion to skip that tracker.
  Both single and bulk completion skip identical episode sets, preserving the tracker hash and completion date.
  Setting a missing completion date still counts as a change.
- `DELETE /api/v1/collection-items/tracking/series/all` deletes only the caller's tracked series, seasons and episode
  progress. `DELETE /api/v1/collection-items/tracking` deletes **all** the caller's tracking items. Neither accepts
  query parameters. If an older server returns `404` for a scoped delete, never fall back to a broader route.
- Tracking edits preserve each omitted progress field independently. Explicit `null` clears that field. If the
  resulting `progressCurrent` exceeds `progressTotal`, the request returns `400`. Unchanged progress preserves
  manual book or album completion. Changing a tracked series to another media type returns `409` while it has
  saved seasons or completed episodes.
  Bulk movie completion updates existing unfinished tracking entries in place and counts only newly completed movies.
- Clearing movie completion, individually or in bulk, removes only movie tracking rows with a completion date.
  Clearing an already unfinished movie's completion returns `204` without deleting it. Both individual
  completion-delete routes reject series with `400`. Use `PUT` on the series' `tracking/completed-episodes`
  route with `{"hash":"<current tracker hash>","completedEpisodes":[]}` to clear episode progress without deleting seasons.
- Without `ownerShareCode`, bulk series completion and undo include every series in the caller's Tracking list,
  even those outside the library. With a code, they affect only unique matches for readable series in that library.
  Bulk undo keeps seasons and advances each targeted tracker hash to cancel pending completion. Only trackers
  that had completed episodes or a completion date contribute to `changedCount`.
  Removing seasons deletes completed episodes and clears the completion date. Manually replacing
  seasons prunes completed episodes outside the new seasons and recalculates completion. Season numbers, counts and
  episode numbers must be JSON integers. Invalid values or episode titles return `400` before replacement.
  Provider refresh returns the retained `completedEpisodes` from the same
  transaction as the refreshed `seasons` and `item.hash`.
- If legacy watched episodes exceed the saved season counts, single-series completion and episode replacement
  return `409` rather than silently dropping progress. Bulk completion skips the series. Repair the seasons by
  submitting counts that cover **all** watched episodes. A partial repair that would discard progress returns `409`.

## Import And Export

- Current collection data exports use `collection-tracker-export` version 11. Import accepts version 11 only.
- Version 11 exports are complete import documents: `GET /api/v1/users/me/export` includes `type`, `version`, settings, items, tag management, and tracking season / completed-episode data.
- `collectionItems` lists the newest entries first across all lists. Restore inserts them in reverse order to keep
  their relative order. Version 11 does not store creation timestamps. Older exports grouped entries by list, so
  only the order within each list can be recovered from those files.
- Settings updates and imports accept older feature preferences without `music` and default it to `true`.
- Creates, edits and imports reject empty, unsafe or malformed aliases with `400` rather than silently dropping
  them. Valid Open Library work paths, ISBNs and MusicBrainz IDs are normalized before storage.
- Export returns `409` if a legacy item or alias cannot be restored, for example `catalog//123` or `catalog/123/`.
  No live data is rewritten. Back up the database before repair. Verify the primary ID and aliases against the
  provider, correct them in the item editor where possible, and retry export. If the primary ID cannot be addressed,
  stop the server and have an administrator repair a database copy and verify the restored data before replacing
  the original. Do not guess missing segments or discard aliases.
- Older edits could leave seasons or completed episodes attached to a movie or another item outside series tracking.
  Export returns `409` to prevent a restore from silently discarding that data. Keep a database backup and verify
  the affected item's type and list before repairing it. The failed export leaves the rows intact.
- Full imports preserve `watchedAt` (including `null`) for tracked movies, books and albums. Imported progress
  contributes to the item hash. A current value above the total returns `400` before replacement. Only tracked series
  accept `trackingData` entries and have their completion status reconciled with season and episode data. For legacy
  progress beyond the saved counts, export adds missing seasons or expands counts in the backup only. Import rejects
  watched episodes outside the submitted seasons.
- Full imports and exports allow 200,000 `externalIds` entries across the entire document, including the primary IDs
  and aliases repeated on different lists. Import counts both submitted entries and the projected export after
  normalization, including implied primary IDs and the union of aliases for each copy. It returns `413` before
  replacement if either count exceeds the limit. Export returns `413` if the full set would exceed the limit.
- The request body and the complete UTF-8 JSON export response, including the `data` envelope, must each fit in
  50 MiB. Import checks repeated aliases before writing and measures the actual export before committing. If the
  normalized backup exceeds the limit, the transaction rolls back and returns `413`. Export never truncates data.
- Backups allow at most 10,000 collection items, 1,000 tag configurations, and 10,000 tracking-data properties.
  Each item allows at most 100 genres and 100 tags. Each tracking entry allows at most 50 seasons and 5,000 completed
  episodes, with up to 100 episode titles per season. Episode titles allow 1,024 Unicode code points each, including
  in manual edits. Use an empty string for a skipped title.
- Ordinary writes and backups share per-item array and text limits. Text limits count Unicode code points:
  65,536 for plots; 16,384 for actors; 8,192 for images; 2,048 for `titleLower` (regenerated because lowercasing
  can expand a title); 1,024 for titles and canonical item IDs; 256 for tags, genres and share codes; 128 for
  exported hashes; and 64 for years, rating text, completion timestamps and tag colors.
- Routing limits count UTF-16 code units: 64 for identity sources and providers, 512 for external IDs including
  aliases and legacy IMDb IDs before and after normalization, and 4,673 for percent-encoded tracking-data keys.
  Over-limit imports and exports return `413`, including oversized legacy data. The server does not truncate or
  modify the live collection. Malformed imports return `400`.
- Series episode progress is stored in `series_completed_episodes` and exposed under `/api/v1/collection-items/{externalIdentitySource}/{externalIdentityId}/tracking/completed-episodes`.
- Marking every series episode completed through `PUT /api/v1/collection-items/{externalIdentitySource}/{externalIdentityId}/tracking/actions/mark-completed` accepts `ownerShareCode` to update a shared owner's tracking item. It requires exact `tracking`/`series` update permission and honors selected-item restrictions; omitting the owner targets the authenticated user.
- Exported items always include `externalProvider`, `externalItemId`, `externalIds` (primary + aliases), and an identity-anchored `canonicalItemId`.
- Imported `canonicalItemId` values must match an identity derived from the item (`infer` or `source:id`); unanchored overrides are rejected.
- Import preserves this ID for both the item and its aliases. If an edit removes the identity that supplied the
  canonical ID and no other list uses it, the server chooses a remaining identity. A new IMDb ID can upgrade a single
  existing mapping across lists even when supplied with work or release-group metadata. Separate saved editions
  are not merged. Export reconciles split copies of one primary and gives saved primaries precedence over conflicting
  legacy aliases without modifying the database. If an alias would recreate an IMDb ID or ISBN explicitly assigned
  to another item, the export omits the conflicting alias.
- The same normalized alias must refer to one canonical item across all lists. Conflicting imports return `400`
  before replacing any data.

## External Metadata Providers

The provider seam supports provider-qualified search and external identity item lookup. Search aggregates all configured metadata providers when the `provider` query parameter is omitted, or filters to one known provider name when supplied. Unknown provider names return `400`; known but unconfigured providers return `503`. Providers can advertise direct IMDb ID lookup support for pasted IMDb shortcuts through `GET /api/v1/external-metadata/items?externalIdentitySource=imdb&externalIdentityId=...`. Collection items persist `externalProvider` and `externalItemId` for metadata refreshes, duplicate checks, imports, exports, and tracker copy flows. Existing rows are backfilled as `externalProvider = 'omdb'` and `externalItemId = IMDbId`.

The server talks only to the [metadata provider](./metadata-provider.md) over the normalized HTTP contract. Built-in OMDb, Open Library, and MusicBrainz adapters, endpoint overrides, and `external-metadata.config.json` replacements live in that service. Client and database migrations stay unnecessary only when replacements also keep the built-in identity schemes: IMDb IDs for `omdb`, ISBN-13 for `openlibrary`, and MusicBrainz release MBIDs for `musicbrainz`.

Provider implementations must return canonical provider item IDs and should emit cross-source aliases in `externalIds` (for example `{ source: 'imdb', id: 'tt…' }`). Persistence treats `externalItemId` as the provider's canonical, case-sensitive identifier. Provider names are normalized to lowercase at collection item boundaries. Known provider names live in `EXTERNAL_METADATA_PROVIDER_NAMES`; the database does not hard-check provider name values so a new provider only needs a shared name entry, factory registration, and adapter.

### Duplicate checks

`GET /api/v1/collection-items/exists` accepts `externalIdentitySource`, `externalIdentityId`, optional `listType`
and `ownerShareCode`, and an optional JSON-encoded `externalIds` query parameter. For long identities or multiple
aliases, use the read-only `POST` on the same path. Send all fields in the body, with `externalIds` as an array:

```json
{
  "externalIdentitySource": "omdb",
  "externalIdentityId": "catalog/123",
  "externalIds": [{ "source": "imdb", "id": "tt0000001" }],
  "listType": "library"
}
```

Both operations require authentication and the same read permissions. They return `{ data: { exists, hash? } }`
and support up to 6,000 aliases. The JSON body limit is 1 MiB. GET requests must also fit the proxy and server
request-line limits.

Duplicate checks use local `canonicalItemId` and `external_item_identities` mappings, not external services or fuzzy
title matching. An exact provider and item ID takes priority. Otherwise both lookups check the same canonical
candidates as creation in the selected list, so new IMDb evidence cannot hide a saved alias. Aliases belong to the
account, not to one list. Stronger identity evidence can upgrade one saved canonical ID, but creating, editing or
copying an item that would join two existing canonical IDs returns `409`. Bulk copies skip these conflicts.

Ratings are normalized into `collection_item_external_ratings` rows for IMDb, Rotten Tomatoes, and Metacritic. Providers with different rating sources can still expose them in metadata responses, but only those normalized sources are persisted and displayed today.

`IMDbId` remains in the public collection model as a legacy compatibility identifier. Collection writes, duplicate
checks, ranked matches, imports and item routes support provider IDs and aliases up to 512 UTF-16 code units long.
Compound IDs such as `catalog/123` must be encoded as one path parameter. Normalized IDs may not contain
empty, `.` or `..` segments, backslashes, control characters or unpaired surrogates.
Invalid ISBNs and Open Library lookup IDs return `400` before canonical resolution. Bulk text import remains
IMDb-specific for now:

1. Bulk text import: `POST /api/v1/collection-items/imports` extracts IMDb IDs and imports through the first configured provider that supports direct IMDb lookup.

## Important Paths

- [Entrypoint](../apps/server/src/bootstrap.ts)
- [Server startup](../apps/server/src/core/main.ts)
- [API registration](../apps/server/src/apis/index.ts)
- [Development environment bootstrap](../apps/server/scripts/create-dev-env.js)

## Build And Checks

```powershell
npm start
npm run build:server
npm run test
npm run lint:check
npm run typecheck
npm run typecheck:spec
npm run format:check
```

## Related Documentation

- [Server API reference](../apps/server/public/server-api.yaml) — also served interactively at `/api/docs` when the server is running
- [Docker deployment](./docker.md)
