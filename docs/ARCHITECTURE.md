# Architecture

Three containers, one shared folder, no direct communication between them:
the web UI, the downloader, and the playlist-sync watcher, which runs from the
web UI's image. The diagram shows the download path.

```
                    ┌─────────────────────────────┐
                    │  ./config  (shared volume)  │
  ┌──────────┐      │                             │      ┌────────────────┐
  │  Web UI  │◀────▶│  settings.json              │◀────▶│   Downloader   │
  │ (Next.js)│      │  playlists.txt              │      │    (Python)    │
  │  :3000   │      │  playlist-status.json       │      │                │
  └──────────┘      │  playlist-name-cache.json   │      └───────┬────────┘
                    │  control/    ← commands     │              │
                    │  logs/       → output       │              ▼
                    │  .downloader-heartbeat      │      ┌──────────────┐
                    └─────────────────────────────┘      │ gamdl +      │
                                                         │ N_m3u8DL-RE  │
                                                         └──────┬───────┘
                                                                ▼
                                                          /data/music
```

## Why files instead of a socket or an API

v1 gave the web container the host's Docker socket so it could run
`docker restart` for "sync now" and `docker logs` for the log view. That mount is
equivalent to root on the host — an enormous amount of privilege for two
features. It also meant "sync now" aborted whatever download was in flight.

The containers already share `./config`. So:

- **Sync now** writes `config/control/sync-now`. The daemon polls that directory
  every second and deletes the file as it acts on it. The file names the
  playlists to download, or none for all of them. A second request adds its
  playlists to a file that has not been read yet. A request that arrives during
  a cycle starts the next cycle as soon as that one ends.
- **Logs** are read from `config/logs/downloader.log`, which the daemon writes
  through a rotating handler.
- **Liveness** is `config/.downloader-heartbeat`, refreshed as the daemon works.
  Its `stalledFor` is the time since the daemon last did something: a step, a
  line from gamdl, a second of waiting.
  That proves progress, where checking for a running process only proves a
  process exists.

The web container now needs no privileges at all, and nothing in the stack
requires the Docker socket, except the optional `auto-updater` service
(Watchtower, started only with `--profile updates`). It replaces containers
whose image comes from a registry. The images `compose.yaml` names are built on
your machine, so it does nothing for them; `git pull && docker compose up -d
--build` updates those.

## Shared-file discipline

Two processes write these files. Every write is a temp file in the same
directory, `fsync`, then `os.replace` — atomic on POSIX, so a reader sees either
the old file or the new one and never a half-written one. Read-modify-write
sequences additionally hold a lock file, `<file>.lock`. It is created
exclusively (`O_EXCL`), so only one writer can make it, and one older than 30
seconds is taken over. Both sides use the same convention; `flock` does not work
between the two.

Reads are deliberately forgiving: a corrupt JSON file yields the default plus a
warning. A daemon that refuses to start because one status file got truncated is
an outage; a daemon that logs it and carries on is not.

Files are written 0644 so the containers can read them, except the cookie jar,
the name cache, `.session-key` and every file under `bridge/`, which are 0600.
The `bridge/` directory itself is 0700. The containers run as the same user —
root by default, or `PUID`/`PGID` if set — because they all need write access.

## Downloader (`downloader/gamdl_sync/`)

| Module | Responsibility |
| --- | --- |
| `daemon.py` | The sync loop. Signals, scheduling, per-playlist orchestration. |
| `config.py` | `Settings`: defaults < environment < `settings.json`, re-read every cycle. |
| `naming.py` | Pure functions turning an Apple title into a filename. No I/O. |
| `m3u.py` | Parsing and regenerating playlist files. |
| `gamdl_runner.py` | Building gamdl's argv and running it. |
| `gamdl_output.py` | Reading what happened to a playlist and its tracks from gamdl's output. |
| `state.py` | Atomic JSON I/O, locking, the status store and name cache. |
| `tagcache.py` | A cache of the tags read from downloaded files. |
| `navidrome.py` | Asks Navidrome to rescan after playlists changed. |
| `logging_setup.py` | Log format and files. |
| `control.py` | The control-file protocol. |
| `playlists.py` | `playlists.txt`, URL canonicalization. |
| `updater.py` | Self-update for gamdl and N_m3u8DL-RE, with rollback. |
| `compat.py` | Narrow, exact-match guards against known upstream crashes. |
| `migrations.py` | One-time on-disk upgrades. |
| `doctor.py` | `gamdl-sync doctor` — diagnoses why downloads are not working. |

