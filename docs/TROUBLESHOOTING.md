# Troubleshooting

[Upgrade](MIGRATION.md) · [Settings](CONFIGURATION.md) · [Sync](CROSS_PLATFORM_SYNC.md) · [MCP](MCP.md)

Start with **Activity** and the affected playlist. Run these commands from
the project folder on the Docker host. For the [trial](MIGRATION.md#try-one-playlist),
replace `docker compose` with `./scripts/trial.sh` in every command.

```sh
docker compose config --quiet
docker compose ps
docker compose exec gamdl-downloader doppler doctor
```

The doctor checks the installed CLI, saved sign-in, playlist list, folder
access and downloader heartbeat. It does not contact Apple. If you only
sync playlists, you can ignore a missing download sign-in.

## Downloads

**Cannot read a saved file.** Back up the affected file privately.
Check [permissions](#permissions) and UTF-8 encoding. Use regular files
for settings and playlists. Restore invalid JSON from a known good backup.
The downloader retries on its own. Reload the web page after a repair.

| What you see | What to check |
| --- | --- |
| Sign-in required or expired | Open **Settings → Apple Music sign-in for downloads** or run `docker compose exec gamdl-downloader doppler auth` in an interactive terminal. Apple may ask for a verification code |
| No sign-in form | Check the [web login and address](CONFIGURATION.md#apple-music-sign-in-window). Use the same user IDs on both containers and keep the shared `doppler-login` volume. The trial uses only the terminal |
| Browser sign-in unavailable | Check that the downloader can write to its private `/dev/shm` and both containers share the login volume. Use the terminal command above if needed |
| Code expired | Start over in one window. Enter the code within two minutes. After five unsuccessful starts, wait ten minutes |
| “Requires an interactive terminal” | Omit `-T`. Use a terminal on the host or an interactive SSH session. Keep the password and code out of scripts |
| Downloader busy | Wait for the current download, update or sign-in. Use one downloader per config folder. Leave lock files in place |
| Account unavailable | Check the [folder permissions](#permissions) and ownership. The account directory must be private. Do not replace it with a symbolic link |
| Session saved, still waiting | Select **Playlists → Check downloads now** when ready to check all downloads. The next download validates the session |
| Apple reports 401 or a sign-in prompt | Sign in again for downloads. A MusicKit connection alone cannot download files |
| Apple reports 403 | Check the subscription, account, region and playlist access. For a private playlist use the owning account. Try the default AAC setting |
| Apple reports 404 or no tracks | Open the original playlist. Check its sharing settings and whether it contains supported songs in your region |
| Apple reports 429 or a server error | Let the next scheduled check run. Reduce **Tracks at a time** and increase the interval if the problem repeats |
| Some tracks failed | Inspect the playlist and **Activity**. Try AAC. A listed stream can still be unavailable for this account |
| Download stalled or killed | Check free space, memory, network and system time. Start with one track at a time. A download can stop after 15 minutes without output or 6 hours overall |

## Existing music and playlists

**The first scan takes a long time.** The new index reads the tags of
existing music. Check that `MUSIC_HOST_PATH` is mounted and readable,
especially on a network share. Check that `config/.gamdl` is writable
and supports SQLite locking. A failed scan pauses downloads. Fix the
storage problem and try again. Keep the old index and your backup.

**An existing track downloads again.** Confirm **Re-download existing
files** is off. Keep the same folder and file templates. Check the original
file for an Apple track ID. A private library ID can differ from that tag.
Keep the original paths for private or untagged files.
If many files start downloading again, stop the downloader with
`docker compose stop gamdl-downloader` and check the mount before continuing.

**The playlist stayed the same.** An interrupted or incomplete run keeps
the last good file. Check available space, permissions and any missing
tracks. An empty result cannot replace a playlist. The default location is
`./downloads/playlists/` under the project folder.

**A playlist is missing or appears twice.** Check the configured URL,
title overrides, old `.m3u` files and the playlist folder's `.trash/`.
Unclaimed files can move there. Back up the files before restoring a name.
Intentional repeated tracks keep their positions.

**Navidrome shows old entries.** Check that it sees the same library,
including the paths relative to the `.m3u8`. Run a scan in Navidrome.
For automatic scans, verify the address and account in your private
[Navidrome settings](CROSS_PLATFORM_SYNC.md#downloads-and-navidrome).
Inside a container, `localhost` refers to that container.

## Permissions

- Set `PUID` and `PGID` together in `.env`. On Linux, `id -u` and `id -g`
  show the current IDs. Use the account that owns the music and config.
  Run `docker compose up -d --wait` after changing settings in `.env`.
- The downloader needs write access to `/config`, `/data/music` and
  `/data/temp`. Existing subfolders in the library keep their ownership.
  The UI reads the music library through a read-only mount.
- The private session folder requires mode `0700` and the file `0600`.
  Check the host filesystem's support for ownership, locks and atomic
  rename. If a share cannot enforce these permissions, keep `config/` on
  a local Linux filesystem and mount only the music on the share.
- If `playlist-sync` is unhealthy, check that it can write
  `config/.playlist-sync-heartbeat`. Its health check runs locally.

## Opening the web UI

| Symptom | Action |
| --- | --- |
| Browser cannot connect | Check `docker compose ps` and `WEBUI_PORT`. Start at [localhost:3000](http://localhost:3000) on the Docker host. The default bind address is local only |
| Remote access stopped after upgrade | Configure [authentication and HTTPS](CONFIGURATION.md#web-access), then set `BIND_HOST` for the intended interface |
| 401 | Sign in with the configured web credentials. A separate MCP key cannot open the UI |
| 403 on a change | Open the configured origin directly. Check `WEBUI_BASE_URL` and the proxy's forwarded host and scheme |
| 421 | With no login, check the host and forwarded names. Set `WEBUI_BASE_URL` or add trusted names to `WEBUI_ALLOWED_HOSTS` |
| 429 on web sign-in | Stop retrying. Follow `Retry-After`. Ten wrong attempts start a 60-second wait. Allow ten minutes without a wrong attempt to clear the count |
| Blank or delayed Activity | Disable reverse proxy buffering for `/api/logs/stream`. Use the browser session. Tokens in URLs are refused |
| MCP returns 503 | Configure a web login and a different `MCP_AUTH_TOKEN`, then recreate the UI |

## Playlist sync

- Reconnect **Settings → Sync services** for MusicKit or Google failures.
  Check the developer token expiration and exact Google callback URL.
  A Google project in testing can issue refresh tokens that expire after
  seven days. See [account setup](CROSS_PLATFORM_SYNC.md#account-setup).
- **Check now** refreshes an expired plan. After an interrupted apply,
  review what is left before approving more changes. Some changes may
  already be visible on the destination service.
- If automatic changes stop, review flagged recordings, duplicate matches
  and the [removal limits](CROSS_PLATFORM_SYNC.md#applying-changes-automatically).
  Remove Apple Music entries manually when prompted. Reconnecting will
  not reset YouTube API quota.
- For a stalled check, read [running and storage](CROSS_PLATFORM_SYNC.md#running-and-storage)
  before touching a lock. A slow provider call can still be running.

## Builds and updates

Use the current Docker Compose plugin. After pulling changes, run

```sh
docker compose build --pull
docker compose up -d --wait
docker compose exec gamdl-downloader doppler check-gamdl
```

The downloader needs a glibc Linux image for gamdl 5 and its dependencies.
Clear any old 3.x `GAMDL_VERSION`. If a new release fails, pin a known
working 5.x release, disable automatic updates and rebuild. A failed
in-container update keeps the previous installation. Check free space
for the temporary environment and write access to `/opt/gamdl-updates`.

For a restricted network, allow the configured Docker, npm and Python
registries. Use your organization's trusted CA and Docker build secrets.
Keep private certificates, proxy credentials and registry tokens out of
Dockerfiles and build arguments. Keep TLS verification enabled.

## Sharing a problem

Record the version, the step that failed, the exact short error and whether
it also occurs with a fresh trial. Inspect logs locally. Remove private
data before sharing an excerpt. Never post `.env`, full Compose output,
session files or raw network traces. See [Security](../SECURITY.md).
