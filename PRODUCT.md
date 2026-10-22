# Gamdl

Gamdl is a self-hosted music tool for people who keep Apple Music playlists in
a local library and want selected playlists available on both Apple Music and
YouTube Music. The downloader, web UI and playlist watcher share configuration
files; they do not need direct service-to-service communication or Docker-socket
access.

## Playlist sync

- A pair links two existing playlists. The user chooses a source per pair.
- Changes flow to the destination only; the source stays untouched.
- Checks run hourly when the watcher is running and can be requested manually.
- Every addition and removal is previewed before applying. Remote writes are
  never automatic. Uncertain recordings require a manual selection.
- Stale previews are rejected. Failures report partial progress and require a
  fresh check rather than silently repeating writes.
- Apple Music supports additions through its public API. Removals from an
  Apple destination are listed but require manual action in Apple Music.
- Connections use MusicKit authorization and Google OAuth. Downloader cookies
  are separate; live integrations require the user's own configured accounts.

See [Cross-platform sync](docs/CROSS_PLATFORM_SYNC.md) for setup, supported
changes, storage, matching rules and API limitations.

## Interface scope

This feature extends the existing application. Preserve its sidebar, local
library, settings, account and activity workflows. Existing components and
`webui/app/globals.css` remain the visual authority: neutral light/dark surfaces,
teal emphasis, system typography, Radix controls and Lucide icons. Favor clear
source/destination labels, readable change groups, visible failures, keyboard
access and reachable actions on small screens. Sample music in visual tests
must be labelled and must never be represented as a connected live account.
