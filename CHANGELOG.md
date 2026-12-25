# Changelog

## Unreleased

### Changed

- **Saved files.** Downloads pause if settings or the playlist list cannot
  be read. The web app protects unreadable settings, lists, library rules
  and model connections from being overwritten. Recovery messages identify
  invalid files without returning raw request data or server paths.
- **Secret checks.** CI scans the tested Git history for credentials and
  hides matching values. [Security](SECURITY.md#before-pushing-code)
  includes the checks to run locally before pushing.
- **Doppler.** The project has a new name and a wave logo. The web app,
  browser tab, sign-in window and MCP server show Doppler. The Compose
  project, services, image names and storage locations stay the same.
- **Trial installation.** [Try one playlist](docs/MIGRATION.md#try-one-playlist)
  in a separate local installation before upgrading an existing library.
  The browser and command line show the trial's own sign-in command.
  The trial can compare two runs for changes in track order and media files.
- **Retrying downloads.** The app tells you when to check again after signing
  in. Settings explains which playlist and rule changes an agent can make.
- **Phones.** Short status labels keep the appearance control inside the
  header on small screens.
- **Apple Music sign-in.** Sign in again for downloads. Settings and MCP show
  when a new sign-in is needed. Playlist sync keeps its separate connections.
  A legacy cookie file stays in place and is no longer used.
- **Sign-in window.** Sign in or out from Settings with a Doppler login on
  localhost or the configured HTTPS address. Terminal access remains available.
  The updater checks the browser sign-in API before activating a new gamdl.
- **Downloads.** Doppler uses gamdl 5.x. The downloader reads its new exit
  codes and progress reports. Account errors and signed links stay out of Activity.
- **Library upgrade.** A one-time scan finds files tagged with Apple track
  IDs even when their names have changed. It leaves older databases in place.
- **Scan safety.** An unreadable album or a scan count that disagrees with
  the library pauses downloads. A changed library mount triggers a new scan.
  Playlist checks avoid a second path lookup for each relative entry.
- **Playlists.** Existing tracks and deliberate repeats keep their order.
  An interrupted or incomplete run keeps the last published playlist.
- **Playlist names.** Playlists with identical names and matching short IDs
  get distinct files. The ASCII naming option keeps slashes out of filenames.
- **Playlist links.** Private library IDs stay case-sensitive. Beta and
  embedded links use the regular Apple Music host. The UI, MCP and downloader
  omit tracking parameters and fragments from manually entered URLs.
- **Parallel downloads.** The previous concurrency setting now controls tracks
  within one playlist. Playlists run one at a time to share the Apple session.
- **Artwork.** The cover size applies to saved and embedded artwork. Older
  settings that requested raw artwork use JPEG.
- **Agent access.** Set a separate `MCP_AUTH_TOKEN` to give an agent access
  only to `/api/mcp`. Leave it blank to keep your existing authentication.
- **Expired decisions.** After 30 minutes, check the playlists again before
  making a decision or replacing a track. The UI and MCP enforce the same limit.
- **Log streaming.** Use a browser session or an Authorization header. The
  stream no longer accepts tokens in URLs, which can appear in access logs.
- **Network access.** The web UI and MCP default to localhost. Existing
  `BIND_HOST` values still apply. Set up authentication before allowing remote access.
- **Private files.** The build uses only the files each image needs. Compose
  passes each service its own variables. The UI reads the music folder through
  a read-only mount.
- **File permissions.** Settings, playlist links, commands and status files
  are owner-only. Published playlists remain readable by your music server.
- **Activity.** New logs are owner-only. Activity, downloaded logs and MCP
  remove lines with credentials or links before showing or searching them.
  Signing in again clears the account warning without clearing other errors.
- **Container updates.** Removed the optional Watchtower profile and Docker
  socket mount. See [Upgrading](docs/MIGRATION.md) for the rebuild commands.
- **Python.** The downloader now uses Python 3.14 and Mutagen 1.48.1 or later.
- **Playlist files.** A failed file lookup stops the affected playlist from
  replacing a file or dropping a track. Moving files with the same name to
  the trash within one second keeps each copy.
- **Node.js.** The web UI and playlist sync now run on Node.js 26 LTS.
- **Startup.** The sync worker reports its own health so Compose can wait
  for all three services without connecting to music accounts.
- **Web UI.** Updated Next.js to 16.5.3 and the controls for dialogs, menus,
  lists, switches, tabs and tooltips. The layout and themes stay the same.
- **Downloader image.** gamdl 5 handles downloads and muxing. Removed
  N_m3u8DL-RE, FFmpeg and the Download engine setting. Old settings still load.
- **Automatic updates.** One switch controls gamdl 5.x updates. Doppler
  checks each release in a separate environment and keeps the previous version
  if the new one fails. The release watch now tests 5.x playlist upgrades offline.
- **Large playlists.** Checks and decisions on them are much faster. A check
  of 2,000 tracks with 1,000 of them missing on the other service compared
  titles for about 12 seconds, during which the web UI did not answer. It
  now takes about 0.2 seconds.
- **Late readings.** An old track that was replaced and removed, but that the
  service still lists for a few minutes, is left out of the comparison.
  Before, another copy of that recording could be listed for removal, and an
  automatic sync could remove it.
- **Review page, round 15.**
  - Why changes were not all applied is always shown under the button at the
    bottom of the changes, whoever applied them. Before, a failure stored with
    the sync, which is every failed write, was shown only under the playlist
    name, out of view. A **Check now** there that is refused says why in the
    same place. A check that fails clears the listed changes: the page then
    goes to the reason under the playlist name and focus to the **Check now**
    beside it.
  - When the request to apply changes is cut off, the page says "Applying
    changes…" and then how it ended. Until the page can tell, it says that
    it is not known whether the changes were applied. Before, it said that
    they were not applied while they still were. All other actions that save
    or change something, also those in dialogs, say the same when no answer
    came. Changes that finish being
    applied this way, or by an hourly check while the page is open, are
    announced.
  - Why **Library rules**, **Sync options** or **Sync two playlists** could not
    be saved is scrolled into view. Before, it could be below the visible part
    of the dialog, so **Save** seemed to do nothing.
  - A **Check now** that fails again for the same reason is announced again,
    and the old reason is grey while the check runs.
  - The button says "Applying…" for as long as changes are being applied, also
    when that takes longer than the page's own refresh.
  - "N remembered decisions" opens Sync options at the option that forgets
    them, with focus on it (on a touch screen it is only scrolled into view).
    After saving, focus goes to the page content.
  - The line under "Changes and decisions" now reads "Keep this recording,
    Never add and Stop listing this are remembered. To be asked again, forget
    them all in Sync options." It is not shown when only removals are listed.
  - The error shown while Apply is tried again has full text contrast.
- **Checks, rules and agents, round 15.**
  - After **Apply** has written every change, the page shows "In sync" and the
    track list. Before, it also said that the changes were out of date until
    the next check.
  - When a track shares its entry with another track and that entry is
    replaced, the replacement now holds for both, also when the sharing track
    is listed twice. Since round 14 the recording that had been replaced could
    be added again in that case.
  - "Live recording" also reads the Spanish, Portuguese, Italian and French
    notes: "En Vivo", "En Directo", "En Concierto", "Ao Vivo", "Dal Vivo",
    "En Concert" and "En Direct". A sync that adds such recordings lists them
    to decide. The matcher reads the same notes, so "Song (feat. Guest En
    Vivo)" is no longer taken for "Song", and a video named "Song - En Vivo"
    keeps its artist. The same holds with a year or a place after the note:
    "Song - Live 1999", "Song (feat. Guest Dal Vivo all'Arena di Verona)",
    "Song (feat. Guest Live @ Wembley)", "Song (feat. Guest Remix by Someone)".
  - Disconnecting YouTube Music while its session is being renewed stays
    disconnected. Before, the renewed session could be saved again.
  - An agent that uses a `plan_id` from before the last decision, search or
    check is told "This plan_id is no longer valid. Call get_decisions for the
    current one." Before, it was sent to `check_sync`, which reads both
    playlists again. `find_replacements` and `search_recordings` answer for a
    plan that no longer waits in the words of `decide`. A `source_id` or
    `issue_id` that is not in the plan is answered with "Call get_decisions
    for the current list."
  - A download set up for a playlist that is already listed under another
    country's address uses that address, so a check of that one playlist does
    not become a check of all.
  - A YouTube Music sign-in that finishes while a check runs is kept. Before,
    it had to be done again.
  - A `cookies.txt` whose expiry dates are not in seconds no longer stops the
    status page. It is shown without an expiry date.
  - A page of another site can no longer have the web UI ask a service for its
    playlists, also where the web UI is opened over plain HTTP. A script that
    calls `GET /api/bridge?playlists=` now needs an `X-Requested-With` or an
    `Authorization: Bearer` header.
  - The track list on a sync's page stays as it is when the listed changes
    leave: **Show all** is kept, and so is keyboard focus.
  - A video description with a very long run of spaces no longer holds up the
    web UI.
  - An agent's search of more than 200 characters is refused. Before, it was
    cut without saying so.
  - Two programs that write the same status file at the same moment no longer
    lose one of the two updates in a rare case.
- **Review page, round 14.**
  - Under "Changes and decisions" one line is always shown: "Keep this
    recording, Never add and Stop listing this are remembered. To undo one
    later, open Sync options." It no longer appears with the first decision,
    so nothing moves then. "Your decision is remembered." is now announced to
    screen readers only.
  - The playlist header shows "N remembered decisions" while there are any,
    also when the playlist is in sync. Selecting it opens Sync options.
  - While changes are being applied, the page says "These changes are being
    applied now. The list updates when it is done." and holds **Check now**
    and **Apply**. Before, the bar said that the changes were out of date.
  - What **Apply** failed with is shown under the button, so the button stays
    where it is, and it stays until the next attempt has an answer.
  - On a screen less than 700 pixels high or 360 wide, messages such as "Rules
    saved." are shown under the top bar. At the bottom they covered the button
    that had just been used.
  - The report of an action is measured against the visible edge of the top
    bar. Before, 8 pixels of it could be under the bar.
  - An error under a form field starts with the same warning icon as an error
    in a row.
  - Fixed: a track that shares another track's entry, and is listed more than
    once, did not get its second copy added once the other track was removed
    from the playlist or set to **Never add**.
  - **MCP:** `decide` and `apply_changes` give the same reason for changes
    that no longer wait. `apply_changes` says how many additions need a
    decision and names `get_decisions`. "Another check or change is still
    running. Try again in a moment." ends with "Nothing was done.", and a
    `search_service` refused that way does not count towards the hourly
    searches. The description of `decide` says that `keep_recording` covers
    every track waiting for that recording.
- **Review page, round 13.**
  - The short message at the bottom of the screen for what a row action
    reported (round 12) is removed. It could cover the control that had
    just taken focus. The report is under the playlist header and is
    announced once; the row leaving the list is what shows that the action
    went through.
  - The report is no longer left cut in half by the top bar: the page moves
    the few pixels it takes to show all of it or none of it.
  - While a sync has remembered decisions, a line under "Changes and
    decisions" says how to undo them. (Since then the line is
    shown whenever a track is or was listed to decide; see round 15.)
  - An **Apply** that fails shows its error in the bar that holds the
    button (under it since round 14). Focus stays on the button.
    The page is scrolled only when the error would be covered, and then only
    far enough to show it. Before,
    the page jumped to the top of "Changes and decisions" and left the
    button off screen.
  - After the last row of a group is removed, focus goes to the heading of
    the next group that is left, or, when it was the last group, to the
    last control of the group before it. Before, it went to the first
    control of a later group and could skip a group in between.
  - In Sync options on a large screen the fields no longer move when the
    note next to **Save options** appears: its lines are kept free.
  - An error next to a control or a row starts with a warning icon, so it is told apart from help
    text where colours are forced.
  - After **Never add** on a track listed more than once, when a copy that
    is already in the other playlist is then listed for removal, the report
    says so: "This track is not added again. Its entry already in … is now
    listed for removal."
  - A replacement by a different song is no longer given the recording
    chosen for the old song.
  - A doubt of the decision model about one copy of a track holds every
    copy of it.
  - **Keep this recording** covers every track that has that recording.
  - While changes are being applied, the playlist's card reads "Applying
    changes…", and `get_decisions` and `apply_changes` answer "These changes
    are being applied now. Try again in a moment." (Since round 14 `decide`
    gives this answer too.) Other tools that need the
    playlists answer "Another check or change is still running. Try again in
    a moment." Tracks to decide that were checked more
    than 30 minutes ago say that a new check comes first.
  - **MCP:** there is one wording for changes older than 30 minutes: "These
    changes are more than 30 minutes old. Call check_sync before applying." A plan that was
    already applied says "These changes were already applied. Call
    check_sync to see what is new."
  - The known limit of round 12 is worded correctly: automatic syncs add
    the chosen recording for a few more copies per run until every copy has
    it.
