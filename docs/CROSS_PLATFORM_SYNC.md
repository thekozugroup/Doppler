# Apple Music ↔ YouTube Music playlist sync

Open **Playlist sync** in the navigation. Connect both accounts, choose an existing
playlist on each service, and choose which one leads. Different pairs can lead
from different services.

The watcher checks enabled pairs hourly and saves a preview. **Check now** runs
the same check immediately. The preview has two tabs:

- **Changes**: tracks to add to and remove from the following playlist. Each
  addition shows the recording that would be used and whether it passed the
  library rules. You can choose a different recording, keep a flagged
  one, or skip the track. Decisions are remembered on later checks.
- **Problems**: entries that are no longer available, entries the service
  changed to a different recording, and entries already in a playlist that are
  against the library rules. **Find a replacement** searches the service;
  **Replace entry** adds the chosen recording in the same position and removes
  the old entry where the service's API allows it.

**Apply** reads both playlists again before writing. If either changed, the
preview must be refreshed. A preview expires after 30 minutes.

**Compare playlists**, in each pair's menu, shows both playlists side by side
as of the last check: tracks missing from the following playlist, tracks only
on it, and tracks in a different order. It makes no API calls.

## Applying changes automatically

Each pair has an **Applying changes** option:

| Option | What the watcher applies | What still waits for you |
| --- | --- | --- |
| Review everything (default) | Nothing | Everything |
| Add verified tracks automatically | Additions with a confident match that pass the library rules | Uncertain matches, flagged recordings, all removals |
| Add and remove automatically | The above, plus removals | Uncertain matches, flagged recordings, and all removals when one check would remove more than a quarter of the playlist (and more than five tracks) |

Automatic applying never replaces a playlist entry and never writes to the
leading playlist. "Add and remove" is not offered when Apple Music follows,
because Apple's API cannot remove playlist tracks.

## Library rules

The rules say what a recording has to be to belong in your playlists. Set them
under **Settings → Sync services → Library rules → Edit**. A recording that
breaks a rule is listed for you to decide on. Nothing is added, replaced or
removed because of a rule alone.