It was 731 lines of bash. The bash spawned a fresh Python interpreter for every
helper call — sanitizing a name, reading the cache, writing status — which came
to dozens of interpreter starts per playlist per cycle. It also had no signal
handling, no atomic writes, and could not be unit-tested without `bats`.

### One cycle

1. Re-read `settings.json` (so a UI change applies without a restart).
2. Run the self-updater if it is due.
3. Read `playlists.txt`.
4. Resolve each playlist's name: overrides → name cache → URL slug, then
   sanitize, then disambiguate against names already on disk.
5. For each playlist: run gamdl with its playlist file in a hidden staging
   folder, repair what it produced, replace the published file, publish status.
6. Quarantine playlist files no configured URL claims.
7. Sleep in one-second slices, watching for control commands and signals.

### How a playlist file is produced

gamdl's `--save-playlist` writes bare relative paths indexed by track position.
It reads the existing file and overwrites only the lines it touches, and never
truncates — so a playlist that shrank upstream keeps its removed tracks forever.
A track that fails leaves a blank line, or no line at all when it is one of the
last.

So the daemon:

1. **Stages**: gamdl writes the playlist file into a folder for that playlist in
   `.gamdl-staging` in the library. The folder is new for each run, so nothing is
   left over from the last one and two downloads cannot share a file. The published file stays in place meanwhile.
2. **Predicts** where gamdl will write, by reproducing gamdl's own sanitizer
   (`[\\/:*?"<>|;]` → `_`) and passing `--playlist-folder-template` and
   `--playlist-file-template`. v1 instead searched the library for recently
   modified `.m3u` files, which picks the wrong file whenever two playlists sync
   close together.
3. **Repairs** the result: drops blanks, drops entries whose media is missing,
   de-duplicates, recomputes relative paths at the correct depth, and adds
   `#EXTM3U`, `#PLAYLIST:<title>` and `#EXTINF` lines read from the audio tags.
4. **Keeps what failed**: a track that failed this time gets the entry it had in
   the published file back, in its place, and the playlist is marked partial with
   the reason. gamdl writes a track's line before it downloads the track, so a line
   whose file never came counts as failed too. If gamdl gave up on the whole playlist,
   or was stopped, the existing file is kept unless the new one has all its tracks.
5. **Replaces** the published `.m3u8` in one step.

A playlist whose name or folder changed has its published file written under the
new name at the start of the cycle, before anything is downloaded. A download that
then fails, or a cycle for another playlist, leaves it complete. All new files are
written before one is put in place, because two playlists can swap names. A playlist
whose file cannot be read or written is marked failed with the reason, keeps its old
file and is not downloaded in that cycle, and neither is one that wants the name of
that file; the others go on. When a cycle itself ends early, each playlist it did not
reach is marked failed with the reason.

### Naming

Characters no filesystem accepts are mapped to fullwidth lookalikes rather than
deleted, so the filename still reads like the title:

```
\ / : * ? " < > | ;   →   ＼ ／ ： ＊ ？ ＂ ＜ ＞ ｜ ；
```

`;` is in that set because gamdl replaces it with `_`; mapping it first means
gamdl has nothing to eat. The same trick is what makes the lookalikes work at
all — they are outside gamdl's illegal set, so they pass through untouched.

Also handled: NFC normalization, stripping bidi controls (a filename-spoofing
vector), truncation on UTF-8 byte boundaries without splitting a grapheme
cluster, case-insensitive collisions, and brace-escaping for gamdl's
`string.Formatter` — an unescaped `{` in a playlist title raises inside gamdl and
aborts the download.

### Talking to gamdl

gamdl moves and renames options between releases, and the container updates
itself, so the daemon probes `gamdl --help` once at startup and drops any flag
that build does not advertise. Some it cannot do without (`REQUIRED_FLAGS` in
`gamdl_runner.py`): when one is missing, or gamdl does not start, nothing is
downloaded and each playlist says so. `gamdl-sync check-gamdl` makes the same
check for the image build and the workflows. A stack that dies with `no such option` after an
auto-update is not one you can leave running.

gamdl is held to `GAMDL_REQUIREMENT` (`gamdl_runner.py`, repeated in
`pyproject.toml` and the `Dockerfile`), because gamdl 4 replaced its command line
and no longer reads `cookies.txt`.

gamdl ends with exit code 0 in nearly every case, so its output decides
(`gamdl_output.py`). A playlist it could not read is logged as an error with
"track 1" without a line that the track was started. The reason is only in the
exception, so `--no-exceptions` is not passed; the traceback is left out of the
activity log. Recorded outputs of gamdl 3.9.1 are in `tests/gamdl_output`, and the
tests replay them.

