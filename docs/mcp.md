# Collection Tracker MCP server

The Model Context Protocol (MCP) server runs locally over standard input and output. It exposes all 79 operations in
the [REST API](../apps/server/public/server-api.yaml) as tools, including sharing, imports, AI, and account deletion.
Each tool has the same name as its OpenAPI `operationId`. The process calls a running Tracker instance over HTTP(S);
Tracker enforces the account's permissions and rate limits.

## Connect a client

1. Use Node.js `26.12.1`. From the workspace root, run `npm ci` and `npm run build:mcp`. The resulting
   `dist/apps/mcp/bootstrap.cjs` includes the SDK and the API contract. You can copy that single file to the client machine.
2. In Tracker, open **Settings > Access tokens** and create a dedicated access token. Save its value alone, without
   `Bearer `, in a private file outside the repository. Keep the token out of prompts and client configuration.
3. Configure the MCP client to launch `node` directly. Use absolute paths; npm and Nx print build output that would
   interfere with the stdio protocol. For clients that use `mcpServers`, a configuration looks like this:

```json
{
  "mcpServers": {
    "collection-tracker": {
      "command": "node",
      "args": ["C:/tools/collection-tracker/bootstrap.cjs"],
      "env": {
        "CT_API_URL": "http://localhost:4200/api/v1",
        "CT_ACCESS_TOKEN_FILE": "C:/private/tracker/access.token"
      }
    }
  }
}
```

4. Start Tracker (`npm start` for local development), then connect the client. Call `getHealth` with `{}` to check
   connectivity and `getUserProfile` with `{}` to check the account. Each client process has its own session.

## Configuration and credentials

| Environment variable   | Purpose                                                                                                                                                                                                |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `CT_API_URL`           | Full API base, default `http://localhost:4200/api/v1`. Use `http://localhost:3001/api/v1` for the default Docker port or `https://tracker.example.org/collection-tracker/api/v1` for a remote subpath. |
| `CT_ACCESS_TOKEN_FILE` | File containing a Tracker access token. The server reads it for authenticated requests and `proxyImage`. Public tools such as `getHealth` work without it.                                             |
| `CT_USER_TOKEN_FILE`   | File containing the long-lived **user** token. Only `signIn` needs this file.                                                                                                                          |
| `CT_SECRET_DIR`        | Existing private directory for credentials issued by `signUp`, `changeUserToken`, and `createAccessToken`. These calls require a writable destination before sending the request.                      |

Use HTTPS for remote instances. The URL must end in `/api/v1` with an optional trailing slash and contain no credentials,
query, or fragment. Redirects are rejected. Restrict access to token files and the output directory to the account running
the client. On Unix, the directory must be owned by that account with no group or other permissions (normally `0700`);
new token files use `0600`. On Windows, restrict the directory's inherited permissions before use.

For cookie authentication, call `signIn` with `{"body":{"username":"reader"}}`. The server reads the user token locally
and keeps signed cookies in memory. Legacy space-separated user tokens work when saved on one line. Signing in replaces
bearer authentication for that process. Use `refreshAccessToken` with
`{}` to refresh the session explicitly. `logout` revokes the active token, including a bearer token when used directly.
After logout, sign in again or restart with a valid access token.

Token issuance returns `data.tokenFile`, a unique filename relative to `CT_SECRET_DIR`, instead of the secret. Existing
files are never overwritten. After sign-up or rotation, point `CT_USER_TOKEN_FILE` at the saved file and restart the
client to use it for sign-in. **Rotation revokes all previous access and refresh tokens.** It normally starts a new
cookie session. If either cookie is missing, the tool reports an error with `data.tokenFile`. Sign in with the saved
token; do not rotate again. Use `createAccessToken` for a separate bearer credential. `listAccessTokens` returns hashes
for `deleteAccessToken`.

Before issuing a token, the MCP server writes and flushes a reservation in `CT_SECRET_DIR`. If this fails, it sends
no request. If Tracker already issued a token but the final save failed, **keep the MCP process running**. Restore
free space or write access, then repeat the same tool call with the original arguments in that process. This retries
only the local save, not the HTTP request. Other token issuance and session changes are blocked until the save succeeds.
The pending token exists only in memory and is lost if the process exits.