- **Review page, round 12.**
  - A decision on a listed track no longer moves the list. The page scrolls
    only when the control that takes focus next is not fully in view, and
    then only far enough to clear the top bar and the tab bar. Before, the
    page scrolled to the report and back after every decision.
  - What a row action reported ("Track replaced.") is
    still shown under the playlist header. It is announced once, by the
    status region, and can be out of view: the row leaving the list is what
    is seen. The page scrolls to the report only when the report takes focus
    (the "Remove “…” yourself" note on the playlist copied from) or when the
    last item was decided.
  - "Your decision is remembered. To undo it, open Sync options and turn on
    the Forget switch." is shown after the first such decision of a visit,
    not after each one, and no longer stays under the note of a later
    replacement. (Since round 14 it is announced to screen readers only.)
  - A row action that fails shows its error in that row, under the row's
    buttons, and focus stays on the button that was pressed. Before, the
    error was at the top of "Changes and decisions", out of view.
  - A row's three buttons wrap by the width of their column, not of the
    window: where they do not fit on one line, the first has its own line
    and the other two share the next. "Search" was alone on a line between
    640 and 681 px.
  - On a touch phone the list of replacements and **Replace track** under it
    are 8 px apart; they touched.
  - The page notices when changes pass 30 minutes while it is open: within a
    minute the status reads "N waiting to apply" on the playlist's page and
    on its card, and on the page **Apply** becomes **Check now**.
  - In Sync options the note "Saving this change clears the listed changes.
    Select Check now afterwards to list them again." shows only once a
    change that would clear them is made, next to **Save options**. The
    message after saving adds "The listed changes were cleared." only when
    they were.
  - With forced colours, the left edges of a row's buttons line up.
  - `get_status` no longer calls changes older than 30 minutes ready.
  - A plan interrupted while applying reads as a failed apply: "Applying
    these changes was interrupted before it finished, so some of them may
    have been made. Select Check now to see what is left."
  - A track listed more than once in the playlist copied from is treated as
    one decision: a search, a choice, **Keep this recording** or **Never
    add** made for one copy applies to every copy, and the list after a
    decision is the list the next check shows.
  - Choosing a recording for a further copy of a track that shares an entry
    no longer drops that copy from the list; it is added.
  - A further copy of a track gets the recording the first copy has, even
    when a search no longer returns it.
  - Saving sync options with an unrecognised `auto` value is refused with
    HTTP 400.
  - MCP: `get_status` lists changes checked more than 30 minutes ago as
    `changes_outdated` with the next step "Call check_sync, then show the
    person the new list."
  - Known limit: when a track's copies hold entries that only look like the
    recording chosen for it, and another track fits those entries too,
    automatic syncs add the chosen recording for a few more copies per run
    until every copy has it. Nothing is removed.
  - A recording chosen through a typed search applies to every copy of the
    track; before, an automatic mirror sync could remove the chosen one.
  - The comparison no longer shows rows as moved after a clean apply of a
    track that is listed twice.
  - **MCP:** `changes_ready` reads "It is ready to apply." for one change;
    `remove_old_entry_by_hand` names the track with its album and position;
    an apply refused because a playlist changed ends "The new plan needs the
    person’s approval again."; `search_service` states the 12 searches an
    hour.
- **Review page and status, round 11.**
  - A recording chosen for one copy of a track is used for every waiting
    copy of it; before, two copies could get different recordings and the
    next automatic sync removed one and added another.
  - A track keeps the entry it is linked to when another recording of the
    same song is listed above it; before, an automatic sync could add a
    duplicate.
  - A withdrawn entry nobody can name is no longer offered its own recording
    as a replacement.
  - Turning **Download the Apple Music playlist** on or off in Sync options
    no longer discards the last check.
  - `set_rules` answers with `check_again_pair_ids`, the pair_ids to check
    again.
  - (Round 11 had a known limit for a recording listed four or more times
    whose counterpart was replaced; round 12 removed it.)
  - Replacing one copy of a track that is listed twice and shares an entry
    no longer hides the addition of the second copy.
  - The note after **Replace track** is shown above "Changes and decisions".
    The next row takes focus and the page is not scrolled to the note. When
    the old track must be removed on the playlist copied from, the note
    takes focus, because it is the only place that names the track. Before, focus went to the
    "Remove …" heading in that case, even when the heading listed other
    tracks.
  - After the last pending item is decided, the confirmation stays on the
    page and focus moves to the **Tracks** heading. Before, the list of
    changes went away with the confirmation in it and focus was lost.
  - The status reads "N waiting to apply" also when the changes are more
    than 30 minutes old.
  - After a sync's options change, the playlist says so until it is checked
    again, as after a rules change: "Options changed · check again". Agents
    get "The sync options changed since the last check. Call check_sync.",
    and `get_status` lists it as `options_changed`. This applies only to
    options that affect the plan: the mode (**Additions and removals** or
    **Additions only**), what is applied automatically (**Applying
    changes**), **Check against the library rules**, and the **Forget …
    remembered decisions** switch when decisions are remembered. It does not
    apply to **Download the Apple Music playlist** or to pausing hourly
    checks.
  - **MCP:** `set_rules` with values identical to the saved ones changes
    nothing.
  - **MCP:** `get_decisions`, `list_playlists` and `get_status` agree after
    a rules change.
  - At 390 px the action buttons of a flagged track to add no longer leave
    "Search" alone on a line: the first button has its own line and the
    other two share the next.
- **Replacements and status, round 10.**
  - Replacing, on the playlist copied from, a track that shares an entry
    with another track keeps the share. Before, an automatic sync could add
    the shared recording a second time.
  - A typed search for an entry whose recording is unknown (for example a
    deleted video) is kept by the next check.
  - A withdrawn entry is no longer offered its own recording as a
    replacement.
  - An automatic lookup on Apple Music that found nothing is tried again
    after a day instead of a week.
  - After the library rules change, each synced playlist that has been
    checked says so until it is checked again. Agents get "The library rules
    changed since the last check. Call check_sync." instead of reporting
    that nothing is waiting. In the web UI the playlist reads "Rules changed
    · check again"; `get_status` lists it as `rules_changed`. (Since then
    the same happens after a sync's options change, and saving rules that
    are identical to the saved ones changes nothing; see round 11.)
  - The status reads "N waiting to apply" while decisions block **Apply**,
    for example "5 to decide · 2 waiting to apply". It reads "N ready to
    apply" only when **Apply** can be pressed.
  - After **Replace track** when Apple Music is the playlist copied from, the
    note names the track: "Replacement added. Remove “<title>” yourself in
    Apple Music." or "Kept the recording already in the playlist. Remove
    “<title>” yourself in Apple Music." When no title is known it reads
    "Remove the old track yourself in Apple Music."
  - Under "Remove these yourself in …" the help reads "Apple Music does not
    let apps remove playlist tracks. To sync additions only, change this in
    Sync options." When every listed track was replaced by you, it reads
    "Apple Music does not let apps remove playlist tracks." The instruction
    "Remove the listed tracks in Apple Music, then select Check now." is on
    the bar at the bottom. When the bar says something else (additions to
    apply, a decision to make, a check that is out of date), the help keeps
    "Remove them there, then select Check now."
  - Settings → Agents: the label of **Copy** changes to "Copied" below
    380 px (before: below 352 px), so the address no longer wraps between
    352 and 379 px. The button's accessible name is the label that shows
    plus "MCP address": "Copy MCP address" or "Copied MCP address".
  - **MCP:** reworded answers. A plan with nothing on it: "The last check
    found nothing to add, remove or decide." `get_decisions` with no saved
    plan: "Nothing is saved from the last check. Call check_sync."
    `check_again` after a replacement: "Call check_sync again in a few
    minutes to see the playlist as it is now." The hourly search refusal
    ends with "Nothing was done." An apply refused because a playlist
    changed no longer does: the plan is marked `failed`.
  - **MCP:** `find_replacements` states the limit of 12 agent searches an
    hour. Each item of `candidates[]` has `rule_issues` when the current
    rules flag it.
  - **MCP:** a request must have `Content-Type: application/json` (a
    `charset` parameter is accepted). Anything else, or no header, gets HTTP
    415 with error -32600 "Content-Type must be application/json."
