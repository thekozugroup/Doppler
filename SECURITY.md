# Security and private data

Doppler is a single-owner application. Treat access to the Docker host, Docker
daemon, configuration folder and backups as access to your accounts.

## Before you start

- Leave `BIND_HOST=127.0.0.1` unless you need another interface. Use HTTPS
  and a web login for remote access. See [Web access](docs/CONFIGURATION.md#web-access).
- Store private values in the local `.env` file or provide them at runtime.
  Keep `.env` readable only by its owner. Use separate random values for
  `WEBUI_AUTH_TOKEN` and [`MCP_AUTH_TOKEN`](docs/MCP.md). Anyone with a shared
  web UI token can change owner settings.
- Keep `config/` and the library out of web roots, public shares and commits.
  Use the same `PUID` and `PGID` on all services. Keep private keys outside
  this checkout and protect backups.
- Enter an Apple Account password or verification code only in the interactive
  downloader terminal or your own [Settings window](docs/CONFIGURATION.md#apple-music-sign-in-window).
  Never put it in a file, environment variable, URL, issue, chat or agent input.

## Download sign-in

The terminal keeps Apple credentials off the web server. Browser sign-in
requires a Doppler session on localhost or the configured HTTPS address.
The web server passes the email, password and code in memory to a
short-lived process in the downloader. Doppler does not save or log
the password or code. Only the downloader can read the saved Apple session.
The session may contain account identifiers. Local sign-out removes
account access and can leave device information in the private file.

Protect the entire connection. Use a browser and reverse proxy you trust.
Disable request recording, body logging and disk buffering on `/api/account`.
Never share network traces or allow an agent to handle the sign-in.
Use a separate MCP token. A shared web token grants owner access.

## What is stored

| Location on the host | Contents |
| --- | --- |
| `.env` and private Compose overrides | Deployment settings and any configured service secrets |
| `config/.gamdl/` | Apple download session, file locks, private CLI settings and local media index |
| `config/bridge/` | MusicKit and Google tokens, optional model settings, library rules, match history and sync plans |
| `config/.session-key` and `config/mcp.json` | Browser session signing key and agent write permission |
| Other files in `config/` | Private playlist links, settings, cache, status, logs and any legacy cookies |
| `MUSIC_HOST_PATH` | Music, artwork, lyrics and playlist files |

The three services use the same user for settings, playlist links and
status files with mode `0600`. Published `.m3u8` files use `0644` so a
separate music server can read them. Keep the music folder private.

The downloader keeps its Apple session in a directory with mode `0700`
and a file with mode `0600`. Compose masks this directory in the web UI
and sync worker. They see a separate status value. The web UI has read-only
access to the volume containing the private login socket. No session files
are stored there. All three services share other parts
of `config/`, including the sync credentials. The music mount is read-only
in the UI. No service needs the Docker socket.

The containers store secrets on the host. File permissions and mount
restrictions do not encrypt the files. Use encrypted storage if necessary.
The optional [decision model](docs/CROSS_PLATFORM_SYNC.md#decision-model)
receives track information. Choose an endpoint you trust.

## Before pushing code

Review `git status --short` and the staged changes privately. With
[Gitleaks](https://github.com/gitleaks/gitleaks) installed, run

```sh
gitleaks git --staged --redact=100 --no-banner .
gitleaks git --log-opts="--full-history -m HEAD" --redact=100 --no-banner .
python3 scripts/check-privacy.py
```

The last command uses Docker and synthetic settings. CI repeats the
history and privacy checks after a push to `main` or a pull request.
Check before pushing because a public commit may already have been copied
by the time CI runs. A clean scan can still miss private data.

## Before sharing a report

Review excerpts by hand. Remove account details, local paths, host names,
playlist links, tokens, codes and signed URLs. Log redaction cannot identify
every private value. Use `docker compose config --quiet` for validation.
Full Compose output, container inspection output, browser network traces
and screenshots may disclose secrets.

If a secret was shared, revoke it at its provider and replace it. Sign out
of affected sessions, update local settings and recreate the affected
containers. Removing a file from the latest commit does not remove earlier
copies from Git history, forks or clones.

## Reporting a vulnerability

Use GitHub's private **Report a vulnerability** option when available.
Otherwise ask the maintainer for a private contact channel without posting
the details. Include the affected Doppler version and a minimal example
using fictional accounts. Do not attach account files, credentials or music.
