# Doppler

Doppler is a self-hosted music tool for people who keep Apple Music playlists in
a local library and want selected playlists available on both Apple Music and
YouTube Music. The downloader, web UI and playlist watcher share configuration
files; they do not need direct service-to-service communication or Docker-socket
access.

## Playlist sync

- A sync links two existing playlists. The user chooses which one to copy
  from.
- Changes go to the playlist that is copied to. The playlist that is copied
  from is written to only when the user replaces one of its tracks on the
  playlist's page.
- Checks run hourly when the watcher is running and can be requested manually.
- By default every addition and removal is previewed and applied by the user.
  A synced playlist can opt in to automatic applying: verified additions only,
  or additions and removals. Uncertain or flagged recordings always wait for a
  person, and automatic removals stop when one check would remove more than a quarter of
  the playlist (and more than five tracks).
- Tracks must follow the library rules the person sets. By default that is
  the original release: original recording, album, artist and year, with
  compilations, best-ofs, remixes, live versions, covers and re-recordings
  flagged. Built-in checks apply the rules and, when configured, so does a
  decision model on an OpenAI-compatible endpoint. The model advises and
  suggests replacements; it never writes to a playlist and cannot introduce a
  recording the service did not return. It cannot clear a blocked word, and a
  recording it cleared against the built-in checks is not added automatically.
- Tracks a service withdraws or swaps are reported, never treated as removals.
- Stale previews are rejected. Failures report partial progress and require a
  fresh check rather than silently repeating writes.
- Apple Music supports additions through its public API. Removals from an
  Apple playlist are listed but require manual action in Apple Music.
- A synced playlist can hand its Apple Music playlist to the downloader, which keeps the
  files and `.m3u8` playlist current and asks Navidrome to rescan.
- Connections use MusicKit authorization and Google OAuth. The downloader uses
  a separate Apple session. Live integrations require the owner’s accounts.

See [Cross-platform sync](docs/CROSS_PLATFORM_SYNC.md) for setup, supported
changes, storage, matching rules and API limitations.

## Interface

Three destinations: Playlists, Activity and Settings. A playlist's page belongs
to Playlists; Apple Music sign-in belongs to Settings. The three are always
visible, in the top bar on a wide screen and in a tab bar on a phone. `webui/app/globals.css` is the visual authority.

Design language: monochrome. Black on white in the light theme, white on black
in the dark one, greys for anything secondary, and one accent (orange) that
only marks something in progress or needing attention. Two bundled typefaces:
one text face and one display face for headings, both at regular weight; code
uses the system's monospace face. Size and spacing carry hierarchy. Buttons
are small rectangles with a spaced upper-case label. Surfaces are flat: no
shadows or gradients; floating panels are dark with a background blur. Icons
are the Iconoir set at one line weight.

Interface rules, applied to every screen:

- Every element earns its place. If removing it loses no information, action
  or recognition, it goes: no summary tiles repeating a list, no icon tiles, no
  subtext restating a heading, no action offered twice on one screen.
- Each screen has one heading and at most one filled button. Other actions sit
  beside the thing they change.
- Copy states what a thing is or does. No slogans, no metaphor. Sentence case
  in the source. A button names its action and object ("Remove sync", not
  "Continue"). An error says what happened and what to do next, under the
  field it is about.
- A hairline groups a list; nothing is boxed inside another box.
- Status is a dot or an icon plus words, never colour alone. Numbers use
  tabular figures. Loading, empty, error and success states all exist.
- Motion is limited to colour, opacity and transform, 150–200 ms, one easing
  curve, no bounce, and is removed under `prefers-reduced-motion`.
- Every control is keyboard-reachable with a visible focus ring; icon-only
  buttons carry a label; controls are at least 44 px tall on touch screens;
  layouts are checked at 390 px wide. Sample music in visual tests
  must be labelled and must never be represented as a connected live account.