- **Replacements: one search, no second copy.**
  - A track that shares an entry and is listed twice on the leading playlist
    counts as there once; its second copy is added once.
  - The two refusals of a replacement now read "That recording is the entry
    being replaced. Choose another recording." and "That recording is an
    entry that was already replaced and is still in the playlist. Choose
    another recording."
  - New tests: a property test over a few hundred random playlists for the
    agreement of check and comparison, and named tests for links, undo by
    hand, a failed add and a lagging reading.
  - Search results for replacements are saved. After one track is replaced,
    the other problem tracks keep their candidates and do not need a second
    search.
  - For a track to add, choosing a recording that is already in the playlist
    as another track's counterpart no longer adds a second copy. The two
    tracks share that entry.
  - Until a read lists the new recording, for at most 10 minutes, it is
    treated as present after any replacement. This holds on YouTube Music
    too, so an automatic sync cannot add it twice.
  - The comparison no longer shows a track as missing when two tracks share
    one recording.
  - **MCP:** `decide` with `replace_entry` when Apple Music is the playlist
    copied from: the old entry is not listed again. The answer's
    `remove_old_entry_by_hand` ends with "It is not listed again: tell the
    person now." A target that is the entry being replaced, or an entry
    already replaced and still in the playlist, is refused. A refusal
    made before any music service is asked (a wrong argument, an out-of-date
    `plan_id`, nothing to apply, the hourly search limit) ends with "Nothing
    was done." A failure reported by a service says what was sent instead,
    for example "Nothing further was sent." Refusals for a missing approval
    or the Settings switch begin "Not done."
- **Review page, round 9.**
  - A row under "Remove from …" or "Remove these yourself in …" uses the
    whole width of the list. Before, its text used the first of two columns
    (374 of 1,034 px at 1440 px).
  - The focus ring of the "Remove …" heading no longer crosses the help text
    below it.
  - After **Replace track** on an Apple Music playlist the note reads
    "Replacement added. Remove the old track yourself in Apple Music. It is
    listed below." or "Kept the recording already in the playlist. Remove the
    old track yourself in Apple Music. It is listed below." When Apple Music
    is the playlist copied from, the note names the track instead:
    "Replacement added. Remove “<title>” yourself in Apple Music."
  - Under "Remove from …" (removals the app makes) a row shows only where the
    track is, "YouTube Music playlist, position 3". The help above the list
    already says "No longer on …". Under "Remove these yourself in …" each
    row keeps its reason.
  - "position" and its number stay on one line.
- Sync form: **Start syncing** with no playlist chosen shows "Choose the
  playlist to copy from." and "Choose the playlist to copy to." Before, both
  fields showed "Choose a playlist."
- Settings → Agents below 352 px: no space is kept beside **Copy** for the
  word "Copied". The button's label changes to "Copied" for two seconds and
  the button keeps its size. (Since then the switch point is 380 px; see
  above.)
- **Each removal says why it is listed and where it is.** A removal row
  reads "Replaced by you · Apple Music playlist, position N" or "No longer on
  YouTube Music · Apple Music playlist, position N". In the agent tools, each item of `removals[]` has `reason`
  (`"replaced"` or `"not_on_source"`) and `position`, counted from 1. `decide`
  answers `kept_existing: true` when the chosen recording was already in the
  playlist. A plan with only problem tracks reads "2 problem tracks need a
  decision". (Since then, only rows under "Remove these yourself in …" show
  the reason; see the entry above.)
- After **Replace track** on an Apple Music playlist, keyboard focus goes to
  the "Remove these yourself in Apple Music" heading. (Since then, when
  Apple Music is the playlist copied from, focus goes to the note; see round
  11.)
- **MCP:** `apply_changes` refused for a plan with only by-hand removals now
  ends with " Nothing was done.", like the other refusals of `apply_changes`.
- Review at 320 px: the count of a group heading that wraps to two lines
  stands right after the heading's last word. Before, it stood at the right
  edge.
- Settings at 320 px: the MCP address breaks after a slash
  ("http://localhost:3111/" then "api/mcp"), not inside a word. The copied
  text is unchanged.
- Top bar below 352 px: the "Gamdl" wordmark is shown at every width. The
  status shows a shorter text there ("Ready" for "Downloader ready"); its
  accessible name and the announcement of a change are the full text.
- Playlists from 640 px: a long playlist name takes two lines before it is
  cut. Before, it was cut after one. Below 640 px it takes up to three, as
  before.
- **MCP: round 4 corrections.**

  | Before | Now |
  | --- | --- |
  | `find_replacements` said it returned a new `plan_id`, but the id stayed the same | It gives the plan a new `plan_id`, as `search_recordings` does. The id given to the call is then void. In the web UI, a search for replacements renews the id in the same way |
  | Some refusals named controls of the web UI ("Select Search…", "Choose a replacement from the search results.") | They name tools and fields: call `find_replacements` with `query`; `target_id` is not among `candidates[].id`, call `get_decisions`. Refusals about a service that is not connected say to ask the person to connect it under Settings |
  | `check_downloads` and `set_rules` had no `openWorldHint` | `openWorldHint` is `false` for both |
  | `get_decisions` did not explain `can_apply`, `notes`, `searched`, `chosen_by_decision_model` and `kept_by_person` | Its description explains them |
  | A tool result that is an object was given as JSON text only | It is also given as `structuredContent`, the same object. The text stays. A list or plain text is text only (since then `list_playlists` returns an object; see the round 5 corrections) |
  | A JSON-RPC response posted by a client (`result` or `error`, no `method`) was answered with error -32600 | HTTP 202 with no body, like a notification |
- Activity no longer counts a waiting removal twice, and says once when an
  automatic run applied nothing ("Nothing applied: 2 to decide.").
- When the decision model flags a recording, its reasons are shown together
  with blocked words and the built-in findings.
- The YouTube daily-limit message says when the limit resets (midnight
  Pacific time).
- Wording: **Replace sign-in**, **Check download now**, "Log: live" in
  Activity. The decision model's Base URL field is shown only for Custom
  endpoint, Ollama and LM Studio.
- **Additions are applied while removals wait.** When Apple Music is copied
  to, **Apply** adds the tracks to add and leaves the removals listed under
  "Remove these yourself in Apple Music". Before, any removal blocked the
  whole apply. A check with only such removals has nothing to apply.
- **Review wording.** "Skip" is now **Never add**. A problem track can be left
  as it is with **Stop listing this**. When the listed changes are out of
  date, the button in the apply bar is **Check now**. The library rules and
  the decision model are in their own **Rules** group in Settings. Remembered
  decisions are undone with the **Forget … remembered decisions** switch in
  **Sync options**.
- **Sync engine.**

  | Case | Behaviour now |
  | --- | --- |
  | You chose **Keep this recording**, then the decision model picks another | Your choice stays |
  | A recording the decision model picked itself | Must be the same song by title and artist. An automatic run never adds it; it waits for you |
  | An automatic run would remove every track of a playlist (no track matched) | It removes nothing |
  | An automatic run while a track is still to decide | Removals are held until every addition of the check is made |
  | A lock left by a stopped process | Taken over: at once when the process is gone, otherwise after 10 minutes |
  | YouTube answers with a rate limit | Not counted as the daily allowance being used up |
  | A sign-in the service has revoked | The message says to disconnect and reconnect |
- **MCP: removals the service cannot make.** `get_decisions` marks them
  `by_hand` and adds a note. `apply_changes` returns `changes_left` and, when
  changes remain, the new `plan_id` (also when problem tracks remain; see the
  round 6 corrections). A check with only such removals is the
  issue `removals_by_hand`, for the person, and is no longer reported as ready
  to apply.
- **MCP: smaller corrections.**

  | Before | Now |
  | --- | --- |
  | A request over 100 KB got 400 "Parse error" | HTTP 413, error -32600 "Request larger than 100 KB." |
  | `get_status` counted a playlist that is downloaded and synced twice | It counts what `list_playlists` lists |
  | `get_status` gave the last state of a downloader that had stopped | `downloader.state` is `null` when it is not running |
  | `arguments` given as a list was read as no arguments | Error -32602 |
  | The downloads sign-in was reported 14 days before expiry | Under 7 days, as in the web UI |
  | `search_service` was described as read-only | Described as changing nothing and spending search allowance |
  | A refusal told the agent to change the sync to additions only | It says to ask the person to do that in the web UI |
  | A refusal told the agent to remove the listed tracks in Apple Music | It says to ask the person to remove them |
  | `decide` with `replace_entry` returned only `replaced: true` | It also returns the plan of the check that follows, with its new `plan_id`. When that check fails, `plan_id` is `null` and `check_again` says the old `plan_id` is void and to call `check_sync` |
  | `find_replacements` and `search_recordings` counted a search before the `plan_id` was looked up | A call counts only when it reaches the music service |
  | `check_downloads` without `url` did not say when the downloader was stopped | It says the request was left for the downloader, which is not running |
  | `set_rules` accepted lists of any length and cut them | `blocked` takes at most 50 entries of 60 characters, `custom` at most 20 of 300; more is refused |
  | `check_sync` was marked idempotent | It is marked as reaching outside services (`openWorldHint`) and not idempotent |
  | The server reported version 1.0.0 | 2.1.0, the version in `webui/package.json`; `/api/health` reports it too |

  The server instructions say that HTTP 429 means sign-in attempts are being
  held and to wait the `Retry-After` seconds. `list_playlists` says what its
  counts hold.

  `get_decisions` explains the values of `state` and `problems[].kind`.
- **Sign-in form wording.** The form says "Too many failed sign-in attempts.
  Try again in N seconds.", the same as the HTTP 429 answer.
- **Settings and Playlists are drawn once.** Settings keeps its placeholder
  until the settings, the status, the sync state and the agent settings have
  all answered. Playlists keeps its placeholder until the status and the sync
  state have both answered. Before, groups and cards were inserted above what
  was already shown.
- **No mono font file.** Code, key names and the log use the system's
  monospace face. The `geist` package is removed.
- **Status polling.** The status is not read while the tab is hidden; it is
  read again when the tab is shown. An unchanged answer causes no render.
- **The Content-Security-Policy header is no longer sent with `/api/`
  answers.** It is sent with every other answer: pages, the not-found page
  and static files. `/api/` answers keep the other security headers.
