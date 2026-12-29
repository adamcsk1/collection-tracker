# Collection Tracker Project Instructions

Collection Tracker is a self-hosted media catalog application for managing personal movie, series, book, and music collections. It is built as a TypeScript workspace with Angular frontends, a Fastify backend using SQLite persistence, and a native Android WebView wrapper. Nx core is used for task orchestration, affected project selection, caching, and explicit project metadata; Angular, Playwright, Vitest, ESLint, and server builds run through direct CLI commands.

AI search is powered by Ollama. Local development and Docker Compose read Ollama settings from `ollama.config.json` in the active data folder. Docker Compose does not run Ollama. The default config uses host `http://127.0.0.1:11434`, model `qwen2.5:14b`, embedding model `mxbai-embed-large`, `batchSize: 16`, `parallelRequests: 2`, and `semanticCandidateLimit: 120`. Configured generate `options` are merged over `DEFAULT_OLLAMA_OPTIONS` of `{ "temperature": 0, "top_k": 20, "num_thread": 16, "num_ctx": 16384 }`. Optional root-level `keep_alive` is passed to Ollama generate and embed requests only when present in the config file. Status intents (unfinished/completed/favorite) use derived item fields and may skip the language model for pure status queries. Unfinished/completed pre-filters apply only on tracking; favorite applies on all lists. Pure status short-circuits do not require Ollama to be up.

OMDb, Open Library, and MusicBrainz adapters run in `apps/metadata-provider`. The server reaches that service through `METADATA_SERVICE_URL` (local default `http://127.0.0.1:3002`) and never calls those upstream APIs itself. OMDb requests use `DEFAULT_OMDB_API_URL` (`https://www.omdbapi.com/`) and time out after 10 seconds. The metadata-provider data-folder `.env` can override the endpoint with `OMDB_API_URL`; missing and empty values use the constant default.

Book metadata requests use Open Library without an API key. `OPENLIBRARY_API_URL` can override `DEFAULT_OPENLIBRARY_API_URL` (`https://openlibrary.org/`). Book discovery uses Open Library work IDs (`OL…W`), with legacy normalized ISBN-13 lookup retained. Book items use `content_type = 'book'` and `list_type = 'books'`. Work metadata supplements edition details; official API requests are paced at one per second.

Music metadata requests use MusicBrainz and Cover Art Archive without an API key. `MUSICBRAINZ_API_URL` can override `DEFAULT_MUSICBRAINZ_API_URL` (`https://musicbrainz.org/ws/2/`); `COVERARTARCHIVE_API_URL` can override `DEFAULT_COVER_ART_ARCHIVE_URL` (`https://coverartarchive.org/`). Album discovery uses `release-group:<MBID>` identities and includes EPs/singles. Legacy bare release MBIDs remain supported. Album items use `content_type = 'album'` and `list_type = 'music'`. Verified ISBN/release relationships are retained as aliases; existing editions are never bulk migrated or automatically merged. See `docs/metadata-provider.md` for discovery behavior and the planned provider coverage benchmark.

The optional metadata-provider `external-metadata.config.json` can replace the `omdb`, `openlibrary`, or `musicbrainz` adapter slot with a service implementing the normalized HTTP contract documented in `docs/external-metadata-provider-contract.md`. Unconfigured slots keep their built-in adapters. Custom header values are referenced by environment-variable name and read from the metadata-provider `.env`; malformed replacement configuration stops metadata-provider startup. Local `npm start` shares `.data` between server and metadata-provider. Docker Compose mounts provider config at `./.metadata`.

Server startup requires non-empty `JWT_SECRET` and `COOKIE_SECRET` values and an explicitly configured `SALT`. Docker creates persistent random values when `/data/.env` is missing and never replaces an existing file. `SALT` participates in persisted hashes and must not be changed after data is created; an explicit empty value is supported only to preserve legacy deployments that previously ran without a configured salt.

