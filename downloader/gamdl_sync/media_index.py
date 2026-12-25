"""Register tagged files from an older installation before the first rip."""

from __future__ import annotations

import logging
import os
import re
import stat
import threading
from pathlib import Path

from .gamdl_runner import run_gamdl
from .state import PRIVATE_FILE_MODE, atomic_write_json, is_regular_file, read_json

log = logging.getLogger(__name__)

# Match the extensions inspected by gamdl 5's database scan. A change in
# upstream behavior must not let an incomplete scan enable downloads.
_MEDIA = {".mp3", ".m4a", ".m4v", ".mp4"}


def _verify_scan(library: Path, lines: list[str], stop: threading.Event) -> bool:
    """Check gamdl's count without rglob, which hides unreadable folders.

    Run this once after a scan. Don't log paths, tags or scanner output.
    Scandir and stat must raise on I/O errors, including failed share mounts.
    """
    reported = [m[1] for text in lines if (m := re.match(r"^Scanned (\d+); .*errors 0\.$", text))]
    if len(reported) != 1:
        return False
    folders = [os.fspath(library)]
    count = 0
    try:
        while folders:
            with os.scandir(folders.pop()) as entries:
                for entry in entries:
                    if stop.is_set():
                        return False
                    mode = entry.stat(follow_symlinks=False).st_mode
                    if stat.S_ISDIR(mode):
                        folders.append(entry.path)
                    elif stat.S_ISREG(mode) and Path(entry.name).suffix.lower() in _MEDIA:
                        # The tag reader can classify an unreadable file as untagged.
                        with Path(entry.path).open("rb"):
                            count += 1
    except OSError:
        return False
    return not stop.is_set() and str(count) == reported[0]


def index_library(config_dir: Path, library: Path, stop: threading.Event) -> bool:
    """Once per library, recover existing paths by Apple media ID.

    gamdl 5 uses a different SQLite schema and UTF-8 filename limits. Its local
    scan only reads tags and playlists. Never migrate or delete a 3.x index.
    The zero-track case may create no database until the first successful rip.
    """
    private = config_dir / ".gamdl"
    private.mkdir(parents=True, mode=0o700, exist_ok=True)
    index = private / "media-v5.sqlite3"
    marker = private / "indexed.json"
    root = str(library.resolve())
    info = library.stat()
    stamp = {"root": root, "device": info.st_dev, "inode": info.st_ino}
    if private.is_symlink() or index.is_symlink() or marker.is_symlink():
        return False
    if is_regular_file(index) and index.stat().st_size and read_json(marker) == stamp:
        return True

    marker.unlink(missing_ok=True)
    # 'database scan' accepts its database path only via YAML. JSON is a safe
    # subset, including when a path contains quotes. Keep login settings apart.
    config = private / "scan.yml"
    atomic_write_json(config, {"database": {"path": str(index.resolve())}}, mode=PRIVATE_FILE_MODE)
    log.info("Indexing existing music before the first download. This can take several minutes.")
    result = run_gamdl(
        ["--config", str(config), "database", "scan", "--directory", root],
        stop_event=stop,
        max_retained_lines=8,
        idle_timeout=3600,
    )
    if not result.ok or result.ended_for or stop.is_set():
        return False
    if not _verify_scan(library, result.lines, stop):
        return False
    atomic_write_json(marker, stamp, mode=PRIVATE_FILE_MODE)
    return True