- **MCP: stricter protocol handling.** A message without `"jsonrpc": "2.0"`,
  or with an `id` that is not a string or a number, is answered with error
  -32600. An `MCP-Protocol-Version` header that names a revision the server
  does not speak gets HTTP 400. Revision `2025-11-25` is accepted.
- **MCP: arguments are checked.** Each call is checked against the tool's
  schema: required arguments, types, allowed values, number ranges and unknown
  arguments. A call that does not fit is refused with a message that names the
  argument, and nothing is done.
- **MCP: `set_rules` changes only what it is given.** Parts of the rules left
  out of the call stay as they are; before, they were reset to the defaults.
  Its schema lists the ten kinds of recording.
- **MCP: `get_status` no longer asks for a reconnect when the YouTube
  allowance is used up.** The issue says to wait for the reset at midnight
  Pacific time. Issue messages name tools (`check_sync`) instead of buttons of
  the web UI. The next step of an issue says when it needs the switch under
  Settings → Agents.
- **MCP: output.** Tool results are compact JSON. In `get_decisions`,
  `leading_service` and `following_service` are now `copy_from_service` and
  `copy_to_service`; an addition names its matched recording by
  `matched_target_id` and lists it once, in `candidates`; a problem lists the
  tools that apply to it in `tools`, apart from `decisions`. `list_playlists`
  and `get_status` count the changes of a synced playlist the same way
  ("7 changes, 5 need a decision"). Every id argument says where the id comes
  from, and the search tools say that a YouTube Music search uses the daily allowance.
- **Cross-site check behind a reverse proxy.** A request whose `Origin` is the
  address in `WEBUI_BASE_URL` is accepted as the web UI's own, so a proxy that
  rewrites `Host` no longer causes refusals.
- **Less polling and less page movement.** The status is read every 3 seconds
  only while the downloader is running a download; a download left marked as
  running by a stopped downloader no longer keeps the fast pace. The sync
  state (`GET /api/bridge`) is answered with an ETag, so an unchanged state
  costs a 304, and it is read again when you return to the tab. The body font
  and the heading font (Lexend Exa) are loaded with next/font and preloaded. A
  link to a group of Settings (`/settings#services`) scrolls to it and puts
  focus on its heading. On the Playlists page the line under
  the title and the Check downloads now button hold their place before the
  first answer, and a placeholder of three rows is shown until the status and
  the sync state have both answered. Settings reads the sync state once when
  it opens, not twice, and a synced playlist's page asks for its track
  comparison together with the sync state instead of after it. The status in the top bar has a minimum width, so the first
  answer does not resize it.
- **Wider search.** Apple Music is searched by ISRC, by title and artist, and
  by the title without its version notes, and results carry Apple's own
  compilation and clean-edit marks. YouTube Music returns ten results per
  search. Reads that fail in transit or with a server error are tried once
  more; writes never are.
- **The line picture beside a synced playlist's name is removed.** The
  coloured marks on the track rows and the legend above them stay.

- **Three tabs: Playlists, Activity, Settings.** The home page lists every
  playlist as one card with its cover, where it lives, its track count and one
  status. A sync pair and the download of its Apple Music playlist are one
  entry. Playlist sync and Apple Music sign-in no longer have tabs of their
  own: the connections, the decision model and the downloader status are in
  Settings, and `/sync` redirects to Playlists.
- **A page per playlist.** Opening a card shows the playlist's tracks with
  covers, then the changes and problems of the last check, one list per kind,
  with the decision buttons in the same place on every row. Review and Compare
  are no longer dialogs.
- **Track states.** Each row of a synced playlist's track list carries a
  coloured mark: grey for the same on both, yellow for a track waiting for a
  decision, green to add, red to remove. A legend above the list gives the
  counts in words.
- Settings: the Saved note is fixed to the window (lower right on a wide
  screen, lower left from 1024 to 1359 px, centred above the tab bar below
  that), so nothing moves when it appears.
- Sign in: a Show/Hide button beside the access token.
- The apply bar says what Apply would write ("1 addition is ready.").
- Unavailable tracks: the help names the service the tracks stay on. When
  both services list unavailable tracks it reads "They stay in both
  playlists."
- Settings: one Try again asks again for everything the page reads.
- Activity: "The log could not be loaded."
- After Apply, when problem tracks are still listed, focus goes to the
  "Changes and decisions" heading and stays there. Before, it went to the top of
  the page, and a later decision moved it to the track list.
- The headings "Add to …", "Remove from …" and "Remove these yourself in …"
  keep their words and the service name together on a narrow screen. Before,
  at 320 px they stood in separate columns.
- Settings, a service that could not be disconnected: "You are still signed
  in, because the web UI did not answer. Try again."
- Decision model: after List models, Escape closes the dialog at the first
  press when the text typed matches no listed model.
- Playlist cards below 360 px: the status has a line of its own under the
  facts, so "Waiting for first download" stays on one line.
- Add playlist: on a device with a mouse the link field has focus when the
  dialog opens.
- `GET /api/settings` is sent with `Cache-Control: no-store`.
- A page that shows the sync state reads it at once when its last read is
  older than 15 seconds.
- `POST /sign-in/out` drops the session cookie.
- **MCP: round 5 corrections.**

  | Before | Now |
  | --- | --- |
  | `list_playlists` returned a bare list, as text only | It returns `{ "playlists": [...] }`, also as `structuredContent` |
  | `get_status` gave a negative `days_left` for an expired downloads sign-in | `days_left` is `null` when the sign-in has expired. Otherwise it is the whole days left, rounded down |
  | `apply_changes` did not say that `changes_left` leaves out problem tracks | It says so, and returns `problems_left`, the number of problem tracks still listed (counted whether or not changes are left; see the round 6 corrections) |
  | `set_rules` with an empty `rules` answered `saved: true` and discarded the pending changes | It is refused: "rules holds nothing to change. Nothing was done." |
  | `check_downloads` did not say when no download can succeed | Its answer adds a sentence when the Apple Music sign-in for downloads is missing or expired |
  | Some sentences told the agent to check the machine's internet connection, a folder's permissions, the decision model's key or URL, or to restore a backup | Each such sentence starts with "Tell the person: ". The `notes[]` of a plan are reworded for an agent as refusals are |
- **Web UI restyled after truffle.net.** Nothing is outlined: lists are rows
  under hairline rules, grouped blocks are a light tint, and the top bar, tab
  bar, menus, tooltips and toasts are dark floating panels. Buttons are small
  rectangles, text is regular weight throughout, and Settings puts each
  section title beside its rows on a wide screen. Text is set in Open Runde
  and titles in Lexend Exa, both bundled (truffle's own typefaces are
  proprietary). Several Settings descriptions are shorter.

- Error messages name the service that failed (Apple Music or YouTube Music),
  and connection failures, timeouts and file-permission errors are reported as
  a sentence with a next step instead of the runtime's own text.
- Downloader log lines from gamdl carry the playlist name, so the Activity
  filter can show one playlist's lines.
- An unavailable playlist entry can be kept as it is; it is then no longer
  listed as a problem.
- A setting that fails to save shows the reason under its own control.
- The top bar reports a missing or expired Apple Music sign-in and links to
  the sign-in page.
- Web UI sources are formatted with Prettier (`npm run format`).
- Asking for a check no longer says it has started when the downloader is
  offline or the Apple Music sign-in is missing; it says what it is waiting for.
- A playlist that was downloading when the downloader stopped is shown as
  "Download interrupted" and can be checked again.
- Dialogs return keyboard focus to the button that opened them, and long
  dialogs keep their buttons in view.

- Matching accepts different artist credits ("A & B" and "A") and ignores
  featured-artist and remaster notes in titles. Live, remix and cover versions
  still never match the studio recording. The credits must agree: every artist
  on the shorter credit is on the longer one, and the first-named artist of
  the longer credit is among them ("A" matches "A & B"; "B" alone does not). A
  duo credited by surnames matches the full names ("Hall & Oates"). When the
  credits only share one name ("Kanye West" and "JAY-Z & Kanye West"), the
  tracks are the same only when both durations are known and within 8
  seconds.
- Search results and matches are remembered per pair, so repeat checks use far
  less YouTube API quota.
- Unavailable videos no longer abort a check.
- Settings: intervals are chosen from presets instead of typed in seconds.
  Each change is saved as it is made (a text field when focus leaves it), so
  there is no Save button and nothing is lost by moving to another page.
- The Account page is now called Apple Music sign-in. The status, the upload
  action and the export steps are one column with no nested boxes; an upload
  error is shown under the button.
- "Sync" now means playlist sync only. The downloader's actions and states say
  download or check: "Check downloads now", "Downloading", "Last download failed".
- A failed playlist links to its fix: the sign-in page when cookies are the
  cause, otherwise its lines in the activity log.
- A new sync is checked as soon as it is created. The navigation marks
  Playlists with the number of playlists that need attention.
- Messages from the server are written as sentences that say what to do next.
- Replacing cookies starts a check of every playlist straight away. Failed
  playlists are listed first.
- A button that is working shows a spinner and keeps keyboard focus. Dialogs
  with long lists scroll as a whole in short windows.
- Keyboard: a list opened inside a dialog can be operated with the arrow keys,
  Escape closes one layer at a time, and focus returns to the control that
  opened a dialog.
- Controls are at least 44 px tall on touch screens.
- Next.js 16, React 19, Tailwind CSS 4, TypeScript 7 and current Radix
  packages. `middleware.ts` became `proxy.ts`. `lucide-react`,
  `tailwindcss-animate`, `autoprefixer` and the unused ESLint packages were
  removed. GitHub Actions were moved to their current major versions.
