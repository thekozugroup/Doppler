# Gamdl

Keep your Apple Music playlists mirrored to a local library, automatically.

Point it at a playlist, and it downloads the tracks, tags them, writes a `.m3u8`
that your music server can read, and re-checks on a schedule so the playlist on
disk keeps matching the playlist in Apple Music. Built on
[gamdl](https://github.com/glomatico/gamdl).

- **Shared configuration.** A downloader daemon, web UI and playlist-sync watcher
  share one config folder.
- **Playlists stay current.** Files are regenerated each cycle, so a track removed
  upstream disappears locally instead of lingering forever.
- **Playlists on both services.** Sync a playlist between Apple Music and
  YouTube Music: choose which one to copy from, and review additions and
  removals, or have verified tracks added automatically. See
  [cross-platform sync setup and API limits](docs/CROSS_PLATFORM_SYNC.md).
- **Your rules for what belongs.** Each track is checked against library
  rules you set with switches: by default the original recording on its
  original album, not a compilation, remix, live version or cover. Add a year
  range, blocked words, or rules in your own words. An optional decision model
  on any OpenAI-compatible endpoint (OpenRouter, OpenAI and others) applies
  them where the built-in checks cannot, and suggests the replacement when a
  recording breaks one.
- **Navidrome stays current.** Synced playlists can be downloaded as they
  change, and Navidrome is asked to rescan when a playlist file does.
- **Names survive.** Emoji, CJK, accents, `+`, `/`, `:` — the filename looks like
  the playlist, on every filesystem.
- **Stays working.** gamdl and N_m3u8DL-RE update themselves inside the container,
  and a bad upgrade rolls back on its own.

---

## Quick start

```bash
git clone https://github.com/thekozugroup/Gamdldocker.git
cd Gamdldocker
cp .env.example .env          # set MUSIC_HOST_PATH to your library
docker compose up -d --build
```

Open <http://localhost:3000>, then:

1. **Settings** → **Apple Music sign-in** (or the **Upload cookies.txt** notice on the Playlists page) → upload a `cookies.txt` export from a browser signed in to Apple Music.
2. **Playlists** → **Add playlist**, paste a playlist link and press Download.

That is the whole setup. The first sync starts immediately; after that it runs
every hour by default.

> **Before you expose this.** The UI binds to every interface and has no login
> unless you give it one. On anything reachable from outside your network, set
> `WEBUI_AUTH_TOKEN` in `.env`, or put it behind a reverse proxy, or bind it to
> Tailscale or loopback with `BIND_HOST`. See
> [Access without a sign-in](#access-without-a-sign-in) for which addresses
> the UI answers to.

---

## How it works

```
                    ┌─────────────────────────────┐
                    │  ./config  (shared volume)  │
                    │                             │
  ┌──────────┐      │  settings.json              │      ┌────────────────┐
  │  Web UI  │◀────▶│  playlists.txt              │◀────▶│   Downloader   │
  │  :3000   │      │  playlist-status.json       │      │     daemon     │
  └──────────┘      │  control/    ← "sync now"   │      └───────┬────────┘
                    │  logs/       → live output  │              │
                    └─────────────────────────────┘              ▼
                                                          ┌─────────────┐
                                                          │ gamdl +     │
                                                          │ N_m3u8DL-RE │
                                                          └──────┬──────┘
                                                                 ▼
                                                        ./downloads (library)
```

The two containers never talk to each other directly. Everything goes through
files in `./config`: the UI writes a request, the daemon picks it up within a
second. That is why the web container does not need the Docker socket — and why
it cannot be used to take over the host.

---

## Configuration

Most things are in the web UI under **Settings** and are written to
`config/settings.json`. `.env` covers what has to be set before the containers
start.

### `.env`

| Variable | Default | What it does |
| --- | --- | --- |
| `MUSIC_HOST_PATH` | `./downloads` | Host folder for the music library. |
| `BIND_HOST` | `0.0.0.0` | Interface the UI listens on. Use `127.0.0.1` or a Tailscale IP to restrict it. |
| `WEBUI_PORT` | `3000` | Host port for the UI. |
| `WEBUI_AUTH_TOKEN` | *(empty)* | Bearer token required on every request. Empty means no auth. |
| `WEBUI_USERNAME` / `WEBUI_PASSWORD` | *(empty)* | HTTP basic auth, as an alternative or addition to the token. |
| `WEBUI_BASE_URL` | *(empty; `.env.example` sets `http://localhost:3000`)* | The address you open the UI at. Used for the Google sign-in redirect, and accepted as the UI's own address by the host and cross-site checks. Must be HTTPS, or HTTP on localhost. |
| `WEBUI_ALLOWED_HOSTS` | *(empty)* | Extra host names the UI answers to when no sign-in is set, comma-separated. `*` turns the check off. See [Access without a sign-in](#access-without-a-sign-in). |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | *(empty)* | Google OAuth client for YouTube Music sync. |
| `YOUTUBE_DAILY_QUOTA` | `10000` | Your Google project's daily YouTube Data API units. Minimum 100. |
| `FREQUENCY` | `3600` | Seconds between sync cycles. Minimum 60. |
| `OUTPUT_LOCATION` | `/data/music` | Library root inside the downloader container. Change it only together with the volume mapping in `compose.yaml`. |
| `PLAYLIST_M3U_DIR` | `/data/music/playlists` | Where `.m3u8` files are written, inside the container. |
| `DOWNLOAD_MODE` | `nm3u8dlre` | `nm3u8dlre` or `ytdlp`. |
| `SAFE_FILENAMES` | `false` | Strip non-ASCII from filenames, for legacy SMB/exFAT. |
| `AUTO_UPDATE` | `true` | Check for new gamdl / N_m3u8DL-RE releases. |
| `AUTO_UPDATE_GAMDL` | `true` | Include gamdl in those updates. Rolls back on failure. |
| `AUTO_UPDATE_INTERVAL` | `86400` | Seconds between update checks. Minimum 300. |
| `NAVIDROME_URL` / `NAVIDROME_USER` / `NAVIDROME_PASSWORD` | *(empty)* | Ask Navidrome to rescan after a cycle that changed a playlist file. |
| `PUID` / `PGID` | *(empty)* | Run as this user so files are not owned by root. Empty keeps the old root behaviour. |
| `TZ` | `UTC` | Timezone for log timestamps. `.env.example` sets `America/New_York`. |
| `LOG_LEVEL` | `INFO` | `DEBUG`, `INFO`, `WARNING`, `ERROR`. |
| `GAMDL_VERSION` | *(empty)* | Build-time pin. Empty means current at build. |
| `NM3U8DLRE_VERSION` | `pinned` | Build-time: `pinned`, `latest`, or a version number. |

### Access without a sign-in

With no `WEBUI_AUTH_TOKEN` and no `WEBUI_USERNAME`/`WEBUI_PASSWORD`, the UI
answers a request only when its `Host` header is one of these:

| Host | Examples |
| --- | --- |
| An IP address | `192.168.1.20`, `100.64.0.5`, `[::1]` |
| A name with no dot | `localhost`, `nas`, a compose service name |
| A name ending in `.local`, `.lan`, `.home`, `.internal`, `.localhost`, `.home.arpa` or `.ts.net` | `nas.local`, `box.tailnet.ts.net` |
| The host of `WEBUI_BASE_URL` | |
| A name listed in `WEBUI_ALLOWED_HOSTS` | `WEBUI_ALLOWED_HOSTS=music.example.com,gamdl.example.org` |

Any other host gets HTTP 421 with the message "This address is not one the web
UI answers to". The check stops another website from reaching the UI through
your browser by pointing its own domain at your machine (DNS rebinding).
`WEBUI_ALLOWED_HOSTS=*` turns the check off. With a sign-in set, the check is
not made.

Other limits that always apply:

| Limit | Value |
| --- | --- |
| Wrong tokens or passwords from one client | After 10, sign-in attempts get HTTP 429 for 60 seconds |
| Request body | At most 100 KB; 1 MiB for a `cookies.txt` upload |
| Requests that change something | Refused with HTTP 403 when they come from another site |

### Behind a reverse proxy

- Set `WEBUI_BASE_URL` to the public address, for example
  `https://music.example.com`. The UI then answers to that host, and accepts
  requests whose `Origin` is that address even when the proxy rewrites `Host`.
- Forward the original host: in nginx, `proxy_set_header Host $host;`.
- Forward `X-Forwarded-For` and `X-Forwarded-Proto`. The first address in
  `X-Forwarded-For` is the client that failed sign-in attempts are counted
  for; without the header, all clients are counted together.

### `config/settings.json`

Written by the UI; the daemon re-reads it every cycle, so changes apply without
a restart.

| Key | Default | What it does |
| --- | --- | --- |
| `frequency` | `3600` | Seconds between cycles. |
| `outputLocation` | `/data/music` | Library root inside the container. |
| `playlistM3uDir` | `/data/music/playlists` | Where `.m3u8` files are written. |
| `songCodec` | `aac-legacy` | `aac-legacy`, `aac`, `aac-he`, `alac`, `atmos`. |
| `downloadMode` | `nm3u8dlre` | Download engine. |
| `downloadLyrics` | `true` | Save synced lyrics beside each track. |
| `lyricsFormat` | `lrc` | `lrc`, `srt` or `ttml`. |
| `saveCover` | `false` | Also write cover art as a separate file. |
| `overwrite` | `false` | Re-download tracks that already exist. |
| `albumFolderTemplate` | `{album_artist}/{album}` | Folder layout. |
| `singleDiscFileTemplate` | `{track:02d} {title}` | File naming. |
| `multiDiscFileTemplate` | `{disc}-{track:02d} {title}` | File naming for multi-disc albums. |
| `prunePlaylistEntries` | `true` | Leave undownloadable tracks out of the `.m3u8`. |
| `safeFilenames` | `false` | ASCII-only filenames. |
| `concurrency` | `1` | Playlists synced in parallel. |
| `autoUpdate` / `autoUpdateGamdl` / `autoUpdateInterval` | `true` / `true` / `86400` | Self-update behaviour. |

`alac` and `atmos` need a Widevine device file at `/config/device.wvd`. Without
one, tracks fall back to AAC rather than failing.

---

## Agents (MCP)

The web UI has a Model Context Protocol endpoint at `/api/mcp`, so an AI agent
can check on the system and bring you what needs a decision. **Settings →
Agents** shows the address.

Example client entry (the header is needed only when `WEBUI_AUTH_TOKEN` is set):

```json
{
  "mcpServers": {
    "gamdl": {
      "type": "http",
      "url": "http://your-host:3000/api/mcp",
      "headers": { "Authorization": "Bearer YOUR_WEBUI_AUTH_TOKEN" }
    }
  }
}
```

| Tool | What it does | Needs the Settings switch |
| --- | --- | --- |
| `get_status` | Downloader, sign-ins and every open issue, each marked as for the agent or for you | no |
| `list_playlists` | Every playlist with its status | no |
| `get_decisions` | Tracks to add, tracks to remove and problem tracks waiting on one synced playlist | no |
| `read_log` | Last lines of the downloader log | no |
| `check_sync`, `check_downloads` | Start a check, retry downloads | no |
| `find_replacements`, `search_recordings`, `search_service` | Search Apple Music or YouTube Music: for a problem track, for a track to add, or for any words | no |
| `get_rules` | The library rules | no |
| `decide`, `apply_changes`, `set_rules` | Record a decision, apply the changes to the playlist that is copied to, change the library rules | yes |

`decide`, `apply_changes` and `set_rules` are refused until you turn on "Let agents make
changes you approved" under **Settings → Agents**, and the agent must pass
`approved_by_user: true`. The server cannot check that you approved; the
switch is the control. An agent cannot renew a sign-in: expired cookies or a
disconnected service are reported as issues for you to fix in Settings.

| Fact | Value |
| --- | --- |
| Changes from a check (a plan) | Expire after 30 minutes. `check_sync` makes a new plan |
| `plan_id` | Changes after every `decide` and every search |
| A search on YouTube Music | Costs 100 of the day's YouTube Data API units. `get_status` shows the allowance |
| `set_rules` | Changes only the parts it is given; the rest of the rules stay as they are |
| Arguments | Checked against each tool's schema. A wrong or unknown argument is refused with a message that names it |
| Request body | At most 100 KB |
| Batch | At most 20 messages, answered in order |
| Protocol revisions | `2025-11-25`, `2025-06-18`, `2025-03-26`, `2024-11-05`. An `MCP-Protocol-Version` header with another value gets HTTP 400 |

## Playlist files

Each playlist becomes one UTF-8 `.m3u8` in `playlistM3uDir`, regenerated every
cycle:

```
#EXTM3U
#PLAYLIST:🪨+roll
#EXTINF:214,Some Artist - Some Track
../Some Artist/Some Album/01 Some Track.m4a
```

**Naming.** The filename comes from Apple's own playlist title. Characters no
filesystem can store (`\ / : * ? " < > | ;`) become fullwidth lookalikes
(`＼ ／ ： ＊ ？ ＂ ＜ ＞ ｜ ；`) so the name still reads correctly. Emoji, accents
and non-Latin scripts are kept as-is. If two playlists differ only by case —
which macOS and Windows treat as the same file — the second gets a short
`(abc123)` suffix.

**Staying current.** The file is rebuilt from scratch each cycle rather than
patched, so a track removed from the playlist upstream is removed locally too.
Tracks that could not be downloaded are left out (see `prunePlaylistEntries`) and
counted in the UI, so players never show dead entries. A playlist file no longer
claimed by any configured URL is moved to a `.trash` folder rather than deleted.

**Overriding a name.** When Apple's stored title is wrong, or two playlists
collide, copy `config/playlist-overrides.json.example` to
`config/playlist-overrides.json`:

```json
{
  "https://music.apple.com/us/playlist/jams/pl.u-EXAMPLE111111": "Bops"
}
```

Overrides win over Apple's title. Sanitizing and collision suffixes still apply.

---

## Troubleshooting

Start here — it checks everything that commonly breaks and names the fix:

```bash
docker compose exec gamdl-downloader gamdl-sync doctor
```

| Symptom | Cause | Fix |
| --- | --- | --- |
| Nothing downloads, UI shows "Not signed in" | No cookie file | Upload `cookies.txt` under **Settings → Apple Music sign-in** |
| Downloads stopped after working for weeks | Cookies expired | Re-export and upload. The UI warns a week ahead |
| "Apple refused the request (403)" | Wrong storefront, or no active subscription | Check the account has Apple Music, and that the playlist is visible to it |
| Files owned by `root` on the host | Container runs as root by default | Set `PUID`/`PGID` in `.env` and recreate |
| Playlist file has fewer tracks than Apple shows | Some tracks are unavailable in your storefront | Expected. The count is shown as "missing" in the UI |
| Downloader keeps restarting | Look at the actual error | **Activity** tab, or `docker compose logs gamdl-downloader` |
| UI loads but shows the notice "The downloader is not responding", and "Downloader offline" in the top bar | Downloader container is down | `docker compose ps`, then check its logs |
| "This address is not one the web UI answers to" (HTTP 421) | No sign-in is set and the UI was opened under a host name it does not answer to | Add the host name to `WEBUI_ALLOWED_HOSTS`, or set `WEBUI_BASE_URL` to the address, then restart the web UI. See [Access without a sign-in](#access-without-a-sign-in) |
| "Too many failed sign-in attempts" (HTTP 429) | 10 wrong tokens or passwords from one client | Wait 60 seconds, then sign in with the right one |
| Build fails fetching N_m3u8DL-RE | Network blocks the GitHub **API** | Keep `NM3U8DLRE_VERSION=pinned` (the default) — it downloads a release directly and never calls the API |
| Build fails fetching N_m3u8DL-RE | Network blocks github.com entirely | See [troubleshooting](docs/TROUBLESHOOTING.md#builds-behind-a-restricted-network) |

Logs are at `config/logs/downloader.log` on the host, and in the **Activity**
tab, which streams them live. Credentials are redacted before anything is
written.

---

## Upgrading from v1

```bash
git pull && docker compose up -d --build
```

Nothing else. On first start the daemon migrates `settings.json` to the current
schema, moves any playlist files left in the old `Playlists/` folder, upgrades
the name cache format, and tightens permissions on the cookie files. Your
library, playlists and settings carry over.

Two things change on disk: playlist files are now `.m3u8` with an `#EXTM3U`
header (previously bare-path `.m3u`), and `config/webui.env` is removed because
nothing read it. See [docs/MIGRATION.md](docs/MIGRATION.md) for the details.

---

## Development

```bash
# Downloader
cd downloader
python -m venv .venv && .venv/bin/pip install -e '.[dev]'
.venv/bin/pytest              # unit tests
.venv/bin/ruff check .        # lint

# Web UI
cd webui
npm ci
npm run typecheck
npm test
npm run dev                   # http://localhost:3000
npm run sync:watch            # separate terminal: hourly checks of synced playlists
```

The downloader's tests do not need gamdl installed, and none of them touch the
network.

Further reading: [architecture](docs/ARCHITECTURE.md) ·
[migration](docs/MIGRATION.md) · [troubleshooting](docs/TROUBLESHOOTING.md)

---

## Credits

Downloading is done by [gamdl](https://github.com/glomatico/gamdl) and
[N_m3u8DL-RE](https://github.com/nilaoda/N_m3u8DL-RE). This project schedules
them, keeps the playlist files honest, and puts a UI on top.

Use it with an Apple Music subscription, for content you are entitled to.

MIT licensed.