Rate limiting defaults to `120` requests per IP per minute globally, `10` for sign-in and sign-up through `AUTH_RATE_LIMIT`, `60` for session refresh through `REFRESH_RATE_LIMIT`, `60` for public and authenticated health through `HEALTH_RATE_LIMIT`, and `240` for image proxy and public background-image list requests through `IMAGE_RATE_LIMIT`. A refresh `429` preserves browser login state so a later request can retry. Reverse-proxy deployments must configure `TRUSTED_PROXY_CIDRS` so unrelated clients do not share one rate-limit identity.

The API base remains `/api/v1`, but the old endpoint paths were replaced without compatibility aliases. Canonical endpoint families are `/auth`, `/users/me`, `/collection-items`, `/external-metadata`, `/images`, and `/ai`; public `/health` returns aggregate status and authenticated `/users/me/health` returns diagnostics. Public `GET /images/background` returns cached poster source URLs from data-folder `background.config.json` (IMDb IDs, ISBNs, MusicBrainz release MBIDs; create-if-missing). After startup the server resolves missing poster URLs through the corresponding configured metadata provider, writes them to `posters` in that config, and caches missing images. Restart uses saved `posters` and does not call metadata providers again for unchanged IDs. Unauthenticated `/images/proxy` serves only that allowlist from cache. All JSON success responses use `{ data }`. Cursor pages use `{ data: [], page: { limit, hasMore, nextCursor } }`; successful `204` responses and binary responses are not enveloped. All JSON errors use RFC 9457 `application/problem+json` responses.

Collection pages use signed cursor pagination with a maximum limit of `100` and no exact total. Normal collection queries use SQLite keyset pagination ordered by `createdAt` or `alphabet` plus item `id`. Cursor tokens are HMAC-signed and bound to the viewer, filters, ordering, and matched identities. Matched AI results preserve in-memory rank order and store the last visible rank and item ID as the signed keyset boundary because rank is not a database sort key.

Keep `GET /collection-items` (`searchItems`) and read-only `POST /collection-items/search` (`searchItemsByFilters`)
in sync, including permissions, validation and signed cursors. The browser and MCP switch to POST above 8,000
encoded URL characters. Use a flat JSON body up to 1 MiB with literal tag and genre arrays; `listFormat` is GET-only.
Test pagination across both methods whenever search changes.

Use the read-only `POST /collection-items/exists` (`itemExistsByIdentities`) for duplicate checks with aliases.
It accepts a JSON array in `externalIds` and shares validation, owner scope and hash resolution with `GET /collection-items/exists`
(`itemExists`). Keep long alias lists out of the request line. Image and rating refreshes snapshot original row IDs
and versions before loading batches; never page through a changing collection by offset.

Statistics separates personal My year activity from readable Collection composition, using HTML/CSS bars without Chart.js.
`GET /collection-items/activity` aggregates optional planned years, saved completion dates and live progress. Collection
search supports signed activity-year/status/month filters; personal activity excludes other owners. Planned years are
optional per-list item metadata, retained by export/import. Current progress is not historical. See `docs/statistics.md`.

## Docker Deployment Environment Variables

Photo batch import uses optional `ollama-vision.config.json` in the active server data folder, separate from text-search
Ollama configuration. The example is `apps/server/scripts/ollama-vision.config.json`; it is copied manually to opt in.
Authenticated `/api/v1/ai/vision/availability` reports independent model readiness and
`POST /api/v1/ai/vision/recognize` recognizes one photo for one fixed media type. Photos are transient, limited to 10 MiB
and 50 megapixels, decoded and sanitized with Sharp. One inference runs at a time with a 180-second timeout. The client
reviews existing metadata-provider matches and creates items through the normal collection API. See `docs/photo-import.md`.