- **MCP: round 6 corrections.**

  | Before | Now |
  | --- | --- |
  | `apply_changes` answered `problems_left: 0` when no additions or removals were left, although problem tracks were still listed | `problems_left` counts the problem tracks that are still listed, whether or not changes are left. An apply that leaves problem tracks no longer closes the check: the plan stays `pending` under a new `plan_id`, the playlist keeps its "to decide" count in the web UI, in `get_status` and in `list_playlists`, and `next` reads "N problem tracks are still listed. Call get_decisions, then decide keep_entry or replace_entry for each, approved by the person." |
  | `get_decisions` listed `decisions` and `tools` for the items of a plan that is not `pending`, although `decide` and the searches refuse such a plan | Both lists are empty when `state` is not `pending`. After an apply that leaves problem tracks the plan stays `pending`, so they can still be decided. When the playlist cannot be read again after the apply, the plan is `failed`, and `check_sync` is needed before anything else |
  | `decide` with `keep_entry` returned the plan under the same `plan_id` | It gives the plan a new `plan_id`, as the other decisions do. The id given to the call is then void. In the web UI, keeping a problem track as it is renews the id in the same way |
  | `set_rules` refused a year out of range, or a first year after the last, with the sentences of the Settings form | The schema gives `yearFrom` and `yearTo` a minimum of 1880 and a maximum of 2200. The refusals are "rules.yearFrom must be between 1880 and 2200. Nothing was done." and "rules.yearFrom must not be after rules.yearTo. Nothing was done." |
  | A number out of a range with both ends was refused with one end ("lines must be 1 or more") | The refusal gives the range: "lines must be between 1 and 400." |
  | A check that failed on the YouTube daily allowance was an issue with `actor: "user"`, although its `next` is a step for the agent (wait, then `check_sync`) | `actor` is `agent` |
  | "Try a different model." and "Try a larger or newer model." reached `notes[]` as written for the person | Each starts with "Tell the person: " |
  | Tools had no `outputSchema`, and `serverInfo` no `title` | Every tool whose result is an object has an `outputSchema` that its `structuredContent` fits (all but `read_log` and `check_downloads`, which answer in text). `serverInfo.title` is "Gamdl" |
- **MCP: round 7 corrections.**

  | Before | Now |
  | --- | --- |
  | A plan with only problem tracks, or with nothing on it, had `can_apply: false` and no `cannot_apply_because` | `cannot_apply_because` is "Nothing to apply: only problem tracks are left. Decide keep_entry or replace_entry for each." or "Nothing is waiting." (Since then: "The last check found nothing to add, remove or decide."; see round 10.) |
  | `apply_changes` on such a plan answered `applied: true` with nothing added or removed | It is refused (`isError`) with the same sentence and " Nothing was done." No service is asked |
  | The fields of a plan were listed in the `outputSchema` of five tools, which made `tools/list` 43 KB | Only `get_decisions` lists them. `check_sync`, `find_replacements`, `search_recordings` and `decide` name `plan_id` and a few fixed fields, allow the others, and say "The answer has the shape get_decisions documents." `set_rules` does the same with `get_rules`. An object inside a result no longer repeats `additionalProperties: false`, and the kinds of recording are explained once, by `get_rules`. `tools/list` is 26 KB |
  | `decisions[]` of an addition and of a problem track had one schema with all five decisions | Each has its own: three for an addition, two for a problem track |
  | After an apply, a playlist that could not be read again left the plan `applied` when only problem tracks were left | The plan is `failed`. `apply_changes` answers with no `plan_id` and a `next` that begins "The playlist could not be read again after the apply. Call check_sync" and, when problem tracks are listed, continues ": N problem tracks are still listed and can be decided after it." `applied` always means nothing is left to decide |
  | "1 of the additions still need a decision." | "1 of the additions still needs a decision." |
  | A number with a fraction where a whole number is wanted: "must be an integer or null, not a number." | "…, not a fraction." |
  | The issue `decisions_waiting` had `actor: "user"` and a `next` that began with a tool call | `next` is "Show the person the list from get_decisions and ask what to do for each. Record only the choices they approve, with decide." |
  | `set_rules` had no `idempotentHint` | `idempotentHint` is true: the same call twice saves the same rules |
- **Sign-in wait: the 10 minutes run from the last wrong attempt.** Before,
  they ran from the end of a 60-second wait, so after a wait the count was
  kept for 11 minutes.
- **Sign-in wait: a sender that is waiting keeps its wait.** Counts are kept
  for at most 5,000 senders. When a new one needs room, the oldest sender
  that is not in a wait is dropped; one that is in a wait is dropped only
  when all 5,000 are. Before, the oldest was dropped, waiting or not.
- **The sign-in proxy leaves out exact paths.** `/sign-in`, `/api/health`,
  `/_next/static` and `/_next/image` are left out together with what is
  under them, and `/favicon.ico` and `/icon.svg` as they are. Before, any
  path that started with one of these was left out, `/sign-in-x/…` for
  example.

### Added

- **Library rules.** Every track a sync would add, and every track already in
  a synced playlist, is checked against rules you set in Settings: a preset to
  start from, a switch per kind of recording (compilation, live, remix, cover
  or karaoke, re-recording, demo, instrumental, alternate arrangement, altered
  audio, clean version), a year range, blocked words, and rules in your own
  words for the decision model. The default, Original releases only, flags
  every kind except clean versions. When several recordings match equally,
  the one that follows the rules is chosen, and the earlier release over a
  later one. Saving new rules discards pending previews and remembered model
  verdicts.
- **Decision model.** An optional OpenAI-compatible endpoint (presets for
  OpenRouter, OpenAI, Anthropic, Google Gemini, Groq, Together AI, Mistral,
  xAI, DeepSeek, Ollama and LM Studio, or any custom URL). It is told your
  rules, including the ones in your own words, confirms or flags each
  recording, can move a choice to another candidate the music service
  returned, and suggests the replacement for a flagged recording. It cannot
  introduce a recording or write to a playlist. Verdicts are remembered, so a
  recording is sent once.
- **Search on a playlist's page.** Every track to add and every problem track has
  **Search**: type a song, artist or album, and the results join the list of
  recordings to choose from.
- **Suggested replacements.** A flagged track on Apple Music arrives with a
  recording that follows the rules already chosen as Suggested. Nothing is
  replaced until you select Replace track.
- **YouTube request budget.** The app counts the YouTube Data API units it
  uses, shows the searches left today in Settings, and stops searching 500
  units short of the allowance. Tracks it could not search for are listed and
  searched after the reset. `YOUTUBE_DAILY_QUOTA` sets the allowance.
- **MCP tools** `search_recordings`, `search_service`, `get_rules` and
  `set_rules`; `find_replacements` takes a `query`.
- **MCP for agents.** `POST /api/mcp` is a Model Context Protocol endpoint
  (Streamable HTTP, JSON answers, no session). An agent can read the system
  status and its open issues (downloader offline, cookies missing, expired or
  expiring in under 7 days, a service not connected, failed downloads and
  checks, tracks waiting for a decision), list playlists, read the decisions
  of a playlist and the downloader log, and start a check, a download retry
  or a search for replacement recordings. Each issue says whether the agent
  or the person has to act. Recording a decision (`decide`), applying changes
  (`apply_changes`) and changing the library rules (`set_rules`) are refused
  unless "Let agents make changes you approved" is on under Settings,
  Agents (off by default) and the call carries `approved_by_user: true`. The
  endpoint uses the same sign-in as the web UI (`WEBUI_AUTH_TOKEN` as a
  Bearer token).
- **Motion.** A playlist's cover grows from its card into the head of its
  page and back (view transitions, where the browser has them). The Saved
  note in Settings draws a check. The theme icon and button spinners
  crossfade with a short blur. All of
  it is off when the system asks for reduced motion.
- **Cover art.** Playlist and track covers are read from Apple Music and
  YouTube Music and loaded from their image hosts, which the content security
  policy now allows for images only. A playlist without a cover gets a plain
  tile.
- **Tracks of a downloaded playlist**, read from its `.m3u8` file
  (`GET /api/playlists/tracks?url=`).
- **Automatic sync.** A pair can add verified tracks, or add and remove,
  without review. Anything uncertain or flagged still waits. Automatic
  removals stop when one check would remove more than a quarter of a playlist
  (and more than five tracks).
- **Problems list.** Entries a service withdrew or swapped for a different
  recording are reported with what they used to be, and can be replaced on
  the playlist's page. A withdrawn entry is never treated as a removal.
- **Track list of a synced playlist** shows missing, extra and out-of-order
  tracks.
- **Downloads follow sync.** A synced playlist can add its Apple Music playlist
  to the downloads; the downloader is told as soon as that playlist changes.
- **Navidrome rescan.** With `NAVIDROME_URL`, `NAVIDROME_USER` and
  `NAVIDROME_PASSWORD` set, the downloader asks Navidrome to rescan after a
  cycle that changed a playlist file.
- Album, release date and duration are read from both services (for YouTube,
  from label-supplied track descriptions).

### Fixed

- A check that is running is shown wherever the playlist is: on its card and on
  its page, also after the page was left or loaded again, and also when an agent
  or the hourly watcher started it. Its buttons are held until the check ends, and
  the list of changes says why. A check of another playlist is named when it is in
  the way.
  Before, the page offered **Check now**, which was then refused.
- `/config/device.wvd` is no longer asked for. The file was never used. When
  Apple refuses tracks in the chosen quality, the playlist says so and names the
  setting to change.
- Agents are told to pass on what only a person can fix: a full disk, missing
  permissions, a missing subscription, a missing Google client. Before, they were
  told to try again. A download that was cut short is reported with its reason,
  not as tracks that Apple does not have.
- A downloader container that is made again updates the gamdl of its image at the
  next check, not up to a day later.
- Someone who only syncs playlists no longer sees "Sign-in required" for a moment
  while the page loads, nor a notice that the downloader is off.
- **New installs can download again.** gamdl 4 and 5 replaced the command line
  this project uses and no longer sign in with `cookies.txt`, and images took the
  newest release. gamdl is now held to 3.x, from 3.8 on. A container that has a
  newer one goes back to 3.x at its next check, when gamdl is updated
  automatically. With a gamdl that cannot be used nothing is run, and each
  playlist says why.
- A gamdl that crashes is no longer taken for a good update. Its version and
  options were read out of the error text, so it was not rolled back.
- A playlist that gamdl could not read is shown as failed, with the reason: not
  found, sign-in expired, too many requests, no connection. gamdl ends without
  an error code in these cases, and the playlist was shown as up to date.
- When some tracks of a playlist fail to download, the playlist reads "Some
  tracks failed", or "Some downloads failed" when it is synced, with how many and
  why. The ones that were downloaded before stay in the playlist file, in their
  place, also after a folder pattern or the tags of the files were changed. Before, the file lost them and the playlist was
  shown as up to date.
- A playlist that is renamed while its download fails, or is not part of the
  check, keeps its playlist file under the new name. Before, the file was moved
  to `.trash`, or replaced by one with only the tracks that went through. When the
  file cannot be moved, only that playlist is held up, and it says why.
- A download that is stopped partway no longer replaces a playlist file that has
  tracks the new one lacks. Only the number of tracks was compared.
