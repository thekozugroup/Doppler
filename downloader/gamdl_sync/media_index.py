"""Register tagged files from an older installation before the first rip."""

from __future__ import annotations

import logging
import threading
from pathlib import Path

from .gamdl_runner import run_gamdl
from .state import PRIVATE_FILE_MODE, atomic_write_json, is_regular_file, read_json

log = logging.getLogger(__name__)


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
    if private.is_symlink() or index.is_symlink() or marker.is_symlink():
        return False
    if is_regular_file(index) and read_json(marker) == {"root": root}:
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
        max_retained_lines=0,
        idle_timeout=3600,
    )
    if not result.ok or result.ended_for or stop.is_set():
        return False
    atomic_write_json(marker, {"root": root}, mode=PRIVATE_FILE_MODE)
    return True
