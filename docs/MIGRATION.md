# Upgrading to Doppler

[Quick start](../README.md#quick-start) · [Configuration](CONFIGURATION.md) · [Troubleshooting](TROUBLESHOOTING.md)

**Downloads need a new Apple Music sign-in.** Gamdldocker is now called
Doppler. Keep the same checkout, `.env`, `config/`, music folder and
Compose project for your upgrade.
You can keep the old directory name.

## Try one playlist

Test in a **fresh checkout** first. The trial requires Docker Compose 2.24.4
or later and a free port 3300. Run it on a private computer. This local
test uses no web login. It has its own containers, images, temporary volume
and `trial/` folder. It ignores your installation's `.env` and Compose overrides.

```sh
git clone https://github.com/thekozugroup/Doppler.git Doppler-test
cd Doppler-test
./scripts/trial.sh build --pull
./scripts/trial.sh up -d --wait
./scripts/trial.sh exec gamdl-downloader doppler auth
```

1. Enter your Apple Account details only in the terminal. Never send
   credentials, verification codes, session files or raw logs to anyone.
2. Open [localhost:3300](http://localhost:3300). Confirm the download sign-in
   in **Settings**. Leave **Re-download existing files** off.
3. In **Playlists → Add playlist**, paste one small Apple Music playlist
   you have permission to download. Select **Download**. Check **Activity**.
4. After the first download completes, compare the entries in
   `trial/downloads/playlists/` with the original playlist, including its
   order and any repeats. Run `./scripts/trial.sh snapshot`.
5. Select **Check downloads now**. Wait for the check to complete and run
   `./scripts/trial.sh verify`. It checks that the order, file list, sizes
   and modification times stayed the same. The snapshot stores only two
   hashes in `trial/config/.trial-check.json`. Neither command reads audio
   or prints filenames.
6. End the trial from the test folder.

```sh
./scripts/trial.sh exec gamdl-downloader doppler logout
./scripts/trial.sh down
```

The local files remain under `trial/`. Keep them private. Sign in separately
on the real installation. In the trial, always use `./scripts/trial.sh`
for Compose commands.

## Before updating the existing installation

1. Wait for any download, sync or apply to finish. In **Settings**, leave
   **Re-download existing files** off. Review any scheduled automatic
   playlist changes. Playlist sync can run independently of download sign-in.
2. From the original project folder, record the current Git revision with
   `git rev-parse HEAD`. If the old Watchtower profile is running, remove
   only that service **before** pulling the update.

   ```sh
   docker compose --profile updates rm -sf auto-updater
   ```

3. Run `docker compose stop`. Back up `.env`, the whole `config/` directory
   (including hidden files), private overrides and the music library,
   including its playlists. Keep the backup private outside the checkout.
   Verify that you can restore it.
4. Keep `MUSIC_HOST_PATH`, the folder templates and the existing `PUID` and
   `PGID`. Check that the library is mounted. Do not point the installation
   at an empty directory by mistake.

## Upgrade

Run these commands from your original checkout on `main`. For SSH, replace
the HTTPS URL in the first command with `git@github.com:thekozugroup/Doppler.git`.

```sh
git remote set-url origin https://github.com/thekozugroup/Doppler.git
git pull --ff-only
```

Review your existing `.env` and private overrides. Do not replace them with
the examples.

| Setting | What to do |
| --- | --- |
| `GAMDL_VERSION` | Clear an old 3.x pin. Leave it empty for the latest 5.x or pin a tested 5.x version and disable automatic updates |
| `DOWNLOAD_MODE`, `NM3U8DLRE_VERSION`, `NM3U8DLRE_URL`, `NM3U8DLRE_PATH`, `FFMPEG_PATH` | Remove obsolete overrides. gamdl handles downloads and muxing |
| `downloadMode` in `settings.json` | Leave it alone. Doppler ignores it |
| `BIND_HOST` | Unset now means `127.0.0.1`. An explicit `0.0.0.0` still exposes all IPv4 interfaces. Use [a login and HTTPS](CONFIGURATION.md#web-access) before allowing remote access |
| `concurrency` | Now controls tracks within a single playlist. One playlist at a time uses the session |
| Custom environment variables | Pass them only to the service that needs them in a private `compose.override.yaml` |
| Agent access | Existing web login still works unless you set a separate [MCP token](MCP.md). Remove tokens from any log stream URLs |

```sh
docker compose config --quiet
docker compose build --pull
docker compose up -d --wait
docker compose ps
docker compose exec gamdl-downloader doppler check-gamdl
```

Keep the existing service names, including `gamdl-downloader`. The default
project name is still `gamdl`. Existing scripts can use `gamdl-sync` as an
alias for `doppler`. Use the same pull, build and start commands for future
app updates. The archived Watchtower profile could not update local builds.

## Sign in again for downloads

Until you sign in, scheduled downloads pause. The app, downloader log and
MCP report that a new sign-in is needed. The old `cookies.txt` stays in
place and is no longer read. Protect it like a password. The MusicKit and
Google connections for playlist sync are separate.

Open **Settings → Apple Music sign-in for downloads**. Choose one method.

- **In the browser**, with a Doppler login on localhost or [configured HTTPS](CONFIGURATION.md#apple-music-sign-in-window),
  enter your Apple Account email and password in the separate window. If
  prompted, enter the six-digit code within two minutes.
- **In a terminal** on the Docker host, run the following command. It starts
  `gamdl auth` as the downloader user. Enter your email, password and any
  verification code at the prompts. Omit `-T` so the terminal stays interactive.

```sh
docker compose exec gamdl-downloader doppler auth
```

Keep credentials out of arguments and environment variables. Both methods
save the session at
`/config/.gamdl/apple-auth.json`, with mode `0600` in a `0700` directory.
Run `docker compose exec gamdl-downloader doppler doctor` to check local
access. Apple verifies the session on the next download. To sign out
locally, use the same window or run `docker compose exec gamdl-downloader doppler logout`.

## Verify the library

- The next scheduled cycle can check **all** configured playlists. Keep
  **Re-download existing files** off. A first scan reads existing Apple
  track IDs into `config/.gamdl/media-v5.sqlite3`. Older indexes stay
  untouched. A failed scan pauses downloads. Allow time for large libraries.
- Keep old filenames and templates. Catalog songs with Apple track IDs can
  be recognized at changed paths. A private library playlist can use
  different IDs from the catalog tags. Its existing tracks can be reused
  at their original paths. A renamed private or untagged file may download
  again. Check your backup before changing folders or filenames.
- Compare the playlist entries and audio modification times with your backup.
  An incomplete download keeps the previous playlist. A complete one can
  remove entries that were removed upstream. Unclaimed playlist files can
  move into the playlist folder's `.trash/`. Audio stays in the library.
- Check [Activity and troubleshooting](TROUBLESHOOTING.md) before retrying
  problems. Rescan Navidrome if it still lists old paths.

## Older v1 installations

On first start, the existing v1 migrations move legacy playlist files from
`Playlists/`, update the name cache, remove the unused `config/webui.env`
and tighten permissions on legacy files. `config/.migrations.json` records
completed steps. Check your saved settings before signing in.

| Old setting | New behavior |
| --- | --- |
| `quality` and `fileFormat` | High maps to AAC. Lossless and FLAC preferences map to ALAC. The old MP3 and M4A selectors are removed |
| `outputStructure` | Separate album, single-disc and multi-disc templates |
| `savePlaylist` | A complete download always writes a UTF-8 `.m3u8`. The previous `.m3u` is retired after successful publication |
| `lyricsFormat` of `txt` | LRC |
| `SAFE_FILENAMES=true` | Accented characters are folded where possible. Some playlist filenames can change |

## Roll back

Stop Doppler and preserve a separate copy of any new work. Use the recorded
revision and the matching pre-upgrade backup in a separate checkout. Restore
the original paths, settings, session files and playlists together. Never
run two downloaders against the same library. A local rollback cannot undo
changes already applied to a remote playlist. The old version's Apple
sign-in may no longer work.