- `"truncate": 0` stays "no limit" when a setting is saved in the web UI. It
  became a limit of 20 characters.
- With quality Atmos, a track without an Atmos version is downloaded as AAC, as
  documented. Lossless was tried first, which Apple usually refuses.
- A full disk, missing permissions and a read-only folder are named as the reason
  of a failed download, also when the folders cannot be created at all.
- A download that stood still, took too long or was ended by the system says so,
  on the playlist and in the activity log. The log line had no playlist name, or
  there was none.
- "Original releases only" also lists alternate versions, numbered takes, and
  piano and orchestra versions.
- Settings no longer scrolls sideways on a phone when a service has a long status.
- While a check runs, the list of changes says so also when it is older than 30
  minutes. It asked for a check. When the web UI cannot be reached, the page no
  longer says that a check is running.
- A failed download and waiting changes are both shown, each as a link to its own
  section.
- "Applying changes…" is shown from the moment **Apply** is pressed, also on the
  playlist's card. For up to 15 seconds they were still called ready to apply.
- When the web UI stops answering while changes are applied, the page says that it
  is not known whether they were applied. The track list stays as it is until an
  apply has ended, and an apply that fails after you left the page is reported.
- What an apply did is said without zeros: "Added 2 tracks", not "Added 2 tracks,
  removed 0 tracks".
- When a check of downloads ends early, the playlists it did not reach are shown as
  failed, with the reason. They were still shown as up to date.
- Activity searches the whole current log for the text you enter. It searched the
  last 600 lines, so **Show it in Activity** could find nothing after a few long
  playlists.
- **Download log** saves the whole current log, not only the lines on the page.
- A playlist that waited for another one to give up its file name is no longer
  shown as failed once it has the name.
- Nothing is added automatically to a playlist that had tracks at an earlier check
  and is empty now, also when it reads as empty right after an apply. The changes
  wait for you, and an agent is told to ask you first. What you decided, and the
  names of withdrawn tracks, last over such a reading of either playlist.
- A recording you chose for a track is no longer replaced with the first search
  result when the playlist loses it or the search is more than a week old.
- A recording the service no longer has does not stop an apply any more. Its track
  waits for another recording, and the others are added.
- Every **Try again** button says that it is loading, and the tracks of a synced
  playlist load after a retry.
- A check that finds nothing to do no longer says that both playlists are the same.
- A track whose recording the service withdrew says so in the list, and a
  withdrawn replacement is not suggested again.
- A playlist that is deleted while changes are applied ends the apply at once.
- "Several recordings fit" is said only of recordings that pass as the track.
  Otherwise the row says that no clear match was found.
- A search in a row says what it brought: nothing new, how many recordings, or
  which one is now chosen or suggested. For a track without a known title it asks
  for words.
- A replacement whose old entry could not be removed says so. The next check no
  longer adds the new recording to the other playlist a second time.
- A replacement that a waiting track asks for is not added a second time while
  the service does not list it yet.
- A withdrawn recording leaves every list of its service, not only the one of the
  track it was chosen for.
- "Learn to Live" and "Long Live" are not read as live albums.
- When the YouTube allowance ends within a search, what was found so far is kept.
- The cost of a YouTube Music search is given correctly: a search without words
  makes two searches and costs 200 units.
- The page and agents warn before removals when the playlist that is copied from
  had tracks at an earlier check and is empty now.
- A new Apple Music playlist without tracks can be synced, also when Apple answers
  "not found" for its tracks. It counts as empty only if Apple says so.
- What a search of the log found is announced to screen readers, and a search that
  could not be made is no longer shown as one without a match.
- A message that the web UI cannot be reached is replaced when it answers again, on
  every page and in every dialog. Settings then shows what was saved, also for the
  switch that lets agents make changes, and a page that could not load does so.
- The highlighted option of a list can be read in a light high-contrast theme.
- The track list of a playlist that is only downloaded stays when it could not be
  read again.
- An Activity tab in the background holds no connection. Several of them could keep
  the web UI from loading in that browser.
- The log has the reason of every failed playlist on one line with its name, also
  for an unexpected error and with `LOG_LEVEL=ERROR`. gamdl's "Finished with 0
  error(s)" is left out.
- On the page of a synced playlist, a failed download is a link to the section
  with its reason and **Check download now**.
- "Not available from Apple" counts only tracks that Apple does not offer. A
  download that failed on this machine was counted as one of them, and tracks
  that Apple does not offer were not counted.
- The number of the track being downloaded is shown. gamdl does not say how many
  there are, so the total is that of the last check.
- The activity log has gamdl's reason for each failure on the line of the track,
  without the traceback.
- A download that ends because the container is stopped is not shown as failed.
- An odd or cut off answer or archive from GitHub no longer makes the tool update start
  again at every check.
- A check of one playlist leaves the status of the others as it is. They all
  read "Waiting for first download" until the next full check, and a failed
  download was no longer listed as failed.
- An odd answer from Navidrome, or a wrong `NAVIDROME_URL`, no longer ends the
  downloader, and what Navidrome answers cannot put the sign-in into the log.
- A download that does not react to being stopped is ended after 10 seconds.
  Before, it held up everything after it.
- A request for a playlist that is no longer listed does not start a check of
  all playlists.
- The reason of a failed download is read from error messages only. A song
  called "Cookies & Cream" or track 401 of a list was read as a sign-in problem.
- The downloader container is no longer reported as unhealthy while it waits
  between checks more than an hour apart, or during a long download.
- Two playlists downloaded at the same time with a limit on name length no
  longer write to one file. `"truncate": 0` means no limit.
- When one track leaves the changes to review, the others keep their open
  search field, what was typed in it, and keyboard focus.
- Someone who only syncs playlists is no longer told that a sign-in is missing.
  It is needed for downloads only.
- The page of a new sync is named after the playlist in the browser tab, and
  says "Checking…" during the first check.
- "Live a Little" and "Live a Lie" are read as song names, not as live notes.
  "(feat. Guest Live!)", "(feat. Guest/Live)" and "(feat. Guest Remix 2)" are
  read as other recordings than the studio track.
- **A playlist added while others download is no longer left waiting.** The
  downloader took the request but then waited for its next hourly check, and
  that check left out the other playlists. With two playlists added one after
  the other, only the last was downloaded. Requests are now kept, added
  together and started as soon as the running downloads end, and a request for
  some playlists does not put off the check of all of them.
- **A playlist keeps its Apple title in the `#PLAYLIST` tag.** From the second
  download on, "AC/DC: Best?" was written with the characters its file name
  uses instead.
- **A crafted video title or description can no longer stop the web UI.** Text
  that repeats a version word many times took minutes to read.
- A credit such as "feat. Guest Live à Paris", "feat. Guest Live Recording",
  "feat. Guest Acoustic at Abbey Road" or "feat. Guest Live - Remastered" is
  read as another recording, not as the studio track.
- The dialog that connects or disconnects a service keeps its purpose. When the
  answer to **Authorize with Apple** was lost although it had worked, the open
  dialog turned into "Disconnect Apple Music?". It now closes and says that
  Apple Music is connected.
- When changes had been applied without an answer and **Apply** was pressed
  again, the page said nothing. It says that the changes were applied.
- When an update takes away the row that has keyboard focus, focus goes to the
  next row, not to the top of the page.
- The messages and documents that said to restart after a change in `.env` now
  say `docker compose up -d`. A restart keeps the old values.
- When the watcher does not know the Google client, a sync says so. Before, it
  said that the session had expired, and signing in again did not help.
- `NM3U8DLRE_VERSION=none` builds the downloader without N_m3u8DL-RE, for a
  network that blocks github.com. The documented way still tried to fetch it.
- `gamdl-sync doctor` runs as `PUID`:`PGID` when they are set, as the downloader
  does. As root it called every folder writable.
- The documented ways to pin a gamdl version and to update at once work: the
  first did nothing once a setting had been saved, the second did not start a
  check.
- Replacing a track with a recording that is already in the playlist: the
  existing entry is kept and linked, nothing is added, and the old entry is
  removed (YouTube Music) or, when Apple Music is the playlist copied to,
  listed for you to remove by hand.
- A replacement record is kept for 10 minutes when the service's playlist
  read does not yet list the new track.
- A YouTube "Topic" channel title is never split at a dash: "Blue Monday -
  2011 Total Version" on "New Order - Topic" is the song "Blue Monday - 2011
  Total Version" by New Order.
- A problem track is replaced at its current place when an apply since the
  check moved it, and a problem track that an apply removed is no longer
  listed.
- When the playlist cannot be read again after an apply and only problem
  tracks are left, the changes are shown as failed, not as applied.
- A YouTube title such as "Depeche Mode - Stripped (Official Video)" on the
  artist's VEVO or "Official" channel is read as artist and song.
- "Pt. 2", "Part 2", "Part II" and "Part Two" are read as the same part
  number. A guest that both titles credit is a guest: "Unholy (with Kim
  Petras)" matches "Unholy (feat. Kim Petras)". A sharp or flat sign after a
  note letter is part of the title: "Nocturne in C# Minor" is not "Nocturne
  in C Minor". "×" separates artist names. "(With Myself)" and "(with
  Friends)" are never read as a guest.
- Replacing a problem track on an Apple Music playlist: the replacement is
  appended and the old entry is removed by hand. When Apple Music is the
  playlist copied to, the old entry, not the replacement, is listed under
  "Remove these yourself in Apple Music" until you remove it and is no longer
  a problem to decide. When Apple Music is the playlist copied from, it is no
  longer listed anywhere: remove it straight away. Choosing a
  recording that is already in the playlist adds nothing: that entry is kept
  (see above).
- Videos with non-English or compound notes ((Video Oficial), (Clip
  Officiel), (Audio Only), [Remastered in 4K]) were listed as missing although
  already in the playlist.
- Don't/Dont and &/and in titles, Ty Dolla $ign, Joey Bada$$, With Confidence
  and Lyrics Born are matched correctly. A guest such as Mix Master Mike no
  longer makes a track read as a remix.
- An automatic sync that holds back only removals says so in Activity, once,
  with the reason: too large a share of the playlist, no track matched, the
  sync leaves removals to you, or Apple Music cannot remove tracks. After a
  sync whose playlist could not be read again, Activity no longer lists
  counts of waiting changes.
