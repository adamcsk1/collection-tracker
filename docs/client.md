# Client Application

Source: [`apps/client`](../apps/client)

`apps/client` is the main Angular application. It loads the user's collection from the API and exposes the feature pages used to browse, search, configure, and maintain the catalog.

## Functional Areas

### Intent hubs (navigation)

Top navigation is **intent-first**. Media type uses always-visible chips on Collection and other multi-media hubs.

The sidebar keeps collection navigation and Statistics at the top. The account button at the bottom shows your avatar
and name and opens Settings, About, and Logout. On mobile, the same account button is inside the navigation dialog;
its actions open in a bottom sheet. Escape dismisses account actions before the parent navigation dialog.

| Nav label  | Route                  | Internal `list_type`                            | Purpose                                                                                                                     |
| ---------- | ---------------------- | ----------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| Collection | `/collection/library`  | `library` (+ readable `books`/`music` when All) | Library items plus readable books and albums, including shared items. Chips: **All \| Movies \| Series \| Books \| Music**. |
| Wishlist   | `/collection/wishlist` | `wishlist`                                      | Want to buy/own. Chips: **All \| Movies \| Series \| Books \| Music**.                                                      |
| Up Next    | `/collection/up-next`  | `up-next`                                       | Want to watch/read/listen later. Chips: **All \| Movies \| Series \| Books \| Music**.                                      |
| Tracking   | `/collection/tracking` | `tracking`                                      | Progress hub for movies, series, books, and albums. Chips: **All \| Movies \| Series \| Books \| Music**.                   |

**Collection chips**

- **All** (default): movies + series in `library`, plus readable physical books (`list_type=books`) and albums (`list_type=music`), including shared items
- **Movies** / **Series**: `library` + content type
- **Books**: `type=book` → books list; also `/collection/books`. Readable shared physical books can appear alongside owned
  books.
- **Music**: `type=album` → music list; also `/collection/music`. Readable shared albums can appear alongside owned albums.

- statistics page: **My year** opens by default with a year picker, This year/Last year shortcuts, personal plans,
  completions, live current progress, monthly bars, and paginated clickable title lists. **Collection** keeps readable
  collection totals, favorites, media/status, genres, tags, release years and rating breakdowns. See [Statistics](./statistics.md).
- `settings/features`: Wishlist, Up Next, Tracking, Books, Music
- `settings/*`: account, tags, display, media refresh, tracker data, shares, export/import
- about page: build metadata

Inside the Android companion app, the settings menu includes **Companion app settings** when the native bridge supports it. This opens the native dialog for update preferences, manual update checks, and editing instance URLs. The action is hidden in ordinary browsers and older companions without `showSettings()` support.

### Collection workflows

Settings offers separate background-cover visibility and animation controls. Turning off animation keeps the posters
visible, including when refreshing them; system reduced-motion preferences always suppress movement. Existing accounts
keep their visibility preference and default to animation enabled.

Within a browser tab, preference edits, tag changes and full imports run in order. Exports wait for pending writes,
and tag-only exports and merges use confirmed configurations. Failed tag saves revert to the last confirmed state.
Leaving the page can cancel a queued full import. Once sent, the import finishes reloading settings, tags and the
collection even after navigation. Editors wait for those reads and retry failed reads when reopened. Omitted
preferences reset to their defaults.

Tag Management lists each spelling separately, including Unicode case variants. Editing a visible tag preserves
configurations used only in Tracking, Up Next or Wishlist, even though those tags do not appear in collection statistics.

Add has **Search**, **Manual**, and **From photos** tabs. The photo tab shows setup guidance when the independently
configured vision model is unavailable. Choose one media type and destination before selecting photos; both remain fixed
throughout the batch. Photo actions share the parent dialog footer, without a separate Done button. Photos are recognized sequentially and every
metadata match requires explicit selection before adding. Failed recognition, search, or additions can be retried
without repeating successful additions. See [Photo import](./photo-import.md).

