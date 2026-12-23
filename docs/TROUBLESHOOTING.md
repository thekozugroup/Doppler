# Troubleshooting

Start here. It checks everything that commonly breaks and names the fix:

```bash
docker compose exec gamdl-downloader gamdl-sync doctor
```

Sample output:

```
 ✓  gamdl             version 3.8.5
 ✓  gamdl options     47 options detected
 ✓  N_m3u8DL-RE       /usr/local/bin/N_m3u8DL-RE
 ✓  ffmpeg            /usr/bin/ffmpeg
 ✗  cookies           no cookie file — upload cookies.txt in the web UI
 !  playlists         none configured — add one in the web UI
 ✓  library           /data/music
 ✓  playlist folder   /data/music/playlists
 ✓  temp folder       /data/temp
 ✓  config            /config
```

`✗` stops downloads. `!` is worth a look but is not fatal.

---

## Nothing downloads

**"No cookie file" / the UI says Not signed in.** Upload a `cookies.txt` export
under **Settings → Apple Music sign-in**. See the on-page instructions for how to produce one.

**Downloads worked for weeks and then stopped.** Apple Music cookies expire.
The Apple Music sign-in page shows the expiry and the UI warns a week ahead. Re-export and
upload.

**"Apple refused the request (403)".** Either the account has no active Apple
Music subscription, or the playlist is not visible to that account's storefront.
Open the playlist URL in a browser signed in to the same account.

**"Apple could not find that playlist".** The playlist was deleted or made
private. Open it from the Playlists page and choose Remove playlist.

**Tracks are skipped with a `.wvd` message.** Lossless and Atmos need a Widevine
device file at `/config/device.wvd`. Without one, use the AAC quality setting —
it needs no device file and is what Apple's own web player serves.

---

## The playlist file looks wrong

**Fewer tracks than Apple shows.** Some tracks are not available in your
storefront, or failed to download. The playlist's page shows the count as
"missing"; the log names each one. Missing tracks are deliberately left out of
the `.m3u8` so players do not show dead entries — turn that off with
`prunePlaylistEntries: false` if you would rather keep them.

**A track I removed upstream is still in the file.** It should not be — the file
is rebuilt each cycle. If it persists, the cycle is failing before it gets that
far; check the Activity log.

**The filename has odd wide characters in it.** That is deliberate. `\ / : * ?
" < > | ;` cannot be stored in a filename on every platform, so they are
replaced with fullwidth lookalikes (`＼ ／ ： ＊ ？ ＂ ＜ ＞ ｜ ；`) that render
almost identically. Without this the characters would simply be deleted.

**Emoji show as boxes in my music server.** The file is UTF-8 and the emoji are
intact — that is a font problem in the player, not a naming problem. Confirm
with `ls` on the host.

**A playlist file vanished.** Files no configured playlist claims are moved to a
`.trash` folder inside the playlist directory, never deleted. Look there.

**Two playlists with the same name.** The second gets a `(abc123)` suffix, because
macOS and Windows treat names differing only by case as the same file. Give one
of them a different name in `config/playlist-overrides.json`.

---

## Permissions

**Downloaded files are owned by `root` on the host.** Set `PUID` and `PGID` in
`.env` to your own IDs (`id -u`, `id -g`) and recreate the containers. Set them
for **both** services — they share `/config` and must agree on a user.

Recreate rather than restart: the entrypoint adjusts ownership of the config
volume *and* the Python environment on start, and the latter is what keeps
self-update working. If you see "cannot update gamdl: /opt/venv is not writable"
in the log, the container was started before this was in place — recreate it.

```bash
docker compose down && docker compose up -d
sudo chown -R $(id -u):$(id -g) ./config ./downloads
```

**The UI shows "permission denied" writing settings.** Same cause. The web
container must run as the same user as the downloader.

---

## Containers

**The downloader keeps restarting.** Read the actual error:

```bash
docker compose logs --tail 100 gamdl-downloader
```

**The UI shows the notice "The downloader is not responding", and "Downloader
offline" in the top bar.** The daemon publishes a heartbeat
every 15 seconds; the UI reports it stale after two minutes.

```bash
docker compose ps
docker compose logs --tail 50 gamdl-downloader
cat config/.downloader-heartbeat
```

