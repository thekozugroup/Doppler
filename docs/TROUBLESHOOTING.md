# Troubleshooting

Start here. It checks everything that commonly breaks and names the fix:

```bash
docker compose exec gamdl-downloader gamdl-sync doctor
```

Sample output:

```
 ✓  gamdl             version 3.9.1, 49 options detected
 ✓  N_m3u8DL-RE       /usr/local/bin/N_m3u8DL-RE
 ✓  ffmpeg            /usr/bin/ffmpeg
 ✗  cookies           no cookie file — upload cookies.txt in the web UI
 !  playlists         none configured — add one in the web UI
 ✓  library           /data/music
 ✓  playlist folder   /data/music/playlists
 ✓  temp folder       /data/temp
 ✓  config            /config
 ✓  daemon            last heartbeat 4s ago (state: sleeping)
```

`✗` stops downloads. `!` is worth a look but is not fatal. With `PUID` and `PGID`
set, the check runs as that user, as the downloader does.

---

## Nothing downloads

**"No cookie file" / the UI says Not signed in.** Upload a `cookies.txt` export
under **Settings → Apple Music sign-in**. See the on-page instructions for how to produce one.

**Downloads worked for weeks and then stopped.** Apple Music cookies expire.
The Apple Music sign-in page shows the expiry and the UI warns a week ahead. Re-export and
upload.

**"Apple refused the request (403)".** Upload a fresh `cookies.txt` first. If it
stays, the account has no active Apple Music subscription, or the playlist is
not visible in that account's country. Open the playlist URL in a browser signed
in to the same account.

**"Apple could not find that playlist".** The playlist was deleted or made
private. Open it from the Playlists page and choose Remove playlist.

**"Apple lists no tracks in this playlist".** Add tracks to it in Apple Music, or
remove the playlist here.

**"Apple refused some tracks in this audio quality".** Apple listed the track in
Lossless or another quality and then refused it. gamdl's documentation says that
this is usual for Lossless with a `cookies.txt` sign-in. Under **Settings** →
**Audio**, set **Quality** to **AAC**, which is what Apple's web player serves.

**"The download stood still for 15 minutes and was stopped".** Nothing came from
gamdl or its download tool in that time, usually because the connection hung. The
playlist is tried again at the next check. If it happens each time, set **Download
engine** to the other one. A single playlist also has a limit of 6 hours; the next
check goes on with the tracks that are missing.

**"The system ended the download, usually because the memory was full".** Set
**Playlists at a time** to 1, or give the container more memory.

**"The download stopped with an error", or "with an unexpected error. The activity
log has the details."** This is said when the reason is not one of those above.
**Show it in Activity** searches the whole current log for the playlist's lines: the
last one with "Error:" says how the download ended, in the words of gamdl or of the
system. An older log is in `config/logs`.

**"2 of 400 tracks failed. The activity log says why."** Enter `Error downloading` in
**Activity**: each failed track has one line with its title and the reason. They are
tried again at each check.

---

## The playlist file looks wrong

**Fewer tracks than Apple shows.** Some tracks are not available in your
storefront: the playlist's page shows "N not available from Apple". Or they failed
to download: the page shows "Downloaded, some tracks failed" with the reason, and
they are tried again at each check. The log names each one. A track without a file is
left out of the `.m3u8` so players do not show dead entries. With
`prunePlaylistEntries: false` a line stays when its file is gone; tracks that
Apple does not offer have no line in either case.

**A track I removed upstream is still in the file.** It should not be — the file
is rebuilt each cycle. If it persists, the cycle is failing before it gets that
far; check the Activity log. If you removed every track, the last file is kept: to
take it away, remove the playlist here.

**The filename has odd wide characters in it.** That is deliberate. `\ / : * ?
" < > | ;` cannot be stored in a filename on every platform, so they are
replaced with fullwidth lookalikes (`＼ ／ ： ＊ ？ ＂ ＜ ＞ ｜ ；`) that render
almost identically. Without this the characters would simply be deleted.

**Emoji show as boxes in my music server.** The file is UTF-8 and the emoji are
intact — that is a font problem in the player, not a naming problem. Confirm
with `ls` on the host.

**"The playlist file could not get its new name".** A playlist was given the name of
another one, whose own file could not be moved. The message names that playlist, and
its page shows the reason, for example a full disk. Both files are kept, and it is
tried again at each check.

**A playlist file vanished.** Files no configured playlist claims are moved to a
`.trash` folder inside the playlist directory, never deleted. Look there.

**Two playlists with the same name.** The second gets a `(abc123)` suffix, because
macOS and Windows treat names differing only by case as the same file. Give one
of them a different name in `config/playlist-overrides.json`.

---

## Permissions

**Downloaded files are owned by `root` on the host.** Set `PUID` and `PGID` in
`.env` to your own IDs (`id -u`, `id -g`) and recreate the containers. They
apply to all three containers, which share `/config` and must agree on a user.

