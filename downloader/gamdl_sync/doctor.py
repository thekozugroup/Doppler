"""Report local configuration and account status without contacting Apple."""

from __future__ import annotations

import os
import shutil
import time
from dataclasses import dataclass
from pathlib import Path
from typing import TYPE_CHECKING

from . import account
from .config import load_settings
from .gamdl_runner import GAMDL_REQUIREMENT, probe_capabilities
from .playlists import load_playlist_urls
from .state import read_heartbeat

if TYPE_CHECKING:  # pragma: no cover
    from .daemon import Paths

__all__ = ["run_doctor"]

OK, WARN, FAIL = "ok", "warn", "fail"


@dataclass
class Check:
    name: str
    status: str
    detail: str


def run_doctor(paths: Paths) -> int:
    settings = load_settings(paths.settings)
    checks: list[Check] = []

    caps = probe_capabilities()
    checks.append(
        Check(
            "gamdl",
            OK if caps.usable else FAIL,
            f"version {caps.version or 'unknown'}, {len(caps.flags)} options detected"
            if caps.usable
            else f"{caps.problem} — rebuild the image; it needs {GAMDL_REQUIREMENT}",
        )
    )

    nm3u8dlre = Path(settings.nm3u8dlre_path)
    if settings.download_mode == "nm3u8dlre":
        present = nm3u8dlre.is_file() and os.access(nm3u8dlre, os.X_OK)
        checks.append(
            Check(
                "N_m3u8DL-RE",
                OK if present else FAIL,
                str(nm3u8dlre)
                if present
                else f"not executable at {nm3u8dlre} — in Settings, set Download engine to yt-dlp, or rebuild",
            )
        )
    checks.append(
        Check(
            "ffmpeg",
            OK if shutil.which(settings.ffmpeg_path) else FAIL,
            shutil.which(settings.ffmpeg_path) or "not found in PATH",
        )
    )

    checks.append(_check_account(paths.config_dir))

    urls = load_playlist_urls(paths.playlists)
    checks.append(
        Check(
            "playlists",
            OK if urls else WARN,
            f"{len(urls)} configured" if urls else "none configured — add one in the web UI",
        )
    )

    for label, directory in (
        ("library", Path(settings.output_location)),
        ("playlist folder", Path(settings.playlist_m3u_dir)),
        ("temp folder", Path(settings.temp_path)),
        ("config", paths.config_dir),
    ):
        checks.append(_check_writable(label, directory))

    beat = read_heartbeat(paths.heartbeat)
    if beat:
        age = time.time() - float(beat.get("ts", 0))
        checks.append(
            Check(
                "daemon",
                OK if age < 120 else WARN,
                f"last heartbeat {int(age)}s ago (state: {beat.get('state', '?')})",
            )
        )

    width = max(len(c.name) for c in checks)
    symbols = {OK: "✓", WARN: "!", FAIL: "✗"}
    print()
    for check in checks:
        print(f" {symbols[check.status]}  {check.name.ljust(width)}   {check.detail}")
    print()

    failures = sum(1 for c in checks if c.status == FAIL)
    warnings = sum(1 for c in checks if c.status == WARN)
    if failures:
        print(f"{failures} problem(s) will stop downloads from working.")
        return 1
    if warnings:
        print(f"{warnings} thing(s) worth a look, but syncing should work.")
    else:
        print("Everything checks out.")
    return 0


def _check_account(config: Path) -> Check:
    state = account.status(config)
    if state == "signed-in":
        return Check("Apple Music", OK, "A session is saved. The next download will check it.")
    if state == "unavailable":
        return Check("Apple Music", FAIL, account.UNAVAILABLE)
    return Check(
        "Apple Music",
        FAIL,
        ("Sign-in expired. " if state == "expired" else "")
        + "Sign in again with docker compose exec gamdl-downloader doppler auth",
    )


def _check_writable(label: str, directory: Path) -> Check:
    try:
        directory.mkdir(parents=True, exist_ok=True)
    except OSError as exc:
        return Check(label, FAIL, f"cannot create {directory}: {exc}")
    probe = directory / f".write-test-{os.getpid()}"
    try:
        probe.write_text("", encoding="utf-8")
        probe.unlink()
    except OSError as exc:
        return Check(
            label,
            FAIL,
            f"{directory} is not writable ({exc}) — check volume permissions or set PUID/PGID",
        )
    return Check(label, OK, str(directory))