| Variable               | Default                         | Description                                                                                                        |
| ---------------------- | ------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `BASE_PATH`            | _(empty)_                       | URL subpath prefix (e.g. `/collection-tracker`). When set, all apps and the API are served under this path.        |
| `HEALTH_CHECK_URL`     | `http://127.0.0.1:3001/`        | URL the server uses to verify nginx frontend status. Override when `BASE_PATH` changes the reachable root path.    |
| `HEALTH_RATE_LIMIT`    | `60`                            | Public health and authenticated health-diagnostics requests allowed per client IP per minute.                      |
| `IMAGE_RATE_LIMIT`     | `240`                           | Image proxy and public background-image list requests allowed per client IP per minute.                            |
| `TRUSTED_PROXY_CIDRS`  | _(empty)_                       | Comma-separated outer reverse-proxy IPs/CIDRs allowed to supply the original client address.                       |
| `APP_PORT`             | `3001`                          | Host port mapped to the container's nginx listener.                                                                |
| `APP_UID`              | `1000`                          | Runtime user ID used for writable Docker files. Set to `$(id -u)` on Linux hosts so `./.data` remains accessible.  |
| `APP_GID`              | `1000`                          | Runtime group ID used for writable Docker files. Set to `$(id -g)` on Linux hosts so `./.data` remains accessible. |
| `METADATA_SERVICE_URL` | `http://metadata-provider:3002` | App-container URL for the private metadata provider service. Not published to the host.                            |

## Apps

| App                      | Purpose                                                       |
| ------------------------ | ------------------------------------------------------------- |
| `apps/client`            | Main collection management UI                                 |
| `apps/health`            | Server health status dashboard                                |
| `apps/login`             | Authentication UI (sign-in / sign-up)                         |
| `apps/server`            | Fastify REST API                                              |
| `apps/mcp`               | Local stdio MCP server for the Collection Tracker REST API    |
| `apps/metadata-provider` | Built-in and replacement external metadata adapters           |
| `apps/dev-proxy`         | Local dev gateway serving everything through `localhost:4200` |
| `apps/collection-e2e`    | Playwright E2E tests                                          |

## Standalone Projects

| Project   | Purpose                                               |
| --------- | ----------------------------------------------------- |
| `android` | Native Android WebView wrapper for deployed instances |

## Shared Libraries

| Library           | Purpose                                          |
| ----------------- | ------------------------------------------------ |
| `libs/components` | Standalone Angular UI components                 |
| `libs/services`   | Angular services and signal stores               |
| `libs/shared`     | Models, constants, styles, animations, utilities |
| `libs/node`       | Node-only shared runtime for server apps         |
| `libs/public`     | Static assets and PWA metadata                   |

## TypeScript Path Aliases

```text
@client/*     -> apps/client/src/app/*
@health/*     -> apps/health/src/app/*
@login/*      -> apps/login/src/app/*
@metadata-provider/* -> apps/metadata-provider/src/*
@server/*     -> apps/server/src/*
@components/* -> libs/components/src/lib/*
@node/*       -> libs/node/src/lib/*
@services/*   -> libs/services/src/lib/*
@shared/*     -> libs/shared/src/lib/*
@public/*     -> libs/public/src/lib/*
```

Cross-project imports must use a declared `@alias/*` path. Relative imports are acceptable within the same app or library.

## Commands

```bash
npm start               # Start all services in dev
npm run build           # Production build
npm run build:mcp       # Bundle the standalone stdio server
npm run nx -- run mcp:test  # Build and exercise every MCP tool against a disposable API
npm run lint:check      # ESLint check, including CSS via @eslint/css
npm run lint            # ESLint fix
npm run typecheck       # TypeScript check
npm run format:check    # Prettier check
npm run test            # Unit tests with Vitest
npm run test:affected   # Test projects affected by local changes
npm run test:docker-lifecycle  # Docker first-start, restart, auth, and persistence integration test
npm run playwright:chrome  # Playwright E2E tests
cd android && ./gradlew testDebugUnitTest  # Android JVM unit tests
cd android && ./gradlew assembleDebug      # Android debug APK build
```

## Dev URLs

- Gateway: `http://localhost:4200/`
- Client: `http://localhost:4200/client/`
- Health: `http://localhost:4200/health/`
- Login: `http://localhost:4200/login/`
- API: `http://localhost:4200/api/v1/`
- MCP: clients launch `node dist/apps/mcp/bootstrap.cjs` over stdio. `CT_API_URL` defaults to the development API.

## Working In This Codebase

Always read the relevant source files before making changes. Do not suggest or apply modifications based on assumptions.
Check affected callers and workspace boundaries before editing.
Before finishing code changes, run `npm run typecheck`, `npm run lint:check`, and `npm run test`.