- More video notes are read as the plain title ("(Offizielles Musikvideo)",
  "(Con Letra)", "(Official Animated Video)", "(Vertical Video)", "[HD
  Upgrade]"); "(prod. X)" and "w/ Guest" are read as credits. "Lyrics" and
  "Official Video" are dropped only as a trailing note or inside a bracket, so
  "Lyrics to Go" keeps its name. An artist whose name starts with "And" is no
  longer matched to the name without it.
- A version note inside a "(with …)", "(w/ …)" or "(prod. …)" bracket is
  kept, so "Song (with Guest Remix)" matches "Song (Remix)" and no longer the
  plain song; "w/o" and "w/out" are no longer read as a "with" credit; they stay part of the title; "Stay (With Me)", "The Lyrics" and
  the band "The The" are no longer taken for "Stay", "The" and "The".
- "(with …)" and "w/ …" in a title are removed as a credit only when the
  artist field of one of the two tracks names the guest. "Higher (With Arms
  Wide Open)" is no longer matched to "Higher" and added automatically; "Song
  (with Guest)" with no artist field naming Guest is listed for you to decide.
- A version note in the same bracket as a credit is always kept: "(feat.
  Guest - Reimagined)", "(with Guest Pt. 2)", "(Prod. X VIP)", Redux, Flip,
  Re-Recorded, Take 2, 8D Audio, Bass Boosted, Interlude and "Korean Ver." no
  longer match the plain song. A version in a bracket inside a bracket is kept
  too: "Song (feat. A (Live))" is "Song (Live)".
- "No Lyrics" is no longer matched to "No", and "Song (Music Only)" no longer
  to "Song".
- "Lil Nas X & Jack Harlow" is read as "Lil Nas X" and "Jack Harlow": "x"
  separates two artists only when a name follows it. Artists are also
  separated at " / ", " vs. ", "、" and "，"; "AC/DC" stays one name. "BTS
  (방탄소년단)" matches "BTS". 【 】 and 「 」 are read as brackets.
- YouTube: "Song - Sped Up", "Song - Unplugged", "Song - Reprise" and 'Song -
  From "Movie"' are read as the song and its version, not as artist "Song".
- An apply that leaves problem tracks undecided keeps the check open, so the
  playlist no longer shows "In sync" while Activity says "N to decide".
- Replacing an entry that two tracks share gives both tracks the new
  recording; before, one of them was proposed again as a track to add. A
  track that shares an entry stays matched while that entry is in the
  playlist, also after the track left the leading playlist and came back.
- Recordings found for a problem track are kept for a week.
- A YouTube title such as "!!! - Live" on the channel "!!!" is again read as
  artist and song.
- MCP: a POST whose Content-Type is not `application/json` is answered with
  HTTP 415.
- A damaged replacement record in a sync's saved memory no longer stops
  checks. Automatic syncs report a waiting by-hand removal once, not after
  every added track.
- A YouTube channel name is compared with the artist ignoring accents and
  "!". "Part"/"Pt" is read as a part number only where it cannot be a word or
  the start of a sentence; "C++" is no longer the same title as "C".
- A lock left by a stopped process is taken over at once, also when its
  process number was reused or an earlier takeover stopped midway.
- The YouTube request estimate no longer counts requests answered with a rate
  limit or a server error.
- After a successful **Apply**, keyboard focus stays on the Tracks heading
  when nothing is left to decide.

- Forced colours: the selected tab, toasts, the progress bar and the focus
  ring on the current page are visible.

- Toasts are readable in the light theme (their text was black on the dark
  panel), and their focus ring shows.
- Windows High Contrast (forced colours): switches, fields, selected options,
  the menu highlight and the current page are visible again.
- The Recording list in the changes list on a playlist's page is as wide as its field.

- Activity keeps the "no lines contain …" state while the log is not updating.

- Emptying "Playlists at a time" in Settings no longer saves 1.
- Uploading a cookies.txt whose cookies have already expired is reported as
  such instead of "Signed in".
- The top bar no longer keeps showing the last status after the web UI stops
  answering.
- Clearing the Music folder in Settings no longer saves `/playlists` as the
  Playlist folder.
- A setting that fails to save shows the reason on its own line under the row,
  so a long reason no longer squeezes the label or widens the page on a phone.
- "Playlists at a time" is sent again when its field is left after a failed
  save, and Enter in a Settings field saves without moving focus away.
- Choosing a recording in the changes list on a playlist's page keeps keyboard focus on its
  list.
- On narrow screens of middling height, sync dialogs scroll as a whole, so
  their lists are no longer reduced to a few lines above the buttons.
- The result of "Test connection" and "List models" is scrolled into view.
- Activity shows the server's reason when the log cannot be read, and no
  longer says it is updating before it has connected.
- Enter followed by leaving a Settings field no longer saves the same value
  twice.
- Settings rejects a music or playlist folder that is not a full path, and a
  folder or file pattern with an unclosed brace, in the page and on the server.
- Connecting Apple Music shows the actual reason when Apple's sign-in script
  is blocked or the authorization is cancelled.
- Activity keeps the log lines that arrive while it is paused, and loads the
  history again when the live stream connects after a failed first read.
- The changes list on a playlist's page holds "Check now" and "Apply" while a
  service is disconnected, and says when its changes are out of date after a
  failed apply.
- When a dialog scrolls as a whole, its Close button stays in view.
- Being sent to Sign in because the session ended now says so.
- The Sign in page only returns to a path on this site. A crafted link such as
  `/\example.com` no longer sends a signed-in browser to another site.
- Activity no longer shows a log line as two when it was read while still
  being written.
- Dates and counts read in English in every browser, like the rest of the text.
- In Settings, a switch changed twice in quick succession no longer shows the
  first choice again for a moment when the first save is answered.
- A failed action says what did not happen before it says why.
- Signing in with the access token works over plain HTTP. The session cookie
  was marked Secure in every production build, so a browser reaching the web
  UI as `http://host:3000` dropped it and was sent back to Sign in without a
  message. It is now Secure only when `WEBUI_BASE_URL` is https or the reverse
  proxy reports https.
- Saving a pair's options without changing any no longer clears the changes
  waiting for review. The dialog says beforehand when a save will clear them.
  (Since then the note shows only when the change would clear them; a change
  to the download switch alone clears nothing.)