Recreate rather than restart: the entrypoint adjusts ownership of the config
volume *and* the Python environment on start, and the latter is what keeps
self-update working. If you see "cannot update gamdl: /opt/venv is not writable"
in the log, the container was started before this was in place — recreate it.

```bash
docker compose down
sudo chown -R $(id -u):$(id -g) ./config ./downloads
docker compose up -d
```

Use your own folder in place of `./downloads` when `MUSIC_HOST_PATH` is set in
`.env`. The containers do not change the owner of files that are already in it.

**"Settings were not saved because the web UI could not write to its config folder", or "The web UI is not allowed to write to its config folder".** Same cause. The web
container must run as the same user as the downloader.

**"The downloader is not allowed to write to the music or playlist folder."** The
usual cause is that `PUID` was set after files had been downloaded as `root`: run the
`chown` above. Otherwise the folder is mounted read-only (remove `:ro` in
`compose.yaml` and recreate the containers), the disk was made read-only by the
system after an error, or **Settings → Files and folders** names a folder that is
not mounted.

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
`proxy_set_header Host $host;`). When the proxy sends `X-Forwarded-Host`, or
a `Forwarded` header with `host=`, every name in them must be an allowed host
too. A name with characters a browser
cannot send is refused; a trailing dot on an allowed name is accepted. Setting
`WEBUI_AUTH_TOKEN` or `WEBUI_USERNAME`/`WEBUI_PASSWORD` removes the host
check, because every request then has to sign in.

**"Too many failed sign-in attempts" (HTTP 429).** After 10 wrong tokens or
passwords, none is checked for 60 seconds, the right one included. The answer
carries `Retry-After` and the body `{"error": …}`. Wait, then sign in. The count is cleared only after 10 minutes without a wrong one; until then each further wrong one starts another 60-second wait. A wrong one sent during a wait is not checked and does not restart the 10 minutes. A correct sign-in does not clear it. A browser that is already signed in keeps working. All senders share
one count. Behind a reverse proxy that adds `X-Forwarded-For`, set
`WEBUI_TRUST_PROXY=1` to count each client on its own; the last entry of the
header is used.

**The token sign-in form answers "This request came from another site" behind
a reverse proxy.** The proxy replaces `Host` and sends no `X-Forwarded-Host`,
and the browser sent no `Sec-Fetch-Site` header (browsers send it over HTTPS
and on localhost). Do one of these, then run `docker compose up -d` if you
changed `.env`: forward the original host (nginx: `proxy_set_header Host $host;`),
have the proxy send `X-Forwarded-Host`, or set `WEBUI_BASE_URL` to the address
you open. The form makes no host check, so `WEBUI_ALLOWED_HOSTS` does not
matter here.

**"This request came from another site, so it was refused" (HTTP 403) on
another action.** A request that changes something, or that lists a music
service's playlists, must come from the UI's own address. When the browser
sends `Sec-Fetch-Site`, that header decides. Otherwise the host of `Origin`
must equal `Host`, or `Origin` must be the address in `WEBUI_BASE_URL`;
`X-Forwarded-Host` is not read here. Behind a reverse proxy that rewrites
`Host`, set `WEBUI_BASE_URL` to the public address. A script that lists
playlists with `GET /api/bridge?playlists=` must send an `X-Requested-With`
header or `Authorization: Bearer`.

### Builds behind a restricted network

**`docker compose up` fails fetching N_m3u8DL-RE.** There are two different
causes, and only one of them the default handles.

If your network blocks the GitHub *API* (`api.github.com`), the default
`NM3U8DLRE_VERSION=pinned` is already the fix — it downloads a known-good
release directly and never calls the API. `NM3U8DLRE_VERSION=latest` and a
version number need the API.

If `github.com` itself is blocked, there are two ways.

**With a mirror.** Fetch the release on a machine that can reach GitHub, serve
it from anywhere the build can see, and point the build at it:

```bash
# On a machine with access
curl -fLO https://github.com/nilaoda/N_m3u8DL-RE/releases/download/v0.6.0-beta/N_m3u8DL-RE_v0.6.0-beta_linux-x64_20260629.tar.gz

# Then, from a host the build can reach
NM3U8DLRE_URL=http://your-mirror/N_m3u8DL-RE_v0.6.0-beta_linux-x64_20260629.tar.gz \
  docker compose build gamdl-downloader
```

`NM3U8DLRE_URL` replaces the download address, whatever the version is set to.

**Without N_m3u8DL-RE.** Set `NM3U8DLRE_VERSION=none` in `.env`, then run
`docker compose up -d --build`. Downloads then need the other engine, yt-dlp,
which comes with gamdl and is slower: choose it under **Settings → Audio →
Download engine**, or set `DOWNLOAD_MODE=ytdlp` in `.env` if nothing has been
saved under Settings yet.

**Builds fail with a TLS or certificate error.** A corporate proxy is
intercepting the build. Configure Docker's build proxy settings rather than
disabling verification.

---

## Playlist sync