Search and Add are available without opening the filters menu. Keyboard skip controls lead directly to search or page
content; the toolbar precedes collection cards in keyboard order. Each card has one primary tab stop on its title.
Active filters remain visible above results and can be cleared together without resetting sort order.
Search expands with animation and keeps nonempty queries visible; empty search can collapse again.
Long searches and cursor pages automatically use [JSON search](./server.md#collection-search). If the autocomplete
URL is too long, the client skips suggestions but still searches for the full text.

Compact confirmation and information panels have their own centered presentation, border, shadow, and fade/scale motion.
They share focus trapping and stack ownership with full dialogs, but do not shrink the parent or inherit sheet drag handles.

Edits and favorite changes save directly. Toggling a favorite uses the saved item. Editing another field preserves
unchanged genres and tags, including genres with commas and tags with spaces.
Destructive deletion still requires typed confirmation. Dismissing a dirty new-item
or edit dialog with its controls or in-app navigation asks before discarding changes; cancelling preserves the draft and
route. Drafts are not persisted across page reloads or leaving the application. Manual entry keeps provider identifiers
required and groups optional artwork, external ratings, and descriptive metadata under More details.

Cards show fallback artwork when posters are missing or fail to load, and titles can span two lines.

The item dialog looks up the primary ID and aliases in batches of up to 6,000 identities and 1 MiB per request.
Completion undo stays disabled until the batches identify a single tracker. Before removing a tracker or clearing
completion, the dialog checks the matched tracker again and sends its hash so a concurrent edit or replacement
cannot be silently removed.

### Episode tracking

In Settings, marking series as completed or uncompleted with **My library** selected affects every series you track,
including series outside your library. Selecting a shared library limits both actions to matching series.
Marking series as uncompleted clears episode progress and completion dates but keeps the series and seasons.

Removing all tracked series deletes only series and their episode data. Tracked movies, books and
albums keep their progress and completion dates. If the server lacks the series-only route, the action fails
without retrying a full Tracking deletion.

The Episodes dialog groups compact watched-state rows by season, with season counts and overall progress. It opens
unfinished seasons initially without collapsing the active season when its final episode is checked. Editing starts
once seasons and progress load at the same revision. Changes save in order, including **Mark all**, using the hash
from the previous successful save. A status reports saving, success, or failure. Transient failures allow a retry.
If another session changed the tracker, the dialog keeps the draft visible and stops sending edits. Reopen the
tracking item to review the latest data. Closing asks before discarding unsaved changes and keeps earlier saves.
Retrying a failed reload after a season edit rereads progress without repeating the edit. Opening the season editor
from either dialog uses the latest saved seasons, and the item no longer shows episodes pruned by a reduction.
Both dialogs use the series' primary provider ID even when no IMDb ID is available. Whole-series operations and
season editing live under More. The item dialog hides **Seasons & episodes** while it loads the saved seasons.
If the read fails, selecting the action retries the read and opens the editor only after it succeeds.

The Seasons & episodes editor expands one season at a time and keeps optional episode titles collapsed. You can
name any episode without naming the earlier ones. Titles allow up to 1,024 Unicode code points. Cancel and close
protect unsaved edits. A stale save or removal leaves newer data intact and shows a conflict message.
Saving removed seasons or reduced episode counts requires confirmation because watched records
outside the remaining metadata are deleted. Provider refresh can replace manual titles and add episodes, but cannot
remove saved episodes. Both dialogs use the progress returned by the refresh, including changes made in another
session before the refresh began. If the provider returns incomplete data or someone changes progress during the fetch, the
refresh fails without overwriting the saved data. Fetching is offered only when the provider supports season metadata.

Copying a library series as completed uses one tracking request. If season lookup fails, the series may already
be in Tracking. Check it before retrying. Changing progress during lookup stops completion, even if you undo the
change. A season-only edit supplies the counts used for completion.

Clearing seasons cancels pending initialization, even if the list is already empty. If older data contains watched
episodes beyond the saved counts, **Mark all** and episode saves stop rather than discard them. Increase the counts
to cover those episodes first. A full export repairs the counts in the backup without changing the saved tracker.

### Sharing

Display names and uploaded avatars are managed under **Settings → User**. Navigation identifies the logged-in user;
sharing cards and received collection items identify the source account. See [User profiles](./user-profiles.md).

Owned items in every list expose a Share action in item details. The item-sharing dialog lists existing outgoing
relationships. A recipient's first item in a list/content scope prompts for Read, Create, Update, and Delete permissions.
Later item selections reuse those scope permissions.

Item links include `item=provider:id` and `itemOwner` (the owner's share code). The dialog opens only the selected
owner's readable item, even if another account has the same ID. Older links without `itemOwner` still open when there
is a single readable match. Missing or ambiguous links are cleared instead of opening a different item.

Received items cannot be re-shared. Their update, delete, and favorite actions may be available according to granted
physical-scope permissions. Adding a shared Up Next item to Tracking leaves it in the owner's list. Adding your own
Up Next item moves it. When you add a series to a shared library and copy it to Tracking as completed, only your
tracker is completed. When a shared title matches a different edition in your Tracking list, clearing completion or
removing it from Tracking targets your edition, not the owner's item. If the shared title also matches a different
item on another list, the dialog still shows your tracking status, but the server blocks both actions. Open your
Tracking list to act on the intended item directly. The dialog uses dedicated routes to recheck access to the
source and never retries a failed request as a direct deletion. It reloads a book or album tracker after clearing
completion. If progress changes or the tracker is replaced while removal is pending, reopen the dialog and check
the current item before confirming again.

AI search keeps pending, success, and error states distinct. A failed AI request surfaces through the collection's normal load-error state rather than showing unfiltered results; retrying reruns the current AI prompt.

Sharing settings render each Read permission as checked for all items, indeterminate for individual selections, and
unchecked for no access. Moving an indeterminate scope to all or none requires confirmation because explicit selections
are deleted.

## Technical Notes

- Standalone Angular, zoneless, hash routing
- Feature prefs: `wishlist`, `upNext`, `tracking`, `books`, `music`
- Route map: [`collection-list-route-const.ts`](../apps/client/src/app/collection/collection-list-route-const.ts)

## Development Routing

- Gateway: `http://localhost:4200/client/#/collection/library`
