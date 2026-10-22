# Apple Music ↔ YouTube Music playlist sync

Open **Playlist sync** in the sidebar. Connect both accounts, choose an existing
playlist on each service, and choose which service is the source for that pair.
Different pairs can have different sources. The source is never written to.

The watcher checks enabled pairs hourly. It saves a preview; it never applies
remote changes automatically. **Check changes** runs the same check immediately.
Open the preview, resolve any uncertain recordings, and select **Apply changes**.
Both playlists are read again before writing. If either changed, the preview
must be refreshed. A preview expires after 30 minutes.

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

| Source → destination | Add tracks | Remove tracks |
| --- | --- | --- |
| Apple Music → YouTube Music | Yes, after review | Yes, after review |
| YouTube Music → Apple Music | Yes, after review | Manual: Apple's public API has no playlist-track removal endpoint |

For an Apple Music destination, choose **Additions only** for uninterrupted
review-and-apply. With **Additions and removals**, the preview lists removals but
blocks applying until those removals are made in Apple Music and the preview is
refreshed. It does not silently claim a full mirror succeeded.

The sync covers track membership, including repeated tracks. It does not rename
playlists, synchronize artwork or descriptions, or reorder existing tracks.
New tracks are appended in source order. Create destination playlists in their
service before pairing them. A playlist cannot participate in a conflicting
pair; this prevents feedback loops.

Exact ISRC matches take priority. Otherwise the title and artist must match,
with no ambiguous candidate or known duration conflict. Live, remix, and cover
versions remain distinct. Uncertain results require a manual recording choice.
No result blocks applying; correct/remove the track on the source service and
check again. Unavailable YouTube entries block the snapshot so they cannot
accidentally cause removals.

Writes happen sequentially, additions before removals. A service failure records
the completed counts and stops. There is no distributed transaction or rollback
across the service APIs. Check again after a failure rather than replaying the
old preview. Concurrent edits during the apply operation cannot be locked at the
music provider; avoid editing the destination while applying.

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

State, the last 100 results and account tokens are stored under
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

Required network destinations: `accounts.google.com`, `oauth2.googleapis.com`,
`www.googleapis.com`, `api.music.apple.com`, `js-cdn.music.apple.com`, and Apple's
MusicKit authorization destinations under `music.apple.com` and `itunes.apple.com`.

## Validation

`npm test` includes provider-independent sync tests for matching, duplicate
counts, preview-only reads, stale previews, sequential partial failures,
single-use approval, private credential files and fail-closed locking. Live
account authorization and real remote writes require your own configured accounts.