| Message or symptom | Cause | Fix |
| --- | --- | --- |
| "…daily request limit was reached" | The Google project's daily YouTube Data API allowance is used up | Wait for it to reset at midnight Pacific time, then select **Check now**. Reconnecting does not help |
| "The YouTube Music session expired" | Google no longer accepts the saved sign-in | **Settings → Sync services**: select **Disconnect** for YouTube Music, then **Connect** |
| "…refused access. Disconnect and reconnect it in Settings" | The service rejected the saved sign-in or its permissions | **Settings → Sync services**: **Disconnect**, then **Connect**, and allow the playlist permissions |
| The changes listed for a sync are gone, and its status is "Last check failed" | A check that fails clears the list, because it may no longer be right. Remembered decisions are kept | Read the reason under the playlist's name, then select **Check now** |
| "Another check or change is still running", or "“…” is being checked. Try again when the check is finished." | A check or an apply holds the lock | Try again in a moment. A lock left by a stopped process is taken over at once when that process is gone, otherwise after 10 minutes. If the message persists longer, stop the web UI and watcher, remove `config/bridge/.operation-lock`, and restart |
| "Nothing applied: … because the playlist had tracks at an earlier check and is empty now" | The playlist that is copied to was emptied, or the service did not list its tracks | If you emptied it, select **Apply**. If not, open it in the music service. If its tracks are there, do not apply, as they would be added twice: select **Check now** later |
| "This playlist had tracks on … at an earlier check and is empty now", with removals listed | The playlist that is copied from was emptied, or the service did not list its tracks | If you emptied it, select **Apply**, or remove the tracks yourself where Apple Music is copied to. If not, leave them: open it in the music service, then select **Check now** later |
| "…no longer has that recording", or "…no longer has the recording chosen for it" | The service withdrew the recording after it was found | Choose another recording for that track, or select **Search** beside it |
| "…could not find that playlist or track" | The playlist was deleted, or it is a new Apple Music playlist without tracks | Add one track to a new Apple Music playlist, then select **Check now**. If it was deleted, remove the sync and set it up with another playlist |
| Removals are listed under "Remove these yourself in Apple Music" | Apple's API cannot remove playlist tracks | Remove those tracks in Apple Music, then select **Check now**. **Apply** still adds the tracks to add. To stop listing removals, choose **Additions only** in **Sync options**. The old track of a replacement stays listed until you remove it |
| "Applying these changes was interrupted before it finished, so some of them may have been made. Select Check now to see what is left." | The web UI or the watcher stopped while it was applying changes | Select **Check now**. The new check lists what is still to add or remove |
| "Rules changed · check again" or "Options changed · check again" | The library rules or this sync's options changed after the last check | Select **Check now** |
| "Applying changes…" stays on a card | Changes are being written to the music service | Wait. If the web UI was stopped meanwhile, the card reads "Last apply failed" at the next load: select **Check now** |
| "Apply not confirmed" | The web UI stopped answering while changes were written, so the page cannot know how it ended | Make the web UI reachable again. The page then shows the result by itself |
| An agent's `decide`, `apply_changes` or `set_rules` call is refused | Agents may not make changes | Turn on "Let agents make changes you approved" under **Settings → Agents** |
| An agent's search is refused | Agents may make 12 searches an hour in total | Wait the minutes the refusal names, or search on the playlist's page |

See [Cross-platform sync](CROSS_PLATFORM_SYNC.md) for what a check and an apply
do.

---

## Updates

**PyPI has a newer gamdl than the container.** gamdl 4 replaced its command line
and signs in with an Apple Account instead of `cookies.txt`. This project cannot
use it yet, so images and updates stay on the newest 3.x release.

**"The installed gamdl cannot be used with this version".** The image was built
with gamdl 4 or later, or gamdl does not start. With **Update gamdl
automatically** on, the downloader installs a release it can use at its next
check. Otherwise run `docker compose up -d --build`, with `GAMDL_VERSION` in
`.env` empty or set to a 3.x release. `gamdl-sync doctor` names the reason.

**gamdl updated and now nothing works.** It should have rolled itself back — the
updater accepts an upgrade only when `gamdl --version` and `gamdl --help` work and
every option a download needs is there. Check `config/.update-state.json` for `rolledBack: true` and the log
for the reason. To pin a known-good version:

1. Turn off **Settings → Updates → Update gamdl automatically**. The setting
   wins over `AUTO_UPDATE_GAMDL` in `.env` once anything has been saved under
   Settings.
2. Set the version in `.env`, for example `GAMDL_VERSION=3.8.5`. It has to be a 3.x
   release from 3.8 on.
3. Run `docker compose up -d --build`.

**I want to update immediately rather than waiting for the interval.**

```bash
rm -f config/.update-state.json
docker compose restart gamdl-downloader
```

The check runs at the start of a cycle, when the interval has passed since the
last one. The file holds the time of the last one, so a restart alone does not
start a check. **Keep tools updated** has to be on.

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