When adding or removing apps, libraries, routes, build scripts, or runtime requirements, keep all of the following in sync:

- `.opencode/project-instructions.md` - Apps table, path aliases, dev URLs, and project conventions
- `README.md` - Workspace section and quick start URLs
- `docs/README.md` - Documentation index
- The relevant page in `docs/` - create one if the app or library has none yet

## REST API and MCP parity

Every REST API addition, removal, rename, or change to requests, responses, authentication, or side effects must keep
`apps/server/public/server-api.yaml` and MCP in sync in the same change. The build generates one tool per unique
`operationId`; renaming one is a breaking MCP change. Check tool schemas, HTTP mapping, credential handling, and
read-only/destructive annotations. Update the real stdio cases in `apps/server/test/mcp-contract.spec.ts` and related
documentation. Follow the [API change checklist](../docs/mcp.md#keeping-mcp-in-sync-with-the-rest-api) and run
`npm run nx -- run mcp:test` and `npm run test` before merging.

Use distinct routes and tools for narrower destructive actions. Older servers may ignore new query parameters.
Cover mixed versions in the stdio tests and never fall back to a broader delete.
For incompatible write semantics, update `WRITE_CONTRACT_VERSION`, the health header and OpenAPI media types together.
Test both an incompatible health probe and a write that reaches an older backend after a successful probe.

Write contract v4 uses `completeSeries=true` on `addTrackingItemByExternalId` to complete a library series in
the same request. Never follow a copy with an unguarded completion. During metadata fetches, preserve season-only
edits but reject individual completion or skip bulk completion after any intervening progress change or clear.
Individual completion undo, manual season changes and completed-episode replacement require the reviewed tracker's
`hash`. Use the `item.hash` returned with season and progress reads. Chain successful
response hashes and stop on `409` until the user reviews current data. Do not retry stale drafts with a fresh hash.

## Testing

Tests use Vitest and live next to the source file: `foo.ts` to `foo.spec.ts`.

Android JVM unit tests live under `android/app/src/test/kotlin` and run with `./gradlew testDebugUnitTest` from the `android` directory. Android Gradle commands require Java 17 or newer.
The Android project uses AGP 9+, which provides Kotlin support directly; do not add `org.jetbrains.kotlin.android` unless the Android Gradle plugin version requires it.

When changing a source file, update its spec file when behavior, dependencies, imports, branches, or assertions change. Add cases for new code paths. Run `npm run test` before committing; all tests must pass.

When tests fail, diagnose the root cause first. If the failure exposes a bug in production code, fix production code. Only update the test when production code is correct and the test is genuinely out of date.

Patterns by type:

- Utilities: plain `describe`/`it`, import directly, assert outputs.
- Angular components: `TestBed.configureTestingModule`, `provideStore(...)` for signal stores, `vi.useFakeTimers()` where timers are involved.
- Server APIs: use shared test helpers from `apps/server/test/mocks/`, including `buildApp`, `mockResponse`, and `getDatabase()` when seeding or asserting database state.
- Android: keep pure Kotlin helper logic separate from Activity/WebView framework code when practical so it can be tested without Android framework mocks.

Always follow the existing test style in the file being tested.

## E2E Tests

E2E tests live in `apps/collection-e2e/src/` and run against the Docker test container on port `2999`. The `.opencode/agents/testing.md` agent file contains the full Playwright conventions.

Install both browsers with `npx playwright install chromium firefox`. CI installs each browser with `--with-deps`.
See `docs/collection-e2e.md`.

## Release Publication

The CI → Docker GHCR → Release chain publishes the current default-branch commit as a rolling `snapshot` prerelease, never stable Latest. Matching `vX.Y.Z` tags also publish stable releases. Both channels require all seven CI workflows and both Docker image pushes. Docker GHCR embeds the actual build SHA in its run name because nested `workflow_run` context SHAs may differ from the checked-out source. Release checks out and publishes that explicit SHA.

`npm run release -- --snapshot` names artifacts and About metadata with `X.Y.Z-snapshot.<12-character SHA>` and skips automatic version tagging. Both channels use the same Android signing secrets. The publisher verifies checksums, stages assets, rechecks the branch tip, skips duplicate publication, and rolls back failed snapshot replacement. Release runs share non-cancelling concurrency. See `docs/release.md` for recovery instructions.

Android automatic update checks are native, opt-in (default off), and launch-only with a 24-hour attempt throttle; enabling or changing channel checks immediately. Manual Check updates bypasses opt-out, throttle, and skipped/dismissed builds without enabling automatic checks. The native App settings bar appears only on URL configuration; the WebView bridge exposes `showSettings()` to open the same dialog. No background workers or notifications are used. Packaging embeds channel, version, commit, commit timestamp, and a Unix-time/two-second APK versionCode, and publishes matching checksummed `android-update.json` plus a release-note metadata comment. Snapshot ordering uses source commit time and exact identity rather than the rolling tag. See `docs/android.md` for cache and skip behavior.

## Commit Conventions

Format: `type(scope): short imperative summary`.

- Use imperative mood.
- Lowercase after the colon.
- No trailing period.
- Keep the summary at or under 72 characters.
- Body explains why, not what.

Types: `feat`, `fix`, `refactor`, `test`, `chore`, `docs`, `style`, `perf`.

Scopes: `client`, `server`, `login`, `health`, `e2e`, `components`, `services`, `shared`, `node`, `public`, `dev-proxy`, `tsconfig`, `build`, `ai`, `git`, `vscode`, `hooks`, `i18n`.

## Code Conventions

- Angular code uses standalone components and directives with explicit selectors. Do not add NgModules.
- App component selectors use `ct-*`.
- Shared library component selectors use `libc-*`.
- Use the selector as the tag in templates.
- State uses signal stores from `ngx-simple-signal-store`, not traditional services or subjects.
- Prettier uses 120 character line width and single quotes.
- ESLint uses flat config and includes CSS through `@eslint/css`.
- CSS should use CSS nesting for related selectors, pseudo-classes, and component-local child selectors instead of repeating full selector chains.
- Husky runs lint and format checks on commit.
- Parameter names must be descriptive. Do not use single-letter or abbreviated names except `a`/`b` in sort comparators and `arg`/`args`/`argv` in CLI argument handling.
- Keep interfaces and type aliases in dedicated `*-model.ts` files, constants in dedicated `*-const.ts` files, and reusable runtime helpers in utility files rather than combining them. Exception: signal-store state interfaces and store-only type aliases stay in the matching `*-store.ts` file.
- Each server route `*-api.ts` registrar must register exactly one HTTP operation. Different methods on the same path use separate files; plugin registrars such as `docs-api.ts` are exempt.
- User-visible template text should use `NgxSignalTranslateService.translate()` from computed signals on a
  protected `translations` property. Keep the injected service private.
- Add new user-visible strings to the relevant app's `public/i18n/en.json` and run `npm run sort-i18n`.
- New interactive and landmark elements should include stable `data-test-id` attributes for Playwright.

## Architecture Constraints

- User profiles and sanitized 256px WebP avatars are persisted in SQLite. Profile operations use `/users/me/profile`
  and `/users/me/avatar`; `/users/{shareCode}/avatar` requires authentication and self-access or an existing sharing
  relationship. Avatar uploads accept JPEG/PNG/WebP up to 5 MiB and 25 megapixels. See `docs/user-profiles.md`.
- Database changes stay server-side. Use the existing SQLite database layer, repository modules, and migrations for schema changes.
- Shared code belongs in `libs/`.
- Android wrapper code belongs in `android/`; do not couple it to web app internals or server internals.
- Apps must not import from other apps.
- Cross-project imports must use declared path aliases.
- Prefer small direct changes over speculative abstractions.

## TypeScript Error Policy

- Never suppress errors with `ignoreDeprecations`, `@ts-ignore`, `@ts-expect-error`, or path-alias hacks.
- `tsconfig.json` must not use `baseUrl`.
- All `paths` values use explicit `./` prefixes.
- All imports must use a declared `@alias/*` path or a relative path.
- Server spec imports in `apps/server/src/apis/*.spec.ts` use relative paths `../../test/mocks/build-app-mock` and `../../test/mocks/response-mock`.