- A failure that comes without a reason says what did not happen ("The sync
  was not removed. Try again.") instead of "That did not work".
- A notification no longer stays on top of a dialog that opens after it. An
  error comes back when the dialog closes. Escape puts notifications away.
- Notifications sit in the corner on wide screens and clear of the content in
  short windows. Their second line is readable in the dark theme. (Since
  round 14, on a screen less than 700 pixels high or 360 wide, they are
  shown under the top bar.)
- A long decision model name is cut short instead of running over "Edit".
- The original-release verdict colours only its icon, like every other status.
- A removed playlist no longer reappears for a moment while it is being removed.
- A Settings field emptied while its earlier save was on its way keeps its error.
- An empty downloader log shows "Nothing logged yet" instead of a blank box.
- A link cannot put its own sentence into the YouTube Music connection message.
- Being sent to Sign in keeps the query of the page that was asked for.
- A malformed decision model base URL is reported under its field.
- The changes list on a playlist's page no longer offers Apply for changes
  older than 30 minutes, which the server refuses. It says to select Check now
  first.
- Removing two playlists in quick succession no longer brings one of them
  back for a moment.
- An error notification that was put away stays away. A focused notification
  shows a focus ring, and a newer one no longer hides an older one.
- An answer that is not the web UI's, such as a proxy's sign-in page, is
  reported instead of showing empty pages.
- In the changes list on a playlist's page on a small screen, the result of an
  action is scrolled into view. How to undo Never add or Keep this recording is
  said after one has gone through. (Since then the page is not scrolled to it,
  and a line under “Changes and decisions” says how to undo remembered
  decisions.)
- After a playlist is added, its row shows the download starting within seconds.
- The dialog Close button is dimmed while a request keeps the dialog open.
- The interval settings are selects. Arrow keys in a segmented setting save
  once, where they stop.
- Buttons at work all say what they are doing ("Saving…", "Adding…").
- An unknown address shows a "Page not found" page with a way back.
- On a phone, the Add playlist error sits under the field, above the button.
- A notification shown as a dialog closes with Escape can be put away again
  and is no longer shown twice.
- The changes list on a playlist's page no longer moves focus or scrolls
  when the page refreshes.
- A failed playlist removal no longer takes focus from a field being typed in.
- A late status answer no longer brings a removed playlist back.
- An action answered by something other than the web UI keeps the advice to
  check the address and any proxy.
- Intervals read "1 hour" and "1.5 days", never "60 minutes" or "1.0 days".
- The browser's status bar colour follows the theme chosen in the app.
- "Keep tools updated" says what it installs.
- Activity no longer shows the end of the log twice: the live stream is the
  one source of the history, and the 10-second read replaces it only when the
  stream cannot be opened.
- Text typed into a Settings field while an earlier save of it is still
  running is no longer overwritten when that save answers.
- A music folder that is not a full path is reported once, and the playlist
  folder that follows it goes back to the stored one.
- Sign in shows that it is working, says when the web UI cannot be reached,
  and reports an empty token under the field.
- Keyboard focus is kept after connecting or disconnecting a service.
- A dialog that scrolls as a whole has a clear strip behind its Close button,
  and does so in any window under 36rem tall.
- Long names without spaces wrap in dialog titles and in Recent changes.
- "24 hours ago" and "60 minutes ago" are no longer shown next to "yesterday"
  and "1 hour ago".

### Security

- **Host check when no sign-in is set.** Without `WEBUI_AUTH_TOKEN` or
  `WEBUI_USERNAME`/`WEBUI_PASSWORD`, the web UI answers only requests whose
  `Host` is an IP address, a name with no dot (`localhost`, `nas`, a compose
  service name), a name ending in `.local`, `.lan`, `.home`, `.internal`,
  `.localhost`, `.home.arpa` or `.ts.net`, the host of `WEBUI_BASE_URL`, or a
  name in the new `WEBUI_ALLOWED_HOSTS` (comma-separated; `*` turns the check
  off). Other hosts get HTTP 421 with an explanation. This stops another
  website from reaching the UI through the browser by DNS rebinding. If you
  open the UI under a public domain without a sign-in, set `WEBUI_BASE_URL`
  or `WEBUI_ALLOWED_HOSTS`.
- **The host check also covers `X-Forwarded-Host` and `Forwarded`.** Every
  name in `X-Forwarded-Host`, and every `host=` in a `Forwarded` header, must
  pass the same list, so a proxy that replaces `Host` does not let an unlisted
  name through. With a sign-in set, the host check is not made. A name with characters a
  browser cannot send is refused. A trailing dot on an allowed name is
  accepted.
- **Failed sign-ins are slowed.** After 10 wrong tokens or passwords, none is
  checked for 60 seconds, a correct one included: HTTP 429 with `Retry-After`
  and the body `{"error": …}`. A browser that is already signed in is
  not affected: its session cookie is checked first. The cookie is now a
  signature made with a key kept in the config folder, not the token itself,
  so everyone signs in once more after this update. All senders share one
  count. With the new
  `WEBUI_TRUST_PROXY=1`, the count is per client, taken from the last entry of
  `X-Forwarded-For` (the one the reverse proxy adds). The checks of one sender are made one
  after another, so many sent at once are not all checked, and a right one is
  never counted. The count is cleared only after 10 minutes without a wrong
  one; until then each further wrong one starts another 60-second wait. A
  correct sign-in does not clear it.
- **Sign out.** A browser that signed in with the access token has a **Sign
  out** button under **Settings → Status → This browser**. With a user name
  and password alone the row is not shown, because the browser keeps the
  password and would sign in again.
- **Sign-in form behind a reverse proxy.** The token sign-in form now posts to
  a plain route (`/sign-in/submit`). It makes no host check, so a token
  sign-in works under any host name. Its cross-site check passes when the
  browser sends `Sec-Fetch-Site: same-origin`; without that header, when the
  host of `Origin` equals `Host` or the first name in `X-Forwarded-Host`, or
  `Origin` is the address in `WEBUI_BASE_URL`. So the form works when the
  proxy replaces `Host`. Before, it failed there.
- **Request bodies are capped.** At most 100 KB, and 1 MiB for a `cookies.txt`
  upload. A larger body is refused; an upload is refused before it is read.
- **Agents get 12 searches an hour.** `find_replacements`, `search_recordings`
  and `search_service` share the count, so an agent cannot use up the YouTube
  allowance your own checks need.
- **MCP batches are limited.** A batch holds at most 20 messages, and they are
  answered in order, one at a time.
- **The decision model cannot clear a blocked word.** A recording whose title,
  artist or album contains a blocked word stays flagged whatever the model
  answers. A recording the built-in checks flagged and the model cleared is
  shown as passing, but an automatic run does not add it; it waits for you.

### Interim builds (screens since replaced)

These changes and fixes were made to screens that this release then replaced:
the Library page, the Playlist sync page with its pair rows, and the Review,
Compare and Create pair dialogs.

- Library: the summary tiles were removed in favour of one line above the
  list; each playlist shows its state in words; a failed add is explained
  under the link field and the link stays typed.
- Playlist sync: pairs come first once both services are connected;
  connections come first until then.
- The navigation marks Playlist sync when a pair has changes waiting or a
  failed check.
- While a check or another action runs, Create pair waits to load its
  playlist lists, and Save options and Remove pair are held with a sentence;
  before, they answered "Another check or change is still running".
- Compare says when its pair is being checked, and shows the result afterwards.
- A failed apply whose reason is stored only with the saved changes is
  labelled "last apply failed" on the row.
- Two status lines in a pair row no longer run together on one line.
- Opening a row menu puts toasts away, so one cannot cover the menu.
- Every pair created while another action runs gets its first check, in turn,
  also when the read at the end of that action fails. A waiting row says so.
- A pair row whose changes failed to apply no longer says its last check failed.
- Row status lines ("Checking…", "Pausing hourly checks…") are announced by
  screen readers.
- Library rows start at the edge of their rule, like every other list.
- A check or pause started from a pair's menu shows on that pair's row, and a
  pair created while another action runs is checked when it ends.
- Playlist sync runs one action at a time, so a check started from Compare or
  after creating a pair can no longer clear another check's "Checking…" state.
- Compare no longer says a pair "has not been checked yet" when its checks
  ran and failed; it shows the reason.
- A check that finishes on one pair no longer replaces a dialog that is open
  for another pair.
- A "Check now" that fails inside the Review dialog closes it and reports on
  the page. The Playlist sync page no longer ignores later errors after that.
- A failure that arrives while another Playlist sync dialog is open is shown
  once that dialog closes.
- The Remove pair confirmation can be cancelled while another pair is checked.
- The Playlist sync page says when it has stopped updating.
- Playlist sync messages are no longer placed behind an open dialog, where
  they were neither seen nor read out. They appear when the dialog closes and
  are scrolled into view.
- A failed check is shown once, on the pair's row, instead of also in a banner
  above it.
- Playlist sync reports the outcome of an action in a notification at the
  corner of the screen, as Library does, so it is seen wherever the page is
  scrolled. An error stays for 10 seconds and names the pair. One raised while
  a dialog is open appears when the dialog closes.
- "Reload playlists" in Create pair keeps focus and shows that it is working.
- Create pair and Compare give their own reason when their data cannot be read.
- A check of one pair no longer holds Review, Manage and Create pair.
- Review can be closed while another pair is being checked, and says that
  its actions wait for that check.
- On narrow phones a pair's button and menu share one line, with the problem
  count under them. The decision model's Model field takes the full width.

## 2.0.0

A rewrite of the downloader and the web UI. Existing installs upgrade with
`git pull && docker compose up -d --build` — see [docs/MIGRATION.md](docs/MIGRATION.md).

### Fixed

- **Settings the UI showed had no effect.** Quality, lyrics format, cover art,
  overwrite and the folder templates were displayed, saved, and never passed to
  gamdl. All of them now reach the command line, and there is a test per setting
  asserting it.
- **Playlist files never shrank.** gamdl updates its `.m3u` in place and never
  truncates, so a track removed upstream stayed in the local playlist forever.
  Files are now regenerated from scratch every cycle.
- **Playlist files could be the wrong file.** The old code found gamdl's output
  by scanning the library for recently-modified `.m3u` files and taking the
  first match — which picks the wrong playlist whenever two sync close together.
  The output path is now computed exactly, by reproducing gamdl's own sanitizer.
- **A settings change needed a container restart.** gamdl's arguments were built
  once at startup, so later edits to the output location or download mode were
  ignored until the container was recreated.
- **`docker stop` always took the full kill timeout.** The entrypoint ran as PID
  1 with no signal handling. SIGTERM is now honoured within about a second.
- **Concurrent writes could corrupt shared state.** The daemon and the web UI
  both read-modify-write the same JSON files with no atomicity or locking. All
  writes are now temp-file + rename under an advisory lock.
- **A playlist with `{` in its name aborted its own download.** gamdl renders
  templates through `string.Formatter`; braces are now escaped.
- **Catalog playlists all got the same collision suffix.** The short-id regex
  backtracked on hyphenless `pl.<id>` forms and captured a single character.
- **`SAFE_FILENAMES=true` deleted accented letters** instead of folding them
  (`café` became `caf`, now `cafe`).
- **A failed sync could replace a complete playlist with a truncated one.** A
  run that produces fewer tracks than the file already on disk is now rejected
  and reported as partial.
- **A corrupt N_m3u8DL-RE download could crash-loop the container**, and a build
  that failed to fetch it shipped anyway because of a `|| true`.

### Security

- **Removed the Docker socket mount from the web container.** It was there so
  the UI could run `docker restart` and `docker logs`; that mount grants root on
  the host. "Sync now" is now a control file the daemon watches, and logs are
  read from a shared file. Nothing in the stack requires the socket.
- Optional authentication via `WEBUI_AUTH_TOKEN` or `WEBUI_USERNAME`/`WEBUI_PASSWORD`.
- Credentials are redacted from log output before it is written.
- Cookie files are written owner-only; existing ones are tightened on upgrade.
- `.env` and `config/` are excluded from the Docker build context.
- Release workflows no longer interpolate third-party strings into shell.

### Added

- `gamdl-sync doctor` — diagnoses cookies, binaries, permissions and playlists,
  and names the fix for each problem.
- Live per-playlist progress, and a status banner that surfaces the one thing
  blocking downloads.
- Cookie expiry detection, with a warning a week ahead.
- `PUID`/`PGID` support on both containers.
- `concurrency` — sync several playlists at once.
- Playlist files are now UTF-8 `.m3u8` with `#EXTM3U`, `#PLAYLIST` and `#EXTINF`
  metadata read from the audio tags.
- Playlist files no configured URL claims are moved to `.trash` rather than left
  to accumulate.
- CI: lint, type-check, unit tests, shellcheck and image builds. Multi-arch
  GHCR releases gated on those checks. A weekly job that watches for new gamdl
  releases.

### Changed

- The downloader is a Python package rather than 731 lines of bash. The bash
  spawned a fresh interpreter for every helper call — dozens per playlist per
  cycle.
- `AUTO_UPDATE_GAMDL` now defaults to `true`. Apple changes its web player often
  enough that a pinned gamdl stops working within weeks; a failed upgrade
  verifies itself and rolls back.
- N_m3u8DL-RE is pinned by default so a build does not depend on the GitHub API
  being reachable. `NM3U8DLRE_VERSION=latest` opts into resolving the newest.
- Temp files moved to a named volume instead of the container's writable layer.
- `;` in a playlist name maps to `；` rather than being replaced with `_`.
- Compose no longer hard-codes values that shadow `.env`. Every documented knob
  works again.
- `config/settings.json` and `config/playlists.txt` are no longer tracked in git;
  `.example` files are shipped instead, so `git pull` cannot fight your config.
- `config/webui.env` is removed. It was written on every save and never read.

### UI

- The sidebar collapses to a labelled icon rail, and remembers its state across
  loads.
- Navigation is no longer duplicated between a sidebar and a tab bar; the four
  destinations are real routes with working back/forward and deep links.
- Apple HIG type ramp and 8pt spacing, on the system font stack — no webfont
  fetch, so builds work offline, and emoji in playlist names render.
- Translucent frost surfaces on the chrome, with an opaque fallback where
  `backdrop-filter` is unsupported.
- No theme flash on load.
- Accessibility: labelled icon controls, visible focus, keyboard-reachable file
  upload, status conveyed by icon and text rather than colour alone, AA contrast
  in both themes, and `prefers-reduced-motion` honoured.
- Deleting a playlist asks first and names it.
- Toasts replace the hand-rolled banner; failures always surface a reason.
- Polling adapts to activity and pauses on a hidden tab; the log view streams.
- Saving after a failed settings load is blocked, so an outage cannot overwrite
  your configuration with defaults.

## 1.0.0

Initial release.
