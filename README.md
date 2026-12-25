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
  and a bad upgrade rolls back on its own. gamdl stays on 3.x: version 4 and later
  no longer sign in with `cookies.txt` and cannot be used yet.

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

That is the whole setup for downloads. The first one starts immediately; after
that every playlist is checked each hour by default.

### First playlist sync

To keep a playlist the same on Apple Music and YouTube Music, you need:

| For | What |
| --- | --- |
| Apple Music | A membership of the Apple Developer Program (paid) for a MusicKit key, and an active Apple Music subscription |
| YouTube Music | An OAuth client in Google Cloud, and the web UI opened at `https://…` or `http://localhost` |

1. Create both by following [Account setup](docs/CROSS_PLATFORM_SYNC.md#account-setup). The Google values go into `.env`; run `docker compose up -d` after that. The Apple token is entered in the next step.
2. **Settings** → **Sync services** → connect Apple Music and YouTube Music.
3. **Playlists** → **Add playlist** → **Choose playlists**: choose one that exists on each service and which one to copy from.
4. Look at the changes of the first check on the playlist's page and select **Apply**. Nothing is changed before that.

> **Network access.** By default the UI and MCP listen on localhost. Before
> changing `BIND_HOST`, set `WEBUI_AUTH_TOKEN` and use HTTPS. Existing
> installations keep their explicit `BIND_HOST`, including `0.0.0.0`. See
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

The containers never talk to each other directly. Everything goes through
files in `./config`: the UI writes a request, the daemon picks it up within a
second. That is why the web container does not need the Docker socket — and why
it cannot be used to take over the host.

---

## Configuration

Most things are in the web UI under **Settings** and are written to
`config/settings.json`. `.env` covers what has to be set before the containers
start. After changing `.env`, run `docker compose up -d`: `docker compose
restart` keeps the old values.

Once anything has been saved under **Settings**, that file holds every setting
of the downloader, and the web UI wins over `.env`: `FREQUENCY`,
`OUTPUT_LOCATION`, `PLAYLIST_M3U_DIR`, `DOWNLOAD_MODE`, `SAFE_FILENAMES`,
`AUTO_UPDATE`, `AUTO_UPDATE_GAMDL` and `AUTO_UPDATE_INTERVAL` in `.env` then do
nothing. Change them under **Settings**. The other variables are read from
`.env` alone.

### `.env`

| Variable | Default | What it does |
| --- | --- | --- |
| `MUSIC_HOST_PATH` | `./downloads` | Host folder for the music library. |
| `BIND_HOST` | `127.0.0.1` | Host interface for the UI and MCP. For remote access, set up authentication and HTTPS first. |
| `WEBUI_PORT` | `3000` | Host port for the UI. |
| `WEBUI_AUTH_TOKEN` | *(empty)* | Bearer token required on every request. Empty means no auth. |
| `WEBUI_USERNAME` / `WEBUI_PASSWORD` | *(empty)* | HTTP basic auth, as an alternative or addition to the token. |
| `WEBUI_BASE_URL` | *(empty; `.env.example` sets `http://localhost:3000`)* | The address you open the UI at. Used for the Google sign-in redirect, and accepted as the UI's own address by the host and cross-site checks. For YouTube Music sign-in it must be HTTPS, or HTTP on localhost. |
| `WEBUI_ALLOWED_HOSTS` | *(empty)* | Extra host names the UI answers to when no sign-in is set, comma-separated. `*` turns the check off. See [Access without a sign-in](#access-without-a-sign-in). |
| `WEBUI_TRUST_PROXY` | *(empty)* | Set to `1` only behind a reverse proxy that adds `X-Forwarded-For`. Wrong sign-in attempts are then counted per client instead of together. See [Behind a reverse proxy](#behind-a-reverse-proxy). |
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
| `TZ` | `UTC` | Timezone for log timestamps. |
| `LOG_LEVEL` | `INFO` | `DEBUG`, `INFO`, `WARNING`, `ERROR`. The reason of a failed download is logged at every level. |
| `GAMDL_VERSION` | *(empty)* | Build-time pin, from 3.8 up to 4. Empty means the newest 3.x at build. |
| `NM3U8DLRE_VERSION` | `pinned` | Build-time: `pinned` (0.6.0), `latest`, a version number such as `0.5.1`, or `none` to build without it. |
| `NM3U8DLRE_URL` | *(empty)* | Build-time: download N_m3u8DL-RE from this address instead of GitHub. `NM3U8DLRE_VERSION` is then not used. |

### Access without a sign-in

With no `WEBUI_AUTH_TOKEN` and no `WEBUI_USERNAME`/`WEBUI_PASSWORD`, the UI
answers a request only when its `Host` header, every name in
`X-Forwarded-Host` and every `host=` in a `Forwarded` header is one of these:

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

| Detail of the host check | Behaviour |
| --- | --- |
| `X-Forwarded-Host` is present, or a `Forwarded` header with `host=` | Every name in them must pass the same list as `Host`. A proxy that replaces `Host` does not get an unlisted name through |
| An allowed name with a trailing dot (`nas.local.`) | Accepted |
| A name with characters a browser cannot send (anything but letters, digits, dots, hyphens, or a bracketed IPv6 address) | Refused |

The token goes in the `Authorization: Bearer` header. `/api/logs/stream` also
accepts it as `?token=`, and only that address does, because `EventSource`
cannot send headers. A signed-in browser does not need it there: it uses the
session cookie.

Other limits:

| Limit | Value |
| --- | --- |
| Wrong tokens or passwords | After 10 wrong tokens or passwords, none is checked for 60 seconds, the right one included: HTTP 429 with `Retry-After` and the body `{"error": …}`. A browser that is already signed in is not affected. The count is cleared only after 10 minutes without a wrong one, measured from the last wrong one; until then each further wrong one starts another 60-second wait. A wrong one sent during a wait is not checked and does not restart the 10 minutes. A correct sign-in does not clear it. All senders share one count, unless `WEBUI_TRUST_PROXY=1` is set. Use a long random token (`openssl rand -hex 32`): the wait slows guessing, it does not make a short password safe |
| Session | 30 days, then the browser signs in again. The **Sign out** row under **Settings → Status → This browser** is shown to a browser that signed in with the access token. It is not shown to a browser that sent a password (Basic) header, because the browser keeps the password and would sign in again. The session cookie is the same for every browser; Sign out drops it in that browser only, and a copy of it works until the token or password changes. Changing the token or password ends every session |
| Request body | At most 100 KB; 1 MiB for a `cookies.txt` upload, which is refused before it is read when larger |
| Requests that change something, or list a service's playlists | Refused with HTTP 403 when they come from another site |

### Behind a reverse proxy

- Set `WEBUI_BASE_URL` to the public address, for example
  `https://music.example.com`. The UI then answers to that host, and accepts
  requests whose `Origin` is that address even when the proxy rewrites `Host`.
- Forward the original host: in nginx, `proxy_set_header Host $host;`. If the
  proxy replaces `Host`, have it send the original name in `X-Forwarded-Host`.
  With no sign-in set, that name, and any `host=` in a `Forwarded` header,
  must be an allowed host too.
- Forward `X-Forwarded-Proto`. Without `WEBUI_BASE_URL`, it decides whether
  the session cookie is marked secure.
- To count wrong sign-in attempts per client, have the proxy add
  `X-Forwarded-For` and set `WEBUI_TRUST_PROXY=1`. The count then uses the last
  entry of the header, which is the one your proxy added. Without the variable
  the header is ignored and all senders share one count. Do not set it when
  the UI can also be reached directly: a sender could then write the header
  itself.

| Proxy does this to `Host` | Token sign-in form works when |
| --- | --- |
| Keeps `Host` | Always |
| Replaces `Host` and sends `X-Forwarded-Host` | Always |
| Replaces `Host`, sends neither | `WEBUI_BASE_URL` is set to the address you open (read when the web UI starts); over HTTPS browsers send `Sec-Fetch-Site` and it works without |

The sign-in form makes no host check, so a token sign-in works under any host
name. Its cross-site check passes when the browser sends
`Sec-Fetch-Site: same-origin`. Without that header it passes when the host of
`Origin` equals `Host`, or equals the first name in `X-Forwarded-Host`, or
when `Origin` is the address in `WEBUI_BASE_URL`.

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
| `compilationFolderTemplate` | `Compilations/{album}` | Folder of a compilation. |
| `noAlbumFolderTemplate` / `noAlbumFileTemplate` | `{artist}/Unknown Album` / `{title}` | Folder and file name of a track without an album. |
| `truncate` | none | Longest file or folder name, 20 to 255 characters. `0` or `null` is no limit. |
| `language` | `en-US` | Language of the tags, as Apple Music names it. |
| `coverFormat` / `coverSize` | `jpg` / `1200` | Cover art: `jpg`, `png` or `raw`, and its width in pixels. |
| `prunePlaylistEntries` | `true` | Leave a track out of the `.m3u8` when its file is not in the library. `false` keeps the line. Tracks that Apple does not offer are never listed: gamdl names no file for them. |
| `safeFilenames` | `false` | ASCII-only filenames. |
| `concurrency` | `1` | Playlists synced in parallel. |
| `autoUpdate` / `autoUpdateGamdl` / `autoUpdateInterval` | `true` / `true` / `86400` | Self-update behaviour. |

With `alac` or `atmos`, a track that Apple does not offer in that quality is
downloaded as AAC. gamdl's own documentation says that `alac` probably does not
work with a `cookies.txt` sign-in: Apple can list the lossless stream and then
refuse it, and those tracks are missing from the library. Use `aac-legacy` if
that happens.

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
| `read_log` | Last lines of the downloader log, or of its lines that contain a text (80 lines unless `lines` says otherwise, at most 400) | no |
| `check_sync`, `check_downloads` | Start a check, retry downloads | no |
| `find_replacements`, `search_recordings`, `search_service` | Search Apple Music or YouTube Music: for a problem track, for a track to add, or for any words | no |
| `get_rules` | The library rules | no |
| `decide`, `apply_changes`, `set_rules` | Record a decision, apply the changes to the playlist that is copied to, change the library rules | yes |

`search_service` changes nothing in a playlist, but it spends search allowance
like the other two search tools.

`decide`, `apply_changes` and `set_rules` are refused until you turn on "Let agents make
changes you approved" under **Settings → Agents**, and the agent must pass
`approved_by_user: true`. The server cannot check that you approved; the
switch is the control. An agent cannot renew a sign-in: expired cookies or a
disconnected service are reported as issues for you to fix in Settings.

| Fact | Value |
| --- | --- |
| Changes from a check (a plan) | Expire after 30 minutes: `apply_changes` is then refused, `get_decisions` has `can_apply: false`, and `get_status` lists the playlist as `changes_outdated` when nothing is undecided. `check_sync` makes a new plan. A track listed more than once has one row per copy with the same `source_id`; one decision covers all copies. `keep_recording` is remembered for the recording: every other track waiting for that same recording is kept too |
| `plan_id` | Changes after every `decide` and every search on a plan (`find_replacements`, `search_recordings`). The id used for the call is then void, as is one from before the last check: "This plan_id is no longer valid. Call get_decisions for the current one. Nothing was done." |
| Tool results | JSON text, also given as `structuredContent`, the same object. Each tool that answers with an object has an `outputSchema` for it. The fields of a plan are listed once, in the schema of `get_decisions`; `check_sync`, `find_replacements`, `search_recordings` and `decide` name `plan_id` and say that the answer has that shape. `set_rules` points to `get_rules` in the same way. `list_playlists` answers `{ "playlists": [...] }`. `read_log` and `check_downloads` answer in plain text, and so does every refusal (`isError: true`) |
| A search on YouTube Music | Costs 100 of the day's YouTube Data API units. `search_recordings` and `find_replacements` without `query` make two searches and cost 200. `get_status` shows the allowance |
| Searches by agents | 12 an hour in total across `find_replacements`, `search_recordings` and `search_service`. Further searches are refused with the minutes to wait. `find_replacements` and `search_service` state this limit in their descriptions |
| `candidates[]` | An item has `rule_issues` when the current library rules flag it. A typed search for an entry whose recording is unknown (for example a deleted video) is kept by the next check |
| After the library rules change | Each synced playlist that has been checked says so until it is checked again: "The library rules changed since the last check. Call check_sync." instead of reporting that nothing is waiting. In the web UI the playlist reads "Rules changed · check again"; `get_status` lists it as `rules_changed`. Saving rules that are identical to the saved ones changes nothing |
| After a sync's options change | The same happens, only for options that affect the plan: the mode (**Additions and removals** or **Additions only**), what is applied automatically (**Applying changes**), **Check against the library rules**, and the **Forget … remembered decisions** switch when decisions are remembered. **Download the Apple Music playlist** and pausing hourly checks are not among them. Agents get "The sync options changed since the last check. Call check_sync." In the web UI the playlist reads "Options changed · check again"; `get_status` lists it as `options_changed`. A playlist whose last check or apply failed says that instead. On a card and in `list_playlists` a failed or running download is shown first; `get_status` then still lists `rules_changed` or `options_changed`. |
| Status of a synced playlist | In the web UI a card reads "N waiting to apply" while a track to add is undecided or the changes are more than 30 minutes old, for example "5 to decide · 2 waiting to apply", and "N ready to apply" only when Apply can be pressed. `list_playlists` and `get_status` count instead: "7 changes, 5 need a decision" |
| Removals when Apple Music is copied to | Marked `by_hand` in `get_decisions`. `apply_changes` adds the additions only and returns `changes_left` and, while changes are left, the new `plan_id`. A check with only such removals is reported as `removals_by_hand`, for you. Each item of `removals[]` has `reason` (`"replaced"` or `"not_on_source"`) and `position` |
| `replace_entry` | On Apple Music the replacement is added; the old entry is listed under `removals[]` with `by_hand: true` and `reason: "replaced"` when Apple Music is copied to. When Apple Music is the playlist copied from, the old entry is not listed again: the answer's `remove_old_entry_by_hand` ends with "It is not listed again: tell the person now.", and the agent tells the person at once to remove it. Replacing there a track that shares an entry with another track keeps the share. A withdrawn entry is not offered its own recording as a replacement. On either service, a target that is already in the playlist is not added again: that entry is kept, the answer has `kept_existing: true`, and the old entry is removed or listed the same way. Refused, with nothing done: a target that is the entry being replaced, and a target that is an entry already replaced and still in the playlist. A refusal made before any music service is asked (a wrong argument, an out-of-date `plan_id`, nothing to apply, the hourly search limit, another check or change still running) ends with "Nothing was done." A failure reported by a service says what was sent instead, for example "Nothing further was sent." Refusals for a missing approval or the Settings switch begin "Not done." `position` on removals and problems is counted from 1 |
| `choose_recording` for a track to add | A recording that is already in the playlist as another track's counterpart is not added a second time: the two tracks share that entry |
| After a replacement | Search results for the other problem tracks are saved, so they keep their candidates and need no second search. Until a read lists the new recording, for at most 10 minutes, it is treated as present, on YouTube Music too, so an automatic sync cannot add it twice |
| When `apply_changes` is refused | "Nothing to apply: only problem tracks are left. Decide keep_entry or replace_entry for each. Nothing was done." or "The last check found nothing to add, remove or decide. Nothing was done." The refusal for a plan with only by-hand removals also ends with "Nothing was done." While an apply is running: "These changes are being applied now. Try again in a moment. Nothing was done." After it: "These changes were already applied. Call check_sync to see what is new. Nothing was done." With undecided additions: "2 of the additions still need a decision. Call get_decisions. Nothing was done." After an apply that failed: "These changes are out of date. Call check_sync. Nothing was done." `decide`, `find_replacements` and `search_recordings` give the same three answers for a plan that is being applied, was applied or failed. `get_decisions` gives the reason in `cannot_apply_because` whenever `can_apply` is false |
| Recordings that are gone | When the service no longer has a recording, `apply_changes` adds the other tracks and names the one left out in `next`. It waits in `get_decisions`, and removals wait with it |
| Problem tracks after `apply_changes` | `problems_left` counts the problem tracks still listed; they are not counted in `changes_left`. They keep the plan waiting (`state` stays `pending`, with a new `plan_id` in the answer), so `get_decisions`, `get_status` and `list_playlists` go on listing them, as the web UI does. When the playlist could not be read again after the apply, the plan is `failed`: call `check_sync` first |
| `set_rules` | Changes only the parts it is given; the rest of the rules stay as they are. The answer's `check_again_pair_ids` lists the pair_ids to check again. `yearFrom` and `yearTo` take 1880 to 2200 or `null` |
| Arguments | Checked against each tool's schema. A wrong or unknown argument is refused with a message that names it |
| Sign-in wait | After 10 wrong tokens or passwords from any sender (from the same client with `WEBUI_TRUST_PROXY=1`), every Bearer request, a correct one included, gets HTTP 429 with `Retry-After` for 60 seconds. The count is cleared only after 10 minutes without a wrong one; until then each further wrong one starts another 60-second wait. A wrong one sent during a wait is not checked and does not restart the 10 minutes. A correct sign-in does not clear it. The body is `{"error": …}`, not a JSON-RPC error |
| Request body | At most 100 KB. A larger one gets HTTP 413 |
| Content-Type | Must be `application/json` (a `charset` parameter is accepted). Anything else, or no header, gets HTTP 415 with error -32600 "Content-Type must be application/json." |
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
patched, so a track removed from the playlist upstream is removed locally too. If every
track was removed, the last file is kept.
A track without a file is left out (see `prunePlaylistEntries`) and counted in the
UI, so players never show dead entries. A track that was downloaded before and
fails now keeps its line. A playlist file no longer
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
| "Apple refused the request (403)" | Cookies no longer valid, no active subscription, or another storefront | Upload a fresh `cookies.txt` first. If it stays, check the account has Apple Music, and that the playlist is visible to it |
| Files owned by `root` on the host | Container runs as root by default | Set `PUID`/`PGID` in `.env` and recreate, then `sudo chown -R` the music folder to that user: what is already there stays with `root` ([Permissions](docs/TROUBLESHOOTING.md#permissions)) |
| Playlist file has fewer tracks than Apple shows | Some tracks are unavailable in your storefront, or failed to download | "N not available from Apple" on the playlist's page is expected. "Some tracks failed" ("Some downloads failed" on a synced playlist) comes with the reason and what to do; they are tried again at each check |
| Downloader keeps restarting | Look at the actual error | **Activity** tab, or `docker compose logs gamdl-downloader` |
| UI loads but shows the notice "The downloader is not responding", and "Downloader offline" in the top bar | Downloader container is down | `docker compose ps`, then check its logs |
| "This address is not one the web UI answers to" (HTTP 421) | No sign-in is set and the UI was opened under a host name it does not answer to | Add the host name to `WEBUI_ALLOWED_HOSTS`, or set `WEBUI_BASE_URL` to the address, then run `docker compose up -d`. See [Access without a sign-in](#access-without-a-sign-in) |
| "Too many failed sign-in attempts" (HTTP 429) | 10 wrong tokens or passwords. All senders share one count unless `WEBUI_TRUST_PROXY=1` is set | Wait 60 seconds, then sign in. Until 10 minutes pass without a wrong one, each further wrong one starts another 60-second wait; a correct sign-in does not clear the count. A browser that is already signed in keeps working |
| Build fails fetching N_m3u8DL-RE | Network blocks the GitHub **API** | Keep `NM3U8DLRE_VERSION=pinned` (the default) — it downloads a release directly and never calls the API |
| Build fails fetching N_m3u8DL-RE | Network blocks github.com entirely | See [troubleshooting](docs/TROUBLESHOOTING.md#builds-behind-a-restricted-network) |

Logs are at `config/logs/downloader.log` on the host, and in the **Activity**
tab, which streams them live. Credentials are redacted before anything is
written.

---

## Updating

Rebuild the local images to update the application. The optional Watchtower
profile has been removed. If you used it, stop and remove just that service
before pulling with `docker compose --profile updates rm -sf auto-updater`.

```bash
git pull --ff-only
docker compose build --pull
docker compose up -d
```

gamdl and N_m3u8DL-RE are kept current inside the running container, see
**Settings → Updates**. The command above is for this project's own changes.

## Upgrading from v1

```bash
git pull && docker compose up -d --build
```

If you open the UI under a public host name and have no sign-in set, add that
name to `WEBUI_ALLOWED_HOSTS` (or set `WEBUI_BASE_URL`) before upgrading;
otherwise the UI answers HTTP 421.

If a sign-in is set, every browser signs in once more after the upgrade: the
session cookie is now a signature made with a key in `config/.session-key`.

Nothing else is needed. On first start the daemon migrates `settings.json` to the current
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
export CONFIG_DIR=../config   # else /config is used; the watcher needs the same
npm run dev                   # http://localhost:3000
npm run sync:watch            # separate terminal: hourly checks of synced playlists
```

The downloader's tests do not need gamdl installed, and none of them touch the
network.

Further reading: [architecture](docs/ARCHITECTURE.md) ·
[playlist sync](docs/CROSS_PLATFORM_SYNC.md) ·
[migration](docs/MIGRATION.md) · [troubleshooting](docs/TROUBLESHOOTING.md)

---

## Credits

Downloading is done by [gamdl](https://github.com/glomatico/gamdl) and
[N_m3u8DL-RE](https://github.com/nilaoda/N_m3u8DL-RE). This project schedules
them, keeps the playlist files honest, and puts a UI on top.

Use it with an Apple Music subscription, for content you are entitled to.

MIT licensed.
