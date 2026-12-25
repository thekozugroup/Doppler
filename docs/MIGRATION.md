# Upgrading

Back up `.env`, `config/` and the library privately. Keep the same volume
paths. If you started Watchtower with the old `updates` profile, run
`docker compose --profile updates rm -sf auto-updater` before updating.
Watchtower is archived and cannot update locally built images.

```bash
git pull --ff-only
docker compose build --pull
docker compose up -d
```

The UI and MCP now bind to `127.0.0.1` when `BIND_HOST` is unset. Existing
explicit values still apply. For access from another machine, set up HTTPS
and authentication, then set `BIND_HOST` to the interface you need.

Compose passes only the variables each service uses. If you added custom
variables, pass them to the relevant service in a private `compose.override.yaml`.
Keep credentials out of commits, issues, screenshots and logs. The output
of `docker compose config` can include credentials. Use `docker compose config
--quiet` to check the file.

## Sign in again after upgrading to gamdl 5

Downloads need a new Apple Account sign-in. Until you sign in, Doppler
leaves your music and playlist files in place. The separate Apple Music
and YouTube Music playlist sync uses its own connections. Keep your old
`cookies.txt` private. Doppler leaves it in place and no longer reads it.

After rebuilding, run this in an interactive terminal on the Docker host.

```bash
docker compose exec gamdl-downloader doppler auth
```

The command runs `gamdl auth` as the downloader user (`PUID` and `PGID`).
Enter your Apple Account email, password and verification code if prompted.
Do not use `-T`, pass credentials on the command line or put them in
`.env`. The session stays in `/config/.gamdl/apple-auth.json` with owner-only
permissions. Protect backups of this directory like a password.

Check the download account in **Settings**. Start with one small playlist
and leave **Overwrite** off. Check the order and confirm existing files
kept their modification times before resuming the full schedule.

## Upgrading from v1

### What carries over untouched

Your music library, your playlist list, your settings, your cookies, and the
container and volume names. `config/` keeps the same filenames it always had.

### What the first start does for you

Four migrations run once, each recorded in `config/.migrations.json` so they
never run twice:

| Migration | What it does |
| --- | --- |
| `legacy-playlists-folder` | Moves any `.m3u`/`.m3u8` left in `<library>/Playlists/` into your configured playlist folder. gamdl is now pointed straight at the right folder, so nothing new lands there. |
| `name-cache-dict-shape` | Rewrites `{"<url>": "Name"}` entries as `{"<url>": {"name": "Name"}}`. Both shapes are still read. |
| `remove-webui-env` | Deletes `config/webui.env`. The settings page wrote it on every save and nothing ever read it. |
| `secure-config-permissions` | Sets `cookies.txt`, `music.apple.com_cookies.txt` and the name cache to owner-only. |

`config/settings.json` is separately migrated to schema v2 on first start. The
old keys are translated, not discarded:

| v1 key | Becomes | Why |
| --- | --- | --- |
| `quality: "high"` | `songCodec: "aac-legacy"` | The value was never passed to gamdl. It is now. |
| `quality: "lossless"` | `songCodec: "alac"` | |
| `fileFormat: "flac"` | `songCodec: "alac"` | Apple Music never returns FLAC; ALAC is the lossless intent. |
| `fileFormat: "mp3"` / `"m4a"` | *(dropped)* | Apple Music only ever yields m4a, so the option was decorative. |
| `outputStructure` | `albumFolderTemplate` + `singleDiscFileTemplate` + `multiDiscFileTemplate` | gamdl takes separate folder and file templates. |
| `savePlaylist` | *(dropped)* | Always on — it is the point of the project. |
| `lyricsFormat: "txt"` | `lyricsFormat: "lrc"` | gamdl has no plain-text synced-lyrics format. |

Unrecognised keys are preserved.

## What changes on disk

**Playlist files are now `.m3u8` with a header.** v1 wrote `.m3u` files
containing bare relative paths. v2 writes UTF-8 `.m3u8` with `#EXTM3U`,
`#PLAYLIST:<title>` and per-track `#EXTINF` lines, which is what music servers
expect. The old `.m3u` for a playlist is removed once its `.m3u8` exists.

