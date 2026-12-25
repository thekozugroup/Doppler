# Architecture

[Configuration](CONFIGURATION.md) · [Playlist sync](CROSS_PLATFORM_SYNC.md) · [MCP](MCP.md) · [Testing](#testing)

[Compose](../compose.yaml) runs three services from two local images.
The project and image names still use `gamdl` for existing installations.

| Service | Process | Access |
| --- | --- | --- |
| `webui` | Next.js 16 on Node.js 26 | UI, API and MCP on port 3000. Shared configuration and read-only music |
| `playlist-sync` | Node.js 26 running `lib/bridge/worker.ts` from the web image | Scheduled playlist checks. Shared configuration |
| `gamdl-downloader` | Python 3.14 running `gamdl_sync` | Shared configuration, private Apple session, music and temporary storage |

Only the UI publishes a port. The default bind address is `127.0.0.1`.
No service needs the Docker socket. See [Security](../SECURITY.md) for
the files that hold credentials and how to protect them.

## Shared files

`./config` on the host maps to `/config`. The containers use the same
`PUID` and `PGID`. Keep both unset to retain the original root default.
The UI and sync worker have an empty read-only mount over `/config/.gamdl`.

| File in `/config` | Purpose |
| --- | --- |
| `settings.json` | Saved settings override environment values, then built-in defaults |
| `playlists.txt` | Download URLs. One per line. Blank lines and comments are ignored |
| `playlist-overrides.json`, `playlist-name-cache.json` | Owner names, remembered titles and filenames |
| `playlist-status.json` | Progress, counts, last result and playlist path for each URL |
| `control/sync-now` | Request one or more downloads, or all when no URLs are named |
| `logs/downloader.log` | Rotating log used by Activity and MCP |
| `.download-account.json` | Only the download sign-in state, with no identifiers or secrets |
| `.downloader-heartbeat`, `.playlist-sync-heartbeat` | Local health checks for the two background processes |
| `bridge/` | [Playlist sync storage](CROSS_PLATFORM_SYNC.md#running-and-storage) |
| `mcp.json`, `.session-key` | Agent write permission and web session signing key |

Shared status and settings writers create a temporary file in the same
directory, flush it and rename it into place. Read-modify-write operations
use exclusive lock files in [state.py](../downloader/gamdl_sync/state.py)
and [fsx.ts](../webui/lib/fsx.ts). The sync engine has a separate operation
lock. The downloader also holds an advisory file lock while using its account.

## Download cycle

1. [The daemon](../downloader/gamdl_sync/daemon.py) runs one-time migrations
   at startup. Each cycle reloads settings, checks for a due update and
   reads download requests and the configured playlist list. Requests that
   arrive during a cycle run after it. A targeted request keeps all other
   playlists in the naming and cleanup plan.
2. [The account check](../downloader/gamdl_sync/account.py) takes
   `.gamdl/.doppler.lock`. A missing, expired or inaccessible session pauses
   work before indexing, renaming, downloading or cleaning up playlists.
   Previous counts and paths are retained.
3. [The first scan](../downloader/gamdl_sync/media_index.py) runs
   `gamdl --config … database scan --directory …`. The scanner reads local
   tags and registers existing paths in `.gamdl/media-v5.sqlite3`. A marker
   records the scanned library root after success. Older databases stay
   untouched. A scan error stops the cycle before any download.
4. Resolve names from overrides, cached names and URL slugs. Reserve names
   case-insensitively across the library. A short suffix distinguishes
   collisions. Stage renames before moving files to their destinations.
   The display title can contain characters unavailable in a filename.
5. Run one `gamdl rip` process per playlist. The upstream account lock lasts
   for the process lifetime. Track concurrency is configurable from 1 to 8.
6. Validate and publish the playlist. Save status and cache file tags.
   Unclaimed playlists can move to `.trash/`. Request a Navidrome scan
   if the playlist files changed and the server is configured.
7. Sleep until the next check, a control request or a signal. The downloader
   reports its current state and time since progress. The sync worker
   writes a separate timestamp every 30 seconds. Neither health check
   contacts a music service.

### Apple sign-in

**Settings → Apple Music sign-in for downloads** opens `/account` in its
own window. The [terminal command](MIGRATION.md#sign-in-again-for-downloads)
switches to the configured user and runs interactive `gamdl auth`. The
browser form uses the same gamdl account API in a separate process.

1. [The web route](../webui/app/api/account/route.ts) requires a signed
   browser session and a same-origin JSON POST on localhost or configured
   HTTPS. An open UI, a bearer token or an MCP connection cannot use it.
2. [The web server](../webui/lib/download-login.ts) connects to
   `/run/doppler/auth.sock` in a local volume mounted read-only on the UI.
   The sync worker and trial have no mount. [The downloader](../downloader/gamdl_sync/web_login.py)
   checks the peer's user ID and acquires the account lock before the web
   server forwards credentials.
3. An [isolated worker](../downloader/gamdl_sync/auth_worker.py) in the
   active gamdl environment reads the input from that socket. It has no
   console output. Replies contain only fixed status values. A verification
   request stays in memory for up to two minutes, tied to a random ID held
   by that window. Cancelling closes the socket and stops the worker.
   The SDK writes intermediate snapshots to a private temporary directory
   on the downloader's in-memory `/dev/shm` mount.
   A successful exchange with the window still connected replaces the
   saved session. A failed or abandoned attempt leaves it in place.

The private session is `.gamdl/apple-auth.json`. The folder has mode
`0700` and the file `0600`. Only a successful sign-in sets `signed-in`.
The SDK can leave a device file after a cancelled login or logout, so the
presence of a file alone is insufficient. The next download checks the
session with Apple. A recognized sign-in failure marks it `expired`.

### Running gamdl

[gamdl_runner.py](../downloader/gamdl_sync/gamdl_runner.py) checks the major
version and the help output for `rip`, `auth` and `database scan`. Global
options precede the subcommand. Downloads use `gamdl --no-config rip`
with explicit paths, templates, quality and session. Only a small set of
environment variables reaches gamdl. The daemon never imports its Python API.

[gamdl_output.py](../downloader/gamdl_sync/gamdl_output.py) parses the final
counts, item failures, unavailable tracks and finalization errors. A zero
exit without a valid summary cannot establish success. The log receives
selected progress and error messages. Raw CLI output can contain private
addresses or account details.

[updater.py](../downloader/gamdl_sync/updater.py) checks for stable
`gamdl[widevine]>=5,<6` releases. It installs a candidate in a separate
environment under `/opt/gamdl-updates`, checks its dependencies, CLI and sign-in API,
then switches the active link. A failed check keeps or restores the
previous installation locally. Recreating the container starts from the
image version. [The release watch](../.github/workflows/README.md) also
checks for new releases.

### Publishing a playlist

Each attempt starts with an empty `_doppler-staging/run-…/` folder under
the library. gamdl writes `tracks.m3u8` there. A new file avoids stale
entries from a previous, longer playlist. The short, fixed path fits
gamdl's UTF-8 byte limit. Album files go directly to the music library.

[m3u.py](../downloader/gamdl_sync/m3u.py) reads the staged entries in
playlist order, including intentional repeats. It resolves paths inside
the library and writes relative paths, `#EXTM3U`, `#PLAYLIST` and
`#EXTINF`. [The tag cache](../downloader/gamdl_sync/tagcache.py) avoids
opening unchanged audio on every cycle.

The daemon compares the staged entries with the reported discovery count
and known unavailable tracks. It refuses empty results. A failed, incomplete
or interrupted download keeps the last published file. A first download
can report partial results if some tracks are available. Replacement is
atomic. A legacy `.m3u` is retired only after a complete `.m3u8` exists.

## Web UI

React 19 and Tailwind CSS 4 provide the three views in [webui/app](../webui/app/).
The same navigation moves to the bottom on a phone. A playlist detail
page belongs to Playlists and the download sign-in window belongs to
Settings. Shared primitives live in [components/ui](../webui/components/ui/).
The fonts and icons are served locally.

- `GET /api/status` reads local files only. It includes playlists, summary,
  downloader health and the download sign-in state. The UI polls every
  3 seconds during downloads and every 15 seconds while idle.
- `GET /api/bridge` reads sync state. Active pages poll every 15 seconds
  or every 3 seconds during checks. Other pages poll every minute.
  Both routes use ETags. Polling pauses on hidden tabs.
- Activity uses server-sent events with a polling fallback. The UI, log
  export, search and MCP filter potentially sensitive lines.
- [proxy.ts](../webui/proxy.ts) checks origin, host, authorization and
  sign-in limits. The browser uses a signed session cookie. Credential
  changes invalidate it. The optional MCP key works only at `/api/mcp`.
  [Web access](CONFIGURATION.md#web-access) covers the proxy settings.

## Playlist sync

Both the UI and worker use [lib/bridge](../webui/lib/bridge/). An operation
lock serializes checks, decisions and changes. Manual checks and approvals
work when the worker is stopped.

| Module | Responsibility |
| --- | --- |
| `engine.ts`, `options.ts` | Compare playlists, record decisions and apply current plans |
| `providers.ts`, `oauth.ts` | Apple Music and YouTube Data API calls, OAuth and quota |
| `matching.ts`, `rules.ts`, `era.ts` | Recording identity, original album version and owner rules |
| `ai.ts` | Optional OpenAI-compatible decision model |
| `storage.ts` | Private state, credentials, locks and saved decisions |
| `worker.ts` | Check due playlists every 30 seconds. Apply only within an owner-enabled automatic policy |

The sync uses MusicKit and Google OAuth independently of the download
account. See [supported changes and limits](CROSS_PLATFORM_SYNC.md#supported-changes-and-limits).

## MCP

`POST /api/mcp` serves JSON-RPC over HTTP. [lib/mcp](../webui/lib/mcp/)
handles validation, issue reporting and tool calls. Tools use the same
sync engine and status readers as the UI. The owner must enable writes
and approve each decision, apply or rule change. See [agent setup](MCP.md)
for the approval contract and response fields.

## Testing

Run the [development checks](../README.md#development) first. With the
downloader's dependencies installed in the active environment, run

```sh
(cd downloader && python -m gamdl_sync check-gamdl && PYTHONPATH=. python tests/gamdl5_offline.py)
shellcheck --shell=sh --severity=style scripts/*.sh webui/*.sh
docker compose config --quiet
docker compose build
docker run --rm --network none -i gamdl-downloader:latest python - < downloader/tests/gamdl5_offline.py
```

Use a clean development checkout and Docker host. The last two commands
build and test local images under the default tags. The [offline cases](../downloader/tests/gamdl_output/README.md)
run the installed CLI with a simulated catalog and empty or metadata-only
files. They cover sign-in failures, output parsing, parallel completion,
repeats and existing media with and without the index. No test needs a
real account. The [trial](MIGRATION.md#try-one-playlist) is a separate
manual check by the owner.
