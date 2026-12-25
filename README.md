<div align="center">
  <img src="./webui/app/icon.svg" width="112" height="112" alt="Doppler wave logo" />
  <h1>Doppler</h1>
  <p>Sync Apple Music and YouTube Music playlists. Keep a local library for Navidrome.</p>
  <p>
    <a href="https://github.com/thekozugroup/Doppler/actions/workflows/ci.yml"><img src="https://github.com/thekozugroup/Doppler/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI on main" /></a>
    <img src="https://img.shields.io/badge/Docker-Compose-1d4ed8?style=flat-square" alt="Docker Compose" />
    <img src="https://img.shields.io/badge/gamdl-5.x-262626?style=flat-square" alt="gamdl 5.x" />
    <a href="./LICENSE"><img src="https://img.shields.io/badge/license-MIT-157349?style=flat-square" alt="MIT license" /></a>
  </p>
  <p>
    <a href="#quick-start">Quick start</a> ·
    <a href="./docs/MIGRATION.md">Upgrade</a> ·
    <a href="./docs/CONFIGURATION.md">Settings</a> ·
    <a href="./docs/CROSS_PLATFORM_SYNC.md">Playlist sync</a> ·
    <a href="./docs/MCP.md">MCP</a> ·
    <a href="./docs/TROUBLESHOOTING.md">Troubleshooting</a>
  </p>
</div>

**Doppler** is a self-hosted web app. Download playlists to your own disk,
sync two existing playlists in either direction, or do both. Choose which
playlist to copy from and review the proposed changes before applying them.

<div align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/playlists-dark.png" />
    <img src="./docs/assets/playlists-light.png" width="960" alt="Doppler Playlists showing a sync awaiting two decisions, a download in progress and three up-to-date playlists" />
  </picture>
  <br />
  <sub>Sample playlists and artwork. No live accounts are shown.</sub>
</div>

> [!IMPORTANT]
> **Upgrading from Gamdldocker?** [Read the migration guide first](./docs/MIGRATION.md).
> The existing folders and Compose names still work. Downloads pause until you
> sign in again for gamdl 5. You can [try one playlist in isolation](./docs/MIGRATION.md#try-one-playlist).

## What you can do

- **Playlists** shows downloads, syncs and tracks that need a decision.
  Sync checks for original album recordings. Compilations, remixes and
  covers need review unless your rules allow them. Downloads follow the
  recordings on the Apple Music playlist.
- **Activity** shows progress and errors. Search the log or download a copy.
- **Settings** manages sign-ins, audio quality, schedules and library rules.
  An optional OpenAI-compatible model can suggest matches. You decide.
- **Local playback** uses ordered UTF-8 `.m3u8` files with relative paths.
  Doppler can ask Navidrome to rescan after a change.

## Quick start

Install [Docker with Compose](https://docs.docker.com/compose/install/) and Git.
Run these commands in a terminal on the Docker host for a **new installation**.

```sh
git clone https://github.com/thekozugroup/Doppler.git
cd Doppler
cp .env.example .env
chmod 600 .env
```

Set `MUSIC_HOST_PATH` in `.env` if your music belongs outside `./downloads`.
The UI and MCP listen on localhost by default. For remote access, configure
[authentication and HTTPS](./docs/CONFIGURATION.md#web-access) first.

```sh
docker compose up -d --build --wait
docker compose ps
```

Open [localhost:3000](http://localhost:3000). Choose the feature you want to set up.

### Download an Apple Music playlist

1. With an active Apple Music subscription, open **Settings → Apple Music
   sign-in for downloads**. Use the [sign-in window](./docs/CONFIGURATION.md#apple-music-sign-in-window)
   if you have a Doppler login on localhost or HTTPS. You can always sign in
   from a terminal on the Docker host.

   ```sh
   docker compose exec gamdl-downloader doppler auth
   ```

2. Enter your Apple Account email and password, then a verification code
   if Apple requests one. Keep credentials out of `.env`, issues and chats.
3. In **Playlists → Add playlist**, paste a small Apple Music playlist link
   and select **Download**. Watch **Activity**. Check the tracks and their order in `./downloads/playlists`
   or in the music folder you selected.

Only download content you are entitled to use. To set up a music server, see
[Downloads and Navidrome](./docs/CROSS_PLATFORM_SYNC.md#downloads-and-navidrome).

### Sync Apple Music and YouTube Music

Sync uses separate connections. You can skip download sign-in for sync alone.

1. [Set up MusicKit and Google OAuth](./docs/CROSS_PLATFORM_SYNC.md#account-setup).
   Apple requires a paid developer membership for the MusicKit key. Google
   requires a YouTube Data API client.
2. Connect both services under **Settings → Sync services**.
3. Select **Playlists → Add playlist → Choose playlists**. Choose the source
   and destination, review the matches, then select **Apply**. Apple Music
   removals require a manual step in Apple Music.

## Update

Back up `.env`, `config/` and your music privately. In the project folder, run

```sh
git pull --ff-only
docker compose build --pull
docker compose up -d --wait
```

The optional gamdl updater only handles 5.x releases inside the downloader.
Use the commands above to update Doppler. See the [changelog](./CHANGELOG.md).

## Repository layout

| Path | Contents |
| --- | --- |
| [`compose.yaml`](./compose.yaml) | Three services built from two images |
| [`downloader/`](./downloader/) | Python 3.14 scheduler, gamdl 5, playlist files and Navidrome |
| [`webui/`](./webui/) | Next.js 16, React 19, Tailwind 4, Node 26 sync worker and MCP |
| [`config/`](./config/) | Tracked examples and private, ignored runtime files |
| [`docs/`](./docs/) | [Configuration](./docs/CONFIGURATION.md), [architecture](./docs/ARCHITECTURE.md) and [troubleshooting](./docs/TROUBLESHOOTING.md) |
| [`scripts/`](./scripts/) | Downloader startup, isolated trial and privacy checks |
| [`.github/`](./.github/workflows/README.md) | CI, release builds and gamdl release checks |

## Development

Use Python 3.14 and Node.js 26 LTS. Run the checks from the repository root.

```sh
python3.14 -m venv .venv
. .venv/bin/activate
python -m pip install -e './downloader[dev]'
(cd downloader && python -m pytest -q && ruff check . && ruff format --check .)
(cd webui && npm ci && npm run typecheck && npm test && npm run build && npm run format:check)
python scripts/check-privacy.py
```

[Testing](./docs/ARCHITECTURE.md#testing) covers the offline CLI checks.
Use sample data and keep local files private. See [Security](./SECURITY.md)
and the [product guidelines](./PRODUCT.md).

## Credits and license

Doppler uses [gamdl](https://github.com/glomatico/gamdl) for downloads.
The interface uses Open Runde, Lexend Exa and Iconoir.
Doppler is released under the [MIT license](./LICENSE).
