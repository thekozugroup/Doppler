# Configuration

[Quick start](../README.md#quick-start) · [Upgrading](MIGRATION.md) · [Security](../SECURITY.md)

Use [.env.example](../.env.example) as a reference. Put local values in
`.env` beside `compose.yaml`. After changing it, run `docker compose up -d`.
A restart alone keeps the old container environment. Use `docker compose
config --quiet` to check your configuration without printing secrets.

**Settings** writes `config/settings.json`. For each downloader option, a
saved value wins over the environment and the built-in default. The next
cycle reads changes. The [example settings](../config/settings.json.example)
show every key. Leave unneeded overrides out.

## Storage and permissions

| Variable | Default | Purpose |
| --- | --- | --- |
| `MUSIC_HOST_PATH` | `./downloads` | Host music folder mounted at `/data/music` |
| `PUID`, `PGID` | Empty | Set both to the owner's numeric user and group IDs. Unset keeps the original root default |
| `OUTPUT_LOCATION` | `/data/music` | Library root inside the containers |
| `PLAYLIST_M3U_DIR` | `/data/music/playlists` | Playlist output inside the containers |
| `TZ` | `UTC` | Log time zone |
| `LOG_LEVEL` | `INFO` | `DEBUG`, `INFO`, `WARNING` or `ERROR` |

For an existing library, point `MUSIC_HOST_PATH` at the same directory as
before. Keep the two internal paths unless you also change the mounts in
both services. On Linux, `id -u` and `id -g` print your IDs. Grant that
user access to the existing library and config folder. Startup adjusts
the config folder and library root. It skips the full music tree.

## Web access

| Variable | Default | Purpose |
| --- | --- | --- |
| `BIND_HOST` | `127.0.0.1` | Interface published by Docker. `0.0.0.0` listens on all IPv4 interfaces |
| `WEBUI_PORT` | `3000` | Port on the host |
| `WEBUI_BASE_URL` | Empty in Compose | Address you open in the browser. The example uses `http://localhost:3000` |
| `WEBUI_AUTH_TOKEN` | Empty | Web sign-in token, also accepted as a Bearer token |
| `WEBUI_USERNAME`, `WEBUI_PASSWORD` | Empty | HTTP Basic login when both are set |
| `MCP_AUTH_TOKEN` | Empty | Optional separate key for [agents](MCP.md). Requires web authentication |
| `WEBUI_ALLOWED_HOSTS` | Empty | Extra accepted host names when sign-in is off |
| `WEBUI_TRUST_PROXY` | Empty | Set to `1` only behind a trusted proxy that sets `X-Forwarded-For` |

Generate each token privately with `openssl rand -hex 32`. Put only the
result in `.env`. A browser session lasts 30 days. Changing the web token
or Basic credentials invalidates existing sessions. For token sign-in,
sign out under **Settings → This browser**. With HTTP Basic, clear site
data and cached HTTP credentials in the browser.

After ten wrong attempts, new credentials are refused for 60 seconds
with HTTP 429 and `Retry-After`. The count clears after ten minutes
without a wrong attempt. Existing browser sessions still work. Attempts
share one counter unless you enable the trusted proxy setting.

### Access without a sign-in

Anyone who can reach the UI can control it. A host check reduces DNS
rebinding risk. Doppler accepts IP addresses, single-label names such as
`localhost`, the host in `WEBUI_BASE_URL` and names ending in `.local`,
`.lan`, `.home`, `.internal`, `.localhost`, `.home.arpa` or `.ts.net`.
Every host in `Host`, `X-Forwarded-Host` and `Forwarded` must match.
Add other names to `WEBUI_ALLOWED_HOSTS` separated by commas. Avoid `*`,
which disables this check. A rejected host returns HTTP 421.

### Behind a reverse proxy

1. Set a web login, terminate HTTPS and set `WEBUI_BASE_URL` to the public
   origin, such as `https://music.example.com`.
2. Preserve `Host` or send the original in `X-Forwarded-Host`. Forward
   `X-Forwarded-Proto`. Keep the upstream port private.
3. Disable buffering for `/api/logs/stream`. The browser uses its session
   cookie. Never put a token in a URL.
4. Enable `WEBUI_TRUST_PROXY=1` only when the proxy controls the last
   address in `X-Forwarded-For` and direct connections are blocked.

### Apple Music sign-in window

**Settings → Apple Music sign-in for downloads** opens a separate window.
To use its form, set a Doppler token or username and password, recreate
the web container with `docker compose up -d` and sign in to Doppler.

- On the Docker host use `http://localhost:3000` or a loopback IP address.
  Adjust the port if necessary. Ordinary HTTP on a LAN address is refused.
- For remote access use the exact HTTPS origin in `WEBUI_BASE_URL`.
  Have the proxy set `X-Forwarded-Proto: https`. If it replaces `Host`,
  it must set `X-Forwarded-Host` to the original host and port and you
  must enable `WEBUI_TRUST_PROXY=1` as described above.
- Disable request body logging, recording and disk buffering at the proxy
  for `/api/account`. Use a trusted browser. Decline password saving.
- Enter the code in the same window within two minutes. Cancel an unfinished
  attempt before starting another. After five unsuccessful starts in ten
  minutes, wait before retrying.

Doppler passes the email, password and code through its web server in
memory. To keep them on the downloader, use the [interactive terminal](MIGRATION.md#sign-in-again-for-downloads).
This also works when the form is unavailable. The isolated trial uses
only the terminal.

## Downloads

| Saved key | Default | Effect |
| --- | --- | --- |
| `frequency` | `3600` | Seconds between cycles, minimum 60. Initial value from `FREQUENCY` |
| `concurrency` | `1` | 1–8 tracks at once within a single playlist |
| `overwrite` | `false` | Leave **Re-download existing files** off to reuse existing music |
| `outputLocation`, `playlistM3uDir` | See storage | Paths inside the downloader |
| `songCodec` | `aac-legacy` | Preferred quality. See below |
| `language` | `en-US` | Apple Music tag language |
| `downloadLyrics`, `lyricsFormat` | `true`, `lrc` | Save a lyrics file in `lrc`, `srt` or `ttml` format |
| `saveCover` | `false` | Save a separate image file |
| `coverFormat`, `coverSize` | `jpg`, `1200` | JPEG or PNG. Size in pixels applies to embedded and saved artwork. Old `raw` settings use JPEG |
| `truncate` | `null` | Optional filename limit from 20 to 255. gamdl 5 counts UTF-8 bytes |
| `safeFilenames` | `false` | Restrict playlist filenames for older shares. Initial value from `SAFE_FILENAMES` |
| `prunePlaylistEntries` | `true` | Omit missing files when building a playlist. An incomplete run keeps the previous playlist |

| Quality key | Requested order |
| --- | --- |
| `aac-legacy` | `aac-web`, `aac` |
| `aac` | `aac`, `aac-web` |
| `aac-he` | `aac-he`, `aac-he-web`, `aac-web` |
| `alac` | `alac`, `aac`, `aac-web` |
| `atmos` | `atmos`, `aac`, `aac-web` |

gamdl tries the next codec when a stream is absent. If Apple lists a stream
but refuses it, the track can fail. Try AAC first.

The six folder and filename templates are listed in the
[settings example](../config/settings.json.example). Keep existing templates
during an upgrade. A title override in `config/playlist-overrides.json`
takes priority over Apple's title. See the [example](../config/playlist-overrides.json.example).
Doppler keeps Unicode and adds a short suffix to distinguish names that
would collide on a case-insensitive filesystem.

## Playlist files

The default path is `./downloads/playlists/<name>.m3u8`. Paths are relative
to the playlist, so another container can mount the same library elsewhere.

```text
#EXTM3U
#PLAYLIST:Example
#EXTINF:214,Example Artist - Example Track
../Example Artist/Example Album/01 Example Track.m4a
```

Tracks retain their playlist order, including repeats. A completed check
can remove tracks from the playlist. It leaves the audio files on disk.
Keep unrelated playlists outside this folder. Unclaimed playlist files
may move to its `.trash` subfolder.

## Updates and optional services

- **Settings → Updates** controls gamdl 5.x updates. Both `autoUpdate` and
  `autoUpdateGamdl` must be true. The switch changes both. Initial values
  come from `AUTO_UPDATE` and `AUTO_UPDATE_GAMDL`. The interval
  (`autoUpdateInterval` or `AUTO_UPDATE_INTERVAL`) defaults to 86,400 seconds
  with a minimum of 300.
- `GAMDL_VERSION` is a 5.x build pin. Leave it empty for the newest 5.x
  release. Turn automatic updates off to keep a pin, then rebuild.
- For [playlist sync](CROSS_PLATFORM_SYNC.md#account-setup), set
  `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` and `WEBUI_BASE_URL`.
  `YOUTUBE_DAILY_QUOTA` defaults to 10,000 units.
- For [Navidrome](CROSS_PLATFORM_SYNC.md#downloads-and-navidrome), set
  `NAVIDROME_URL`, `NAVIDROME_USER` and `NAVIDROME_PASSWORD`. Only the
  downloader receives these variables.