If your music server indexed the old paths, rescan it once after upgrading.

**Playlist files are rebuilt each cycle instead of patched.** v1 asked gamdl to
update the file in place, and gamdl only ever overwrites the lines it touches —
so a playlist that shrank upstream kept its removed tracks forever. The file is
now regenerated from scratch every cycle. If a playlist looks shorter after
upgrading, that is the stale entries going away.

**Unclaimed playlist files are quarantined.** A `.m3u8` in the playlist folder
that no configured URL claims is moved to a `.trash` subfolder, not deleted.
Check there if a file you expected disappears.

**Temp files moved off the container filesystem** into a named `gamdl-temp`
volume. Nothing to do; downloads just stop competing with the container's own
storage.

## Behaviour changes worth knowing

- **`;` in a playlist name** now becomes `；` (fullwidth) instead of `_`. gamdl
  replaces `;` with an underscore, so the character is mapped before gamdl sees
  it. A playlist whose name contains a semicolon will be renamed once.
- **`SAFE_FILENAMES=true` folds accents instead of deleting them.** `café` now
  becomes `cafe`, where v1 produced `caf`. Affected files are renamed once.
- **Settings the UI showed but never applied now actually apply.** Quality,
  lyrics format, cover art, overwrite and the folder templates were all
  cosmetic in v1. If you changed one of them expecting an effect, you will get
  that effect on the next sync — check the Settings page before the first run
  if that matters to you.
- **`AUTO_UPDATE_GAMDL` now defaults to `true`.** Apple changes its web player
  often enough that a pinned gamdl stops working within weeks. A failed upgrade
  verifies itself and rolls back automatically. Turn off
  **Settings → Updates → Update gamdl automatically** to keep v1's behaviour, or
  set it to `false` in `.env` if nothing has been saved under Settings yet.
- **The web container no longer mounts the Docker socket.** "Sync now" writes a
  file the downloader watches, and the log view reads
  `config/logs/downloader.log`. If you had a firewall rule or an audit policy
  around that mount, it is no longer needed.
- **`docker stop` is now fast and clean.** The daemon handles SIGTERM, finishes
  its current step, writes its state and exits. v1 ignored the signal and was
  killed after the 10-second timeout.

- **Without a sign-in, the UI answers only under local addresses.** If you
  open the UI under a public host name and have no sign-in set, add that name
  to `WEBUI_ALLOWED_HOSTS` (or set `WEBUI_BASE_URL`) before upgrading;
  otherwise the UI answers HTTP 421. With a sign-in set, the host check is not
  made.
- **Everyone signs in once more.** The session cookie is now a signature made
  with a key in `config/.session-key`, not the token itself. A cookie from an
  earlier build is not accepted.
- **Wrong sign-ins are held.** After 10 wrong tokens or passwords, none is
  checked for 60 seconds, a correct one included (HTTP 429 with
  `Retry-After`). The count is cleared only after 10 minutes without a wrong one; until then each further wrong one starts another 60-second wait. A wrong one sent during a wait is not checked and does not restart the 10 minutes. A correct sign-in does not clear it. A
  browser that is already signed in is not affected.

## Rolling back

Checking out a v1 tag and rebuilding works, with two things to put back by hand.

**`settings.json` loses four keys.** The migration translates `quality`,
`fileFormat`, `savePlaylist` and `outputStructure` into their v2 equivalents and
then removes them, because v2's loader does not read them. v1 does, so after
rolling back you need to re-add whichever of them you had set. Keep a copy
before upgrading if that matters to you:

```bash
cp config/settings.json config/settings.json.v1-backup
```

Everything else in the file is preserved, including keys neither version
recognises.

**`.m3u8` playlist files mean nothing to v1.** It will write fresh bare-path
`.m3u` files alongside them on its next cycle. Delete the `.m3u8` files if you
go back, or your music server will show every playlist twice.

Nothing else is destructive: v2 only adds files to `config/` (`logs/`,
`control/`, `bridge/`, `mcp.json`, `.session-key`, `.tag-cache.json`,
`.update-state.json`, and the
dotfiles that track migrations and heartbeats), and v1 ignores all of them.