**The web container is unhealthy after I set an auth token.** It should not be —
`/api/health` is deliberately outside the auth check for exactly this reason. If
it happens, confirm you are on a current image (`docker compose build --no-cache webui`).

### Opening the web UI

**"This address is not one the web UI answers to" (HTTP 421).** No sign-in is
set, and the UI was opened under a host name it does not answer to. Without a
sign-in it answers only to an IP address, a name with no dot (`localhost`,
`nas`), a name ending in `.local`, `.lan`, `.home`, `.internal`, `.localhost`,
`.home.arpa` or `.ts.net`, the host of `WEBUI_BASE_URL`, and the names in
`WEBUI_ALLOWED_HOSTS`. Fix it in `.env`, then recreate the web container:

```sh
# either: the address you open the UI at
WEBUI_BASE_URL=https://music.example.com
# or: extra host names, comma-separated
WEBUI_ALLOWED_HOSTS=music.example.com
```

Behind a reverse proxy, also forward the original host (nginx:
`proxy_set_header Host $host;`). Setting `WEBUI_AUTH_TOKEN` or
`WEBUI_USERNAME`/`WEBUI_PASSWORD` removes the host check, because every
request then has to sign in.

**"Too many failed sign-in attempts" (HTTP 429).** After 10 wrong tokens or
passwords from one client, sign-in attempts are refused for 60 seconds. Wait,
then use the right token. Clients are told apart by the first address in
`X-Forwarded-For`; a reverse proxy that does not send it makes all clients
count as one.

**"This request came from another site, so it was refused" (HTTP 403).** A
request that changes something must come from the UI's own address. Behind a
reverse proxy that rewrites `Host`, set `WEBUI_BASE_URL` to the public address.

### Builds behind a restricted network

**`docker compose up` fails fetching N_m3u8DL-RE.** There are two different
causes, and only one of them the default handles.

If your network blocks the GitHub *API* (`api.github.com`), the default
`NM3U8DLRE_VERSION=pinned` is already the fix — it downloads a known-good
release directly and never calls the API. Only `NM3U8DLRE_VERSION=latest` needs
the API.

If `github.com` itself is blocked, no build-time setting helps: the release
tarball has to come from somewhere. Fetch it on a machine that can reach GitHub,
serve it from anywhere the build can see, and point the build at it:

```bash
# On a machine with access
curl -fLO https://github.com/nilaoda/N_m3u8DL-RE/releases/download/v0.2.1/N_m3u8DL-RE_v0.2.1_linux-x64_20240828.tar.gz

# Then, from a host the build can reach
NM3U8DLRE_URL=http://your-mirror/N_m3u8DL-RE_v0.2.1_linux-x64_20240828.tar.gz \
  docker compose build gamdl-downloader
```

`NM3U8DLRE_URL` overrides the download location entirely. Failing that, set
`DOWNLOAD_MODE=ytdlp` — yt-dlp ships with gamdl, so the image needs no external
binary at all, at some cost in download speed.

**Builds fail with a TLS or certificate error.** A corporate proxy is
intercepting the build. Configure Docker's build proxy settings rather than
disabling verification.

---

## Updates

**gamdl updated and now nothing works.** It should have rolled itself back — the
updater runs `gamdl --version` and re-probes its options before accepting an
upgrade. Check `config/.update-state.json` for `rolledBack: true` and the log
for the reason. To pin a known-good version:

```bash
# .env
GAMDL_VERSION=3.8.5
AUTO_UPDATE_GAMDL=false
```

then `docker compose up -d --build`.

**I want to update immediately rather than waiting for the interval.**

```bash
docker compose restart gamdl-downloader
```

The check runs at the top of each cycle when it is due.

---

## Getting more detail

```bash
# Verbose logging
echo "LOG_LEVEL=DEBUG" >> .env && docker compose up -d gamdl-downloader

# What the daemon thinks its configuration is
docker compose exec gamdl-downloader gamdl-sync show-config

# Trigger a sync from the command line
docker compose exec gamdl-downloader gamdl-sync sync-now

# Follow the log file the UI reads
tail -f config/logs/downloader.log
```

Credentials are redacted before anything reaches the log, so log excerpts are
safe to share in a bug report. Include the output of `gamdl-sync doctor` and
`gamdl-sync show-config`.