| Part | What it does | Needs the decision model |
| --- | --- | --- |
| Start from | Four presets: **Original releases only** (default), **Studio versions** (compilations allowed), **Original artist** (only covers, karaoke and altered audio flagged), **Anything** | no |
| Flag these recordings | One switch per kind, listed below | no |
| Released between | A first and last year. Judged by the date the service gives | no (the model also judges by the song's original year) |
| Blocked words | Whole words or phrases in the title, artist or album | no |
| Your own rules | Up to 20 rules in plain words, such as "No Christmas songs" | yes |

The kinds of recording, each with its own switch:

| Kind | Examples |
| --- | --- |
| Compilation album | Greatest Hits, Best Of, Essentials, Anthology, NOW, Various Artists. On Apple Music, also any album Apple marks as a compilation |
| Live recording | Live at…, Unplugged, session recordings, live albums |
| Remix | Remix, Extended Mix, Club Mix, DJ mix albums |
| Cover or karaoke | Karaoke, Tribute, "made famous by" |
| Re-recording | Re-recorded, "Taylor's Version", "2011 Version" |
| Demo or outtake | Demo, alternate take, rehearsal |
| Instrumental or a cappella | Instrumental, backing track |
| Alternate arrangement | Acoustic, stripped, piano version |
| Altered audio | Sped up, slowed, nightcore, 8D |
| Clean (censored) version | Off by default. "(Clean)", or a track Apple marks as clean |

Remasters, deluxe reissues, radio edits and single versions are not flagged:
they are the same recording. When a service offers the same recording on its
album and on compilations, the one that follows the rules is chosen, and the
earliest release date breaks remaining ties. If two releases cannot be told
apart, you choose.

The built-in checks read titles, album names and dates, so they can be wrong
in both directions. An original album with "Live" or "Hits" in its name is
flagged; a compilation with a plain name is not. A reissue can carry a later
date than the song. Keep a wrongly flagged recording with **Keep this
recording**, or turn the rules off for one pair in **Sync options**.

Saving new rules discards pending previews and the decision model's remembered
verdicts, so the next check of each pair judges everything under the new rules.

**Release data.** Apple Music supplies album and release date for every track.
The YouTube Data API supplies them only for label-delivered tracks (the ones
whose description starts "Provided to YouTube by"). Other videos have a title
and channel only, so the checks have less to work with.

## Search and replacements

| Where | What is searched |
| --- | --- |
| A track to add | Apple Music: the recording's ISRC, then title and artist, then the title without version notes such as "(Live)". YouTube Music: artist and title, ten results |
| A flagged entry on Apple Music | Searched during the check. The recording that follows the rules is preselected as **Suggested**; with a decision model, the model picks it |
| A flagged entry on YouTube Music | Searched when you select **Find a replacement**, to spare the daily allowance |
| **Search for another** / **Search by name** | Any words you type, on the service concerned. With the field empty, a wider search for the track itself |

Results from a typed search join the list; they do not replace it, and the
chosen recording stays chosen. A replacement is made only when you select
**Replace entry**.

**YouTube allowance.** Google gives each project 10,000 units a day and one
search costs 100. The app counts what it uses (an estimate: it cannot see
other use of the same project) and Settings shows how many searches are left.
Searching stops 500 units short of the allowance so approved changes can still
be written. Tracks not searched for are listed as such and are searched by the
first check after the allowance resets at midnight Pacific time. Search results
are kept for a week, so a track waiting for a decision does not cost a search
on every hourly check. Set `YOUTUBE_DAILY_QUOTA` if Google raised your allowance.

## Decision model

A language model fills the gaps: it recognises a compilation with an innocent
name, clears an original album the checks flagged, applies the rules you wrote
in your own words, and picks the replacement for a flagged recording. Under
**Settings → Sync services**, choose **Set up** next to **Decision model**.

| Field | Notes |
| --- | --- |
| Provider | Presets: OpenRouter, OpenAI, Anthropic, Google Gemini, Groq, Together AI, Mistral, xAI, DeepSeek, Ollama, LM Studio. **Custom endpoint** takes any URL that implements `/chat/completions`. |
| Base URL | Usually ends in `/v1`. For a model on the Docker host, use the host's address, not `localhost`. |
| API key | Stored in `CONFIG_DIR/bridge/ai.json` (mode 0600). Never returned to the browser. Changing the base URL discards it. |
| Model | A small, fast model is enough. **List models** fills suggestions from the endpoint. The preset values are starting points; model names change, so check your provider's list. |

**Test connection** sends one known compilation track and reports whether the
model flagged it.

What the model can and cannot do:

- It receives your rules and, per recording, title, artist, album, release
  date and duration. Nothing else leaves the server, and each recording is
  sent once per pair; the verdict is remembered until the rules change.
- It can confirm a recording, flag it, or point at another candidate that the
  music service already returned. A switched or suggested candidate must also
  pass the built-in checks.
- It cannot add a recording the service did not return, and it never writes to
  a playlist. Replies that are malformed or below 70% stated confidence are
  ignored, and the built-in checks stand.
- If the endpoint fails, the check continues on the built-in checks alone and
  the preview says so.
- At most 60 recordings are sent per check; a large playlist is covered over
  several hourly checks.

A model's knowledge of releases is not a database. Treat a verdict as a strong
hint, and use **Keep this recording** when you know better.

## Downloads and Navidrome

Turn on **Download the Apple Music playlist** for a pair to add its Apple
playlist to the downloads. The downloader then keeps the files and the playlist's
`.m3u8` current, regenerating it whenever the playlist changes, and is told
immediately when a sync changes that playlist instead of waiting for its next
cycle. A private library playlist is downloaded through the downloader's
cookies; the same Apple account must be signed in there.

To have Navidrome pick up changes at once, point its music folder at the same
directory and set, in `.env`:

```sh
NAVIDROME_URL=http://navidrome:4533
NAVIDROME_USER=your-user
NAVIDROME_PASSWORD=your-password
```

After a cycle that changed a playlist file, the downloader calls Navidrome's
`startScan`. The downloader container must be able to reach that URL (same
Docker network, or the host's address). Navidrome imports `.m3u8` files found
in the music folder when it scans.

## Account setup

Downloader cookies authorize downloads only. They do not authorize playlist edits.
No account credentials are bundled with this project.

### Apple Music

1. Enable MusicKit for an identifier in your Apple Developer account and create
   a MusicKit key. Generate a signed developer token using Apple's instructions:
   <https://developer.apple.com/documentation/applemusicapi/generating-developer-tokens>.
2. In Playlist sync, select **Connect** for Apple Music, enter the developer
   token, and continue to Apple's MusicKit authorization. An active Apple Music
   subscription and permission to access the library are required.
3. Renew the developer token and reconnect when it expires. The private signing
   key stays with you; this application never asks for it.

The developer token must be available to MusicKit in the browser by design.
The Music User Token is obtained by MusicKit and sent to the server over the
same origin. Neither token appears in the status API or activity log.

### YouTube Music

1. Create a Google Cloud project and enable **YouTube Data API v3**.
2. Configure the OAuth consent screen. If the app is in testing, add your Google
   account as a test user. Testing refresh tokens can expire after seven days.
3. Create an OAuth **Web application** client. Register this redirect URI,
   substituting the actual origin where you access Gamdl:
   `https://your-gamdl-host/api/bridge/oauth/callback`.
   For local development, `http://localhost:3000/api/bridge/oauth/callback` works.
4. Set `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, and `WEBUI_BASE_URL` in the
   server's secure environment settings or local, untracked `.env` file.
   `WEBUI_BASE_URL` must be the same origin used in the browser. Restart the web
   UI and watcher after changing these values. For native Next.js development,
   put these variables in `webui/.env.local` and also export them when starting
   the watcher, which does not load Next.js dotenv files.
5. Select **Connect** for YouTube Music and authorize with Google.

This uses the supported YouTube Data API, not an unofficial YouTube Music API.
It accesses playlists on the linked YouTube channel. YouTube Music's generated
mixes, radio, uploads, subscriptions, and liked-song libraries are outside this
workflow. Some YouTube playlists may not appear in YouTube Music. Use owned,
editable music playlists on the same channel. No Spotify or Soundiiz credentials
are required. Search calls consume YouTube API quota (typically 100 units each).
When a check reaches the API quota, pause the pair or wait for the quota to
reset before checking again. Reconnecting the account does not reset it.

## Supported changes and limits

| Leads → follows | Add tracks | Remove tracks | Replace an entry |
| --- | --- | --- | --- |
| Apple Music → YouTube Music | Yes | Yes | In place on YouTube; on Apple the replacement is appended and the old entry is removed by hand |
| YouTube Music → Apple Music | Yes | Manual: Apple's public API has no playlist-track removal endpoint | As above |

When Apple Music follows, choose **Additions only** for uninterrupted syncing.
With **Additions and removals**, the preview lists removals but blocks applying
until those removals are made in Apple Music and the pair is checked again.

The sync covers track membership, including repeated tracks. It does not rename
playlists, synchronize artwork or descriptions, or reorder tracks; order
differences are shown in **Compare playlists** only. New tracks are appended in
the leading playlist's order. Create both playlists in their services before
pairing them. A playlist cannot take part in a conflicting pair; this prevents
feedback loops.

Matching: an exact ISRC match takes priority. Otherwise the title must match
(ignoring featured-artist and remaster notes) and the lead artist of one side
must be credited on the other, with no known duration conflict. Live, remix and
cover versions never match the studio recording. Uncertain results need your
choice. A track with no result can be skipped.

Unavailable entries (deleted or private videos, withdrawn Apple tracks) stay in
the snapshot and are listed under **Problems**. If the pair was checked before
the entry disappeared, its previous title is shown and it still lines up with
its counterpart. If an unavailable entry on the leading playlist cannot be
identified, removals are held back for that check.

Search results are remembered for a week and matches indefinitely, so a repeat
check costs YouTube quota only for tracks it has not seen. A first check of a
long playlist can still exhaust the daily quota (a search costs 100 units of
the default 10,000); check again the next day and it continues.

Writes happen sequentially, additions before removals. A service failure records
the completed counts and stops. There is no distributed transaction or rollback
across the service APIs. Check again after a failure rather than replaying the
old preview. Concurrent edits during the apply operation cannot be locked at the
music provider; avoid editing the following playlist while applying.

## Running and storage

Docker Compose starts `playlist-sync` alongside the existing web UI and downloader.
For native development, use Node **22.18+**, then in `webui/`:

```sh
export CONFIG_DIR=/absolute/path/to/Gamdldocker/config
npm run dev -- --hostname 127.0.0.1
# In a separate terminal with the same CONFIG_DIR and Google environment:
npm run sync:watch
```

When an HTTP proxy is required, export `NODE_USE_ENV_PROXY=1` together with
the provided `HTTP_PROXY`, `HTTPS_PROXY` and `NO_PROXY` settings before starting
Node. Configure its trusted CA with `NODE_EXTRA_CA_CERTS` when needed. The cloud
environment's saved initialization script handles these settings without
disabling certificate verification.

The worker only needs to run for scheduled checks. Manual checks and applying
previews work through the web UI without it. The original local-download daemon
is independent of playlist-to-playlist sync.

State, the last 100 results, account tokens, the decision model settings (`ai.json`), the library rules
(`rules.json`), the YouTube request count (`quota.json`)
and each pair's last snapshot and match history (`pairs/`) are stored under
`CONFIG_DIR/bridge/`. Files use mode 0600; the directory uses 0700. Keep backups
private. Disconnecting removes the local credential; revoke app access at the
provider to invalidate the remote authorization too. All existing web UI
authentication and cross-site-write protections apply to the new endpoints.
Set web UI authentication and HTTPS for access beyond loopback.

The operation lock fails closed if a process crashes during an operation. If
the UI reports that another operation is running after a restart, stop the web
UI and watcher, verify no sync operation remains, remove only
`CONFIG_DIR/bridge/.operation-lock`, and restart. A preview left in `applying`
state cannot be replayed; run a fresh check.

The decision model additionally needs the endpoint you configure.

Required network destinations: `accounts.google.com`, `oauth2.googleapis.com`,
`www.googleapis.com`, `api.music.apple.com`, `js-cdn.music.apple.com`, and Apple's
MusicKit authorization destinations under `music.apple.com` and `itunes.apple.com`.

## Validation

`npm test` includes provider-independent sync tests for matching, duplicate
counts, preview-only reads, stale previews, sequential partial failures,
single-use approval, private credential files and fail-closed locking, plus the
library rules, search limits, suggested replacements, automatic applying and its removal limit, withdrawn
entries, entry replacement, the comparison, and validation of the model's replies.
The decision model has not been run against a live endpoint in these tests. Live
account authorization and real remote writes require your own configured accounts.