`--database-path` is deliberately never passed: its filter skips media before
gamdl's `_initial_processing`, and that is the function which writes m3u lines,
so already-downloaded tracks would silently vanish from the playlist file.

## Web UI (`webui/`)

Next.js 16 App Router, React 19, Tailwind CSS 4 (configured in
`app/globals.css`; there is no `tailwind.config`). Three tabs: Playlists,
Activity and Settings. They are always on screen: a row in the top bar on a
wide screen, a tab bar at the bottom on a phone. A playlist's own page
(`/playlist`) belongs to Playlists, and Apple Music sign-in (`/account`) to
Settings. The
top bar also shows the downloader's state on every route.

The design tokens, type ramp and shared component classes live in
`app/globals.css`; primitives are in `components/ui/`. Icons are the Iconoir
set, stored in `components/icons.tsx` so nothing loads from another origin.

`GET /api/status` is the single snapshot the dashboard polls: playlists, summary,
downloader liveness, cookie state. It is ETag'd, reads only the filesystem, and
caches its m3u directory scan on mtime. It never makes an outbound request —
v1's playlist endpoint scraped `music.apple.com` on a path polled every eight
seconds, so a slow Apple response made the whole UI feel broken.

Polling adapts: 3s while the downloader is running a download, 15s idle, and
not at all on a hidden tab; the status is read again when the tab is shown.
After a playlist is added with a download requested, the status is read once
after 1.5s and then every 3s for 30s (`watchClosely` in
`hooks/use-status.tsx`), so the card shows the download as soon as it starts. An
answer that is the same as the last one causes no render. Sync state (`GET /api/bridge`) is polled every 15s on a page
that shows it (3s while a check runs), every 60s otherwise, and not at all on a hidden tab; it is read
again when the tab is shown. When such a page opens and the last read is older
than 15s, it is read at once. It is ETag'd as well.
The log view uses Server-Sent Events, with polling as a fallback.

Authentication is off by default and enabled by setting `WEBUI_AUTH_TOKEN` or
`WEBUI_USERNAME`/`WEBUI_PASSWORD`; `proxy.ts` then guards every route. What
`proxy.ts` checks:

| Check | When | Answer on failure |
| --- | --- | --- |
| A request that changes something comes from the UI's own origin: `Sec-Fetch-Site` is `same-origin` or `none`, or, without that header, the host of `Origin` equals `Host` or `Origin` is the origin in `WEBUI_BASE_URL` | Always | 403 |
| A request for a service's playlists (`GET /api/bridge?playlists=`) passes the same test. With neither header it needs `X-Requested-With`, which the page sends, or `Authorization: Bearer` | Always | 403 |
| The `Host` is an IP address, a local name, the host of `WEBUI_BASE_URL`, or listed in `WEBUI_ALLOWED_HOSTS`. A trailing dot is accepted; a name with characters a browser cannot send is refused | No sign-in is set | 421 |
| Every name in `X-Forwarded-Host`, and every `host=` in a `Forwarded` header, passes the same list (`hostsAllowed`) | No sign-in is set | 421 |
| A valid session cookie. It is checked first and never waits | A sign-in is set | Continue to the next row |
| The request offers a token or Basic credentials, and no wait is running. A wait of 60 seconds starts with the tenth wrong credential, and again with each further wrong one, until the count is cleared. During a wait no credential is checked | A sign-in is set | 429 with `Retry-After` and the body `{"error": …}` |
| The offered token or Basic credentials are right | A sign-in is set | Continue to the next row |
| Anything else without a valid credential | A sign-in is set | 401, or a redirect to `/sign-in` for a page |

The session cookie is not the token. It is an HMAC-SHA256 over the configured
token, user name and password, keyed with 32 random bytes kept in
`<CONFIG_DIR>/.session-key` (`sessionValue` in `proxy.ts`). It cannot be
derived from a guess, and it stops working when the credentials change. A
browser that passes Basic auth is given the cookie too.

