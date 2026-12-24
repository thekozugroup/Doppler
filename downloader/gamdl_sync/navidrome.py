"""Ask Navidrome to rescan once a cycle has changed the library.

Navidrome imports ``.m3u`` files it finds in the music folder, but only when it
scans. Its own schedule can be an hour or more away, so a playlist that just
changed on Apple Music would sit stale in every Subsonic client until then.

Configured by environment only (``NAVIDROME_URL``, ``NAVIDROME_USER``,
``NAVIDROME_PASSWORD``): ``settings.json`` is world-readable so both containers
can share it, which makes it the wrong place for a password. With no URL set
this module does nothing.
"""

from __future__ import annotations

import hashlib
import http.client
import json
import logging
import os
import secrets
import urllib.parse
import urllib.request
from collections.abc import Mapping
from pathlib import Path

log = logging.getLogger(__name__)

__all__ = ["configured", "library_signature", "trigger_scan"]

_TIMEOUT = 15


def configured(env: Mapping[str, str] | None = None) -> bool:
    env = os.environ if env is None else env
    return bool(env.get("NAVIDROME_URL", "").strip())


def library_signature(m3u_dir: Path) -> tuple[tuple[str, int, int], ...]:
    """A cheap fingerprint of the published playlists: name, size, mtime."""
    entries: list[tuple[str, int, int]] = []
    try:
        for path in sorted(m3u_dir.glob("*.m3u*")):
            try:
                stat = path.stat()
            except OSError:
                continue
            entries.append((path.name, stat.st_size, stat.st_mtime_ns))
    except OSError:
        return ()
    return tuple(entries)


def trigger_scan(env: Mapping[str, str] | None = None, opener=urllib.request.urlopen) -> bool:
    """Start a Navidrome scan. Returns True if Navidrome accepted the request.

    Never raises: a media server that is down must not fail a download cycle.
    """
    env = os.environ if env is None else env
    base = env.get("NAVIDROME_URL", "").strip().rstrip("/")
    user = env.get("NAVIDROME_USER", "").strip()
    password = env.get("NAVIDROME_PASSWORD", "")
    if not base:
        return False
    if not user or not password:
        log.warning("NAVIDROME_URL is set but NAVIDROME_USER or NAVIDROME_PASSWORD is not")
        return False
    if not base.startswith(("http://", "https://")):
        log.warning("NAVIDROME_URL must start with http:// or https://")
        return False

    # Subsonic token auth: the password itself never goes over the wire.
    salt = secrets.token_hex(8)
    token = hashlib.md5((password + salt).encode("utf-8")).hexdigest()
    query = urllib.parse.urlencode(
        {"u": user, "t": token, "s": salt, "v": "1.16.1", "c": "gamdl", "f": "json"}
    )
    try:
        with opener(f"{base}/rest/startScan?{query}", timeout=_TIMEOUT) as response:
            body = json.loads(response.read().decode("utf-8", errors="replace"))
    except (http.client.HTTPException, OSError, ValueError, RecursionError) as exc:
        # Deliberately not logging the URL: it carries the user name and token.
        log.warning("Navidrome rescan failed: %s", type(exc).__name__)
        return False

    reply = body.get("subsonic-response") if isinstance(body, dict) else None
    if not isinstance(reply, dict):
        log.warning("Navidrome gave no usable answer to the rescan. Check NAVIDROME_URL.")
        return False
    if reply.get("status") != "ok":
        error = reply.get("error")
        message = str(error.get("message") or "") if isinstance(error, dict) else ""
        # The other end's words. They must not carry the sign-in into the log.
        for private in (token, salt, password):
            message = message.replace(private, "…")
        message = " ".join(message.split())[:200] or "unknown error"
        log.warning("Navidrome refused the rescan: %s", message)
        return False
    log.info("asked Navidrome to rescan the library")
    return True
