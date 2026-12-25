"""Compare two completed trial runs without opening media or printing private data."""

from __future__ import annotations

import hashlib
import json
import os
import sys
from pathlib import Path

from .state import ConfigReadError, atomic_write_json, read_config_text


class TrialError(Exception):
    """A short message that can safely appear in a terminal."""


def _digest(value: object) -> str:
    return hashlib.sha256(json.dumps(value, sort_keys=True).encode()).hexdigest()


def _inventory(root: Path) -> dict[str, tuple[int, int]]:
    files = {}
    remaining = [root]
    while remaining:
        with os.scandir(remaining.pop()) as folder:
            for item in folder:
                if item.is_symlink():
                    raise TrialError("Use a fresh trial folder without symbolic links.")
                if item.is_dir():
                    remaining.append(Path(item.path))
                elif Path(item.name).suffix.lower() in {".m4a", ".m4v", ".mp4", ".mp3"}:
                    info = item.stat()
                    if not item.is_file() or info.st_size == 0:
                        raise TrialError("A media file is empty or unavailable. Check Activity.")
                    files[item.path] = (info.st_size, info.st_mtime_ns)
    return files


def check(config: Path, root: Path, *, snapshot: bool) -> str:
    report = config / "playlist-status.json"
    saved = config / ".trial-check.json"
    raw = read_config_text(report)
    state = json.loads(raw or "{}")
    if not isinstance(state, dict) or len(state) != 1:
        raise TrialError("Complete one playlist in a fresh trial before checking.")
    url, entry = next(iter(state.items()))
    if (
        not isinstance(entry, dict)
        or entry.get("status") != "complete"
        or not entry.get("lastDownloaded")
    ):
        raise TrialError("Wait for a complete download. Check Activity if it fails.")
    playlist = Path(entry["playlistFile"])
    if playlist.parent != root / "playlists" or playlist.suffix.lower() != ".m3u8":
        raise TrialError("Keep the trial's default playlist folder.")
    files = _inventory(root)
    order = [
        os.path.normpath(playlist.parent / line.strip())
        for line in (read_config_text(playlist) or "").splitlines()
        if line.strip() and not line.strip().startswith("#")
    ]
    if not order or len(order) != entry.get("songCount") or set(order) != files.keys():
        raise TrialError("The playlist count, paths or files do not match. Check the trial folder.")
    if read_config_text(report) != raw:
        raise TrialError("A check started during the comparison. Try again after it finishes.")
    run = _digest([url, entry["lastDownloaded"]])
    digest = _digest([url, str(playlist), order, files])
    entries = "1 playlist entry" if len(order) == 1 else f"{len(order)} playlist entries"
    media = "1 media file" if len(files) == 1 else f"{len(files)} media files"
    counts = f"{entries}, {media}."
    if snapshot:
        atomic_write_json(saved, {"run": run, "digest": digest})
        return f"Saved a private comparison. {counts} Select Check downloads now."
    previous = json.loads(read_config_text(saved) or "{}")
    if not isinstance(previous, dict) or not previous.get("run"):
        raise TrialError("Run ./scripts/trial.sh snapshot before the second download check.")
    if run == previous["run"]:
        raise TrialError("Wait for a new download check to finish, then run verify again.")
    if digest != previous.get("digest"):
        raise TrialError("The playlist order, paths, file sizes or modification times changed.")
    return f"Verified. {counts} Same order, paths, sizes and modification times."


def main() -> int:
    if os.environ.get("DOPPLER_TRIAL") != "1" or sys.argv[1:] not in (["snapshot"], ["verify"]):
        print("Use ./scripts/trial.sh snapshot or ./scripts/trial.sh verify.", file=sys.stderr)
        return 1
    try:
        print(check(Path("/config"), Path("/data/music"), snapshot=sys.argv[1] == "snapshot"))
    except TrialError as exc:
        print(exc, file=sys.stderr)
        return 1
    except (ConfigReadError, OSError, KeyError, TypeError, ValueError, RecursionError):
        print("Cannot read the trial files. Check the folders and permissions.", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