## Calling tools

Pass path and query parameters as top-level arguments. Put a JSON request payload under `body`, including the array
for `updateTagManagement`. The tool schemas list the required fields, types, enum values, and limits.
Omit an optional owner code to use your own account. Supply a single nonblank code to select another owner.
Blank or repeated owner codes and invalid or repeated list scopes return `400` over HTTP. An unknown code returns
`404`. MCP rejects malformed arguments before sending the request.

```json
{
  "name": "searchItems",
  "arguments": { "listType": "library", "genres": ["Drama"], "favorite": true, "limit": 10 }
}
```

- JSON results include `status`, `data`, and, for cursor pages, `page` in `structuredContent` and text. Pass
  `page.nextCursor` back as `cursor` with the same filters and order. For `getMatchedItems`, keep the same ranked
  identities and pass `body.cursor`. The maximum page size is 100. Cursors can be up to 9,216 characters long
  for alphabetical pages. Search, suggestions, tag and genre filters, and statistics use Unicode lowercasing.
- `searchItems` automatically uses [JSON search](./server.md#collection-search) when the encoded URL exceeds
  8,000 characters, even if only a later page needs it. Keep passing the same top-level arguments. To request
  JSON directly, call `searchItemsByFilters` with `{"body":{"genres":["Drama, Film"],"limit":10}}`.
  Put `cursor` and all filters directly under `body`, without `listFormat`. Both tools are read-only and accept
  each other's cursors. The JSON body limit is 1 MiB.
- `itemExists` accepts `externalIdentitySource` and `externalIdentityId`. Its optional `externalIds` argument
  is a JSON-encoded string. For long IDs or multiple aliases, prefer `itemExistsByIdentities` with the same fields
  under `body` and `externalIds` as an array. Both are read-only. MCP automatically sends `itemExists` alias
  lookups as JSON POST when the encoded URL exceeds 8,000 characters. See [duplicate checks](./server.md#duplicate-checks)
  for request limits. Use the returned `hash` in `changeItemByExternalId`'s body or as a top-level argument to
  `deleteItemByExternalId`. Preserve the exact `listType` and `ownerShareCode` for shared items. On `409`, reread the
  current item before deciding whether to apply the change. IDs must fit 512 UTF-16 code units before and after
  normalization, including implied IMDb aliases. Pass compound collection IDs such as `catalog/123` as plain strings.
  MCP encodes each as one path parameter. Automatic metadata lookup still requires a valid
  [provider ID](./external-metadata-provider-contract.md). Normalized
  IDs and aliases cannot contain empty segments, `.` or `..` segments, backslashes or control characters.
  Invalid ISBNs and Open Library IDs return `400` on lookup. Creates, edits and imports reject the entire item
  for an empty, unsafe or malformed alias, including invalid MusicBrainz IDs. Exact provider and ID matches take priority over aliases.
  Both lookups check all canonical candidates in the selected list, even if a new IMDb ID could upgrade a saved alias.
  Creating, editing or copying an item returns `409` if its primary ID or aliases match multiple saved canonical
  IDs across the destination account's lists. This includes older items with the same primary ID but different mappings.
- A tracking `hash` identifies the saved row, its content and its progress. Even one episode, a season edit, a
  completion change or an identical replacement can invalidate it. Changing a shared canonical ID or adding an
  alias also invalidates hashes on other list copies in the same account. Reread trackers after upgrading or importing.
- `getTrackingSeasonsByExternalId` and `getTrackingCompletedEpisodesByExternalId` return `data.item.hash` alongside
  the saved data. When editing both, start with matching hashes. Pass that hash as `body.hash` to
  `updateTrackingSeasonsByExternalId` or `updateTrackingCompletedEpisodesByExternalId`, or as a top-level `hash`
  to `deleteTrackingSeasonsByExternalId`. Each successful call returns the hash for the next edit. On `409`,
  reread the affected data and review the differences before resubmitting. Never retry a stale delete automatically.
- `refreshImages` and `refreshExternalRatings` select their targets once. Each original item counts once in
  `checked`. Later insertions and imported replacements are excluded. Pending updates skipped because an item
  was edited, removed or replaced, or because you lost update permission, count toward `errors`, not `fixed`.
- `createItem` and `changeItemByExternalId` accept `year` as a number, a string (including a year range), or `null`.
  Tracker returns numeric years as strings. Use the exported string or `null` for full imports. On a tracking edit,
  omitting `progressCurrent` or `progressTotal` keeps that field's saved value. Use `null` to clear it. A current
  value above the resulting total returns `400`. Unchanged progress preserves manual book or album completion.
  Converting a tracked series with saved seasons or episodes to another media type returns `409`.
  Item writes and backups share [field limits](./server.md#import-and-export), including 1,024 Unicode code points
  per title and 100 tags and 100 genres per item.
- `addTrackingItemByExternalId` moves your own `up-next` item. With another user's `ownerShareCode`, it copies
  only a readable item and leaves the original in place. A matching alias uses your existing tracker and keeps its
  progress. A different media type or multiple matching items across your lists return `409` without changing either list.
  Creating a tracker from an oversized or invalid legacy item also returns `409`; bulk completion skips that copy.
  To copy a library series as completed, pass `completeSeries: true` in the same call. For a shared library,
  `ownerShareCode` identifies the source, not the tracker. Only your tracker is completed. Do not issue a second
  completion call: it could target a replacement. If no seasons are available (`400`) or progress changed (`409`),
  the copy may already exist. Read your tracker before deciding what to do next.
  By default, adding a series again preserves its seasons and progress. Saving or clearing seasons during initialization takes precedence over delayed metadata,
  even when the list was already empty. Use `refreshTrackingSeasonsByExternalId` to
  request new metadata. Both refresh and `markAllTrackingCompletedByExternalId` recheck the target after fetching
  metadata. They return `403` if update permission was revoked or `404` if the series was removed, replaced or given
  a different primary identity. Refresh returns `409` if seasons, progress or completion changed during the fetch.
  Missing, failed, empty or partial provider results and reductions in saved episode counts return `502`.
  Neither error overwrites saved data. Reread the tracker before retrying. On success, use the returned
  `completedEpisodes` with the refreshed `seasons` and `item.hash`. Earlier progress may be stale.
- `searchItems`, `searchItemsByFilters`, `getMatchedItems`, and `getStatistics` recognize a shared item's tracking status when exactly
  one of your trackers matches by canonical ID, external ID, or alias and has the same media type. On a shared
  library, book, or music list, `createItem` and `changeItemByExternalId` also return your own `watched` status.
  For series, the `watched` filter checks whether you track the series, not whether you completed it.
- Pass one string per tag or genre to `searchItems`. For example, `{"tags":["#red,blue"]}` searches for one
  tag containing a comma. MCP sets `listFormat=repeated` for GET only. `getStatistics` combines case variants by
  default. Use `exactTags: true` to see each spelling before configuring or renaming a tag.
- To undo completion directly in Tracking, use `deleteCompletedTrackingItemByExternalId` with the tracker's current
  top-level `hash` from `itemExists` with `listType: "tracking"`. This removes a completed
  movie but leaves an unfinished movie in place. Books and albums keep their progress. To delete a tracker directly,
  use `deleteItemByExternalId` with `listType: "tracking"` and its current `hash`. Both completion-delete tools
  reject series with `400`. To clear series progress, use `updateTrackingCompletedEpisodesByExternalId` with
  `body.completedEpisodes: []` and the reviewed `body.hash`.
- When acting from a library, books or music item, use `deleteCompletedTrackingItemFromSource` to undo completion
  or `deleteTrackingItemFromSource` to remove the tracker. Both require the **tracker's** exact primary
  `externalIdentitySource` and `externalIdentityId`, plus the **source item's** `sourceExternalProvider` and
  `sourceExternalItemId`. Include `sourceOwnerShareCode` for a shared source. Both require the tracker's current
  top-level `hash`. Tracker rechecks read access and returns `409` if the source matches different saved identities
  across your lists, including an IMDb ID claimed by another item.
- A `204` returns only `status`. `getUserAvatar` and `proxyImage` return MCP image content with base64 data and the
  lowercase media type without parameters. For uploads, pass `body.imageBase64` (5 MiB decoded for avatars, 10 MiB for photos).
- `importUserExport` **replaces** the user's collection, settings, tags, and tracking data. Pass the `data` from
  `getUserExport` as `body`. Keep `collectionItems` in newest-first order to preserve relative ordering.
  Existing individual shares follow only items with the same list, media type, provider
  and external ID. Recipients lose a default owner if they lose Add permission for that scope. Movies, books and
  albums keep their completion dates or unfinished status. Progress above the total, unsafe normalized IDs and aliases
  assigned to different canonical items across lists return `400` before replacement. Keep each `canonicalItemId`
  tied to the item's primary ID or one of its aliases. Import preserves these mappings together. Export reconciles
  copies of the same primary without changing the live account. It drops legacy aliases that conflict with another
  primary or would recreate an IMDb ID or ISBN assigned to a different item. Import and export count `externalIds`
  across all items, including repeated copies. Import checks the 200,000-entry limit both on the submitted backup
  and after including implied primary IDs and all aliases shared by each list copy. The request and the normalized
  UTF-8 export (including the `data` envelope and generated fields) must each fit in 50 MiB. Exceeding a limit
  returns `413` without replacing saved data. The server regenerates `titleLower` and allows for Unicode expansion.
  Only tracked series accept `trackingData`. Keep the exported percent-encoded keys intact. Export repairs missing
  or undersized seasons in the backup only, preserving every watched episode. It returns `413` for oversized
  legacy fields or `409` for [unrestorable legacy data](./server.md#import-and-export), including seasons or
  episodes attached to anything other than a tracked series. The live data remains intact.
  Older version 11 exports and `updateUserSettings` requests that omit
  `music` from feature preferences default it to `true`. `importCollectionItemsByImdbId` adds missing entries from
  `body.source`.
- `updateTagManagement` **replaces all tag configurations**. Read `getTagManagement` first and include every
  configuration you want to keep. An empty array clears them. Fractional weights are valid; duplicate names fail
  without saving any changes. Item tags are unaffected. Updates and imports allow up to 1,000 configurations,
  256 Unicode code points per tag and 64 per color.
- `markAllMoviesAsCompleted` completes existing unfinished movies in place and adds missing ones from the selected
  library. When matching library items to trackers, bulk completion and undo skip IDs and aliases that match
  different saved identities across your lists. Undo removes completed movie trackers but keeps book and album
  progress. `deleteAllCompletedMovies` keeps unfinished movies.
- Without `ownerShareCode`, `markAllSeriesAsCompleted` and `markAllSeriesAsUncompleted` affect **every series you
  track**, even those outside your library. With a code, they affect only unique matches for readable series in
  that library. Completion counts new copies before fetching metadata and skips replacement trackers. A concurrent
  season-only edit takes precedence over provider metadata. An episode edit, completion change or explicit clear
  during the fetch makes individual completion return `409` and bulk completion skip that tracker. This applies
  even if progress ends up empty again. Both
  `markAllSeriesAsCompleted` and `markAllTrackingCompletedByExternalId` preserve the hash and date of an already
  completed series. A missing completion date is repaired and counts as a change. Undo clears episode progress
  and completion dates but keeps the series and seasons. It cancels pending completion and changes the hash
  even on an empty tracker, which does not contribute to `changedCount`.
  Moving or deleting the last individually shared item removes the recipient's default owner for that scope.
  `deleteTrackingSeasonsByExternalId` removes all seasons, completed episodes and the completion date, but keeps
  the series in tracking. `updateTrackingSeasonsByExternalId` discards progress for episodes outside the new
  seasons. A provider refresh cannot remove saved seasons or episodes. Use JSON integers for season numbers,
  episode counts and episode numbers. In manual edits and imports, each episode
  title can contain up to 1,024 Unicode code points. Use `["", "Finale"]` to name only the second episode.
- If saved progress already exceeds season counts, `markAllSeriesAsCompleted` skips that tracker. Individual
  completion and episode replacement (even an empty list) return `409`. Read the watched episodes and use
  `updateTrackingSeasonsByExternalId` to cover all of them before changing progress.
- Call `deleteAllTrackedSeries` with `{}` to remove only tracked series and their episodes.
  **`deleteAllTrackingItems` deletes all your trackers**, including movies, books and albums. It takes no filters.
- Tools advertise read-only and destructive hints. Use the client's permission controls to limit actions. The server
  sends each request once. HTTP failures set `isError` and include the status, Tracker problem details, and `retryAfter`
  when available. Cancellation stops the HTTP request but cannot undo a mutation. After dispatch, token issuance
  finishes saving the credential even if the caller cancels.

The HTTP timeout is five minutes. Set the client timeout accordingly for AI and bulk operations. The stdio input
buffer allows 51 MiB including the message envelope. Fastify accepts request bodies up to 50 MiB, with smaller limits
for specific routes. The MCP server limits decoded HTTP responses to 50 MiB. Clients and proxies may impose lower limits.
The bundled nginx configuration allows 50 MiB for full restores (`POST /users/me/imports`), 14 MiB for photo
recognition, 7 MiB for avatar uploads and 1 MiB for other request bodies, including IMDb ID imports.

## Write compatibility

Deploy matching versions of Tracker and `bootstrap.cjs`. Before each data write, MCP sends an uncached, unauthenticated
`HEAD /health` under `CT_API_URL`. It requires `200` and `X-Tracker-Write-Contract: 4`. A missing or mismatched
header, a failed request or a health rate limit (`429`) stops the write before dispatch. Reads, sign-up, sign-in,
session refresh, logout and token issuance or rotation do not need this check.

The write itself uses `Content-Type: application/vnd.collection-tracker.write-v4+json` even without a body. This
prevents an older Tracker backend from executing the write if a proxy routes the two requests to different versions.
Version 4 adds single-request series completion and protects intervening progress edits. Version 3 servers can
ignore `completeSeries`, so upgrade all backends and the MCP bundle together. Tracker hashes are still required
for individual completion undo, manual season changes and episode replacements.
The REST base remains `/api/v1`.
If you see `415`, check every backend and ensure proxies preserve `Content-Type`. Do not retry with plain JSON.
The series-only and both `FromSource` tools also use dedicated routes. If a route is missing (`404`), upgrade
Tracker rather than substituting a broader delete. Older servers can silently ignore new query parameters.

## Keeping MCP in sync with the REST API

Every REST addition, removal, rename, or change to requests, responses, authentication, or side effects must keep
the MCP tools in sync in the same change.

1. Update [OpenAPI](../apps/server/public/server-api.yaml), including parameters, schemas, statuses, media types, and
   security requirements. Keep `operationId` unique and stable. Renaming it breaks clients that use the old tool name.
2. Check the generated input schema, HTTP mapping, credential handling, and read-only/destructive annotations in
   [`apps/mcp`](../apps/mcp). Update the adapter and documentation where needed. Never expose tokens to the model.
3. Add, update, or remove the corresponding real stdio calls in
   [`apps/server/test/mcp-contract.spec.ts`](../apps/server/test/mcp-contract.spec.ts). Exercise changed fields and
   error cases, not just the successful status. If old and new write semantics are incompatible, update
   `WRITE_CONTRACT_VERSION`, the OpenAPI header and media types together. Test both a failed probe and a write
   routed to an older backend. Never fall back to a less restrictive request.
4. Run `npm run nx -- run mcp:test` and `npm run test` before merging. Rebuild and replace deployed copies of
   `bootstrap.cjs` when the contract changes.

## Verification

`npm run nx -- run mcp:test` builds the bundle and launches it over stdio against a disposable Fastify and SQLite
instance. The test compares tool names and arguments to OpenAPI, checks HTTP methods, routes and statuses, and requires
a successful invocation of every operation. It checks which requests use the versioned media type and validates
JSON successes and problem responses against their OpenAPI schemas before MCP replaces tokens with filenames.
External metadata, image downloads, and Ollama are stubbed.
CI runs this through `npm run test`, alongside the server's Fastify/OpenAPI parity check.