Wrong credentials are counted in memory, in one map shared by the proxy and the
sign-in route (`noteFailure` and `lockedFor` in `proxy.ts`). The count is cleared only after 10 minutes without a wrong one, measured from the last wrong one (each entry keeps its time); until then each further wrong one starts another 60-second wait. A wrong one sent during a wait is not checked and does not restart the 10 minutes. A correct sign-in does not clear it. A restart of the web UI clears it too. The map keeps at most 5,000 senders: when a new one needs room, the oldest that is not in a wait is dropped, and one that is in a wait only when all are. All senders share one count. With
`WEBUI_TRUST_PROXY=1` the count is per client, taken from the last entry of
`X-Forwarded-For`, which is the one the reverse proxy adds (`clientOf` in
`proxy.ts`). The sign-in form posts to `app/sign-in/submit/route.ts` (its logic is in `lib/sign-in.ts`; `app/sign-in/out/route.ts` drops the cookie), which uses the same
count and makes its own cross-site check, because `/sign-in` is outside the
proxy's matcher. That check passes when `Sec-Fetch-Site` is `same-origin`;
without the header, when the host of `Origin` equals `Host`, or equals the
first name in `X-Forwarded-Host`, or `Origin` is the origin in
`WEBUI_BASE_URL`. The route makes no host check: a token user on a public host
name must be able to sign in.

`next.config.js` sets the response headers: the Content-Security-Policy on
every answer outside `/api/` (pages, the not-found page, and static files
such as the chunks under `/_next/static/`), the other headers on every answer,
`/api/` included.

Routes that take JSON read the request body through `lib/body.ts`, which stops
at a size limit (100 KB by default).

## Playlist sync (`webui/lib/bridge/`)

Keeps a playlist the same on Apple Music and YouTube Music. It runs inside the
web UI process for requests from the browser, and in the `playlist-sync`
container for hourly checks. Both read and write `CONFIG_DIR/bridge/`, under
one operation lock.

| Module | Responsibility |
| --- | --- |
| `engine.ts` | Checks a synced playlist (reads both playlists, matches tracks, builds the plan of changes), records decisions, applies a plan. |
| `providers.ts` | The Apple Music API and YouTube Data API clients: list, search, add, remove. Counts YouTube request units. |
| `matching.ts` | Decides whether two tracks are the same recording. |
| `options.ts` | Whether a change of sync options makes the plan out of date. |
| `rules.ts`, `era.ts` | The library rules, and the built-in checks that apply them to a recording. |
| `ai.ts` | The decision model: an optional OpenAI-compatible endpoint that applies the rules where the built-in checks cannot. |
| `storage.ts` | State, credentials, rules, per-playlist memory and the request count, as files with mode 0600. The operation lock. |
| `oauth.ts` | Google sign-in for YouTube Music. |
| `worker.ts` | The watcher. Every 30 seconds it looks for enabled syncs whose interval has passed and checks them; a sync set to apply automatically is then applied within its limits. |
| `errors.ts`, `outcome.ts`, `artwork.ts`, `types.ts` | Error sentences, whether an apply failed, cover addresses, shared types. |

`GET /api/bridge` returns the sync state the pages show: synced playlists,
plans, recent results, connections, rules and the YouTube request count.
`POST /api/bridge` carries every action as `{ "action": … }`: connect,
check, decide, apply, save options. The watcher is not needed for these.

See [Cross-platform sync](CROSS_PLATFORM_SYNC.md) for behaviour and limits.

## MCP endpoint (`webui/app/api/mcp/`, `webui/lib/mcp/`)

`POST /api/mcp` is a Model Context Protocol server for agents: JSON-RPC 2.0
over HTTP, one JSON answer per request, no stream and no session. `GET` and
`DELETE` answer 405. It sits behind the same `proxy.ts` checks as every other
route.

| Module | Responsibility |
| --- | --- |
| `rpc.ts` | The protocol: `initialize`, `ping`, `tools/list`, `tools/call`, which messages are invalid, the size limit of a request (100 KB, HTTP 413 above it), and the required Content-Type (`application/json`, HTTP 415 otherwise). |
| `tools.ts` | The tools. They call the same functions in `lib/bridge/` and `lib/store.ts` as the web UI's routes. Agents get 12 searches an hour in total (`SEARCHES_PER_HOUR`). |
| `validate.ts` | Checks a call's arguments against the tool's input schema. |
| `issues.ts` | Turns the system state into the list of issues `get_status` returns, each marked as for the agent or for the person. |
| `config.ts` | `CONFIG_DIR/mcp.json`: whether agents may record decisions, apply changes and change the rules. |

## Testing

| Suite | Command | Scope |
| --- | --- | --- |
| Downloader | `pytest` in `downloader/` | naming, m3u, config, state, control, playlists, argv building |
| Web UI | `npm test` in `webui/` | URL canonicalization, settings migration, atomic I/O, cookie expiry, plus sync engine, rules, matching, decision-model replies, MCP tools, auth proxy |
| Types | `npm run typecheck` | app and tests, strict mode |
| Shell | `shellcheck scripts/*.sh` | the entrypoints |

Neither suite touches the network, and the downloader tests do not need gamdl
installed.
