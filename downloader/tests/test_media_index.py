import json
import os
import threading
from pathlib import Path

from gamdl_sync import media_index
from gamdl_sync.gamdl_runner import GamdlResult


def test_scan_retries_on_failure_and_when_library_changes(tmp_path, monkeypatch, caplog):
    config = tmp_path / "config"
    music = tmp_path / "music"
    music.mkdir()
    private = config / ".gamdl"
    private.mkdir(parents=True, mode=0o700)
    legacy = private / "media.sqlite3"
    legacy.write_bytes(b"old-db")
    stop = threading.Event()
    calls = []

    def run(args, **_kw):
        calls.append(args)
        assert args[0] == "--config" and args[2:5] == ["database", "scan", "--directory"]
        path = private / "scan.yml"
        assert path.stat().st_mode & 0o777 == 0o600
        index = private / "media-v5.sqlite3"
        assert json.loads(path.read_text()) == {"database": {"path": str(index)}}
        index.write_bytes(b"new-db")
        return GamdlResult(int(len(calls) == 1), ["private-error", "Scanned 0; added 0, errors 0."])

    monkeypatch.setattr(media_index, "run_gamdl", run)
    assert not media_index.index_library(config, music, stop)
    assert media_index.index_library(config, music, stop)
    assert media_index.index_library(config, music, stop)
    assert len(calls) == 2
    (music / "other").mkdir()
    assert media_index.index_library(config, music / "other", stop)
    assert len(calls) == 3
    assert "private-error" not in caplog.text and legacy.read_bytes() == b"old-db"


def test_refuses_a_symlink_to_a_private_file(tmp_path):
    (tmp_path / ".gamdl").mkdir()
    target = tmp_path / "file"
    target.write_text("keep")
    (tmp_path / ".gamdl" / "media-v5.sqlite3").symlink_to(target)
    assert not media_index.index_library(tmp_path, tmp_path, threading.Event())
    assert target.read_text() == "keep"


def test_a_silent_scanner_omission_is_retried(tmp_path, monkeypatch):
    music = tmp_path / "music"
    album = music / "album"
    album.mkdir(parents=True)
    track = album / "track.M4A"
    track.touch()
    (album / "artwork.jpg").touch()
    (music / "link").symlink_to(album)
    (music / "another.mp4").symlink_to(track)
    marker = tmp_path / ".gamdl" / "indexed.json"
    stop = threading.Event()
    summary = ["Scanned 1; added 1, errors 0."]
    calls = []

    def run(*_args, **_kwargs):
        calls.append(True)
        (marker.parent / "media-v5.sqlite3").write_bytes(b"test-db")
        return GamdlResult(0, summary)

    monkeypatch.setattr(media_index, "run_gamdl", run)
    scan = os.scandir

    def denied(folder):
        if Path(folder) == album:
            raise PermissionError("simulated share failure")
        return scan(folder)

    with monkeypatch.context() as patch:
        patch.setattr(os, "scandir", denied)
        assert not media_index.index_library(tmp_path, music, stop)
        assert not marker.exists()

    for line in ("Scanned 0; added 0, errors 0.", "Scanned 1; added 0, errors 1.", ""):
        summary[0] = line
        assert not media_index.index_library(tmp_path, music, stop)
        assert not marker.exists()
    summary[0] = "Scanned 1; added 1, errors 0."
    assert media_index.index_library(tmp_path, music, stop)
    assert marker.exists()
    assert media_index.index_library(tmp_path, music, stop)
    assert len(calls) == 5

    # A different volume can appear at the same path inside the container.
    music.rename(tmp_path / "old")
    music.mkdir()
    assert not media_index.index_library(tmp_path, music, stop)
    assert not marker.exists()


def test_unreadable_track_or_cancelled_walk_refuses_a_count_match(tmp_path, monkeypatch):
    (tmp_path / "track.m4a").touch()
    stop = threading.Event()
    summary = ["Scanned 1; added 0, errors 0."]

    def denied(*_args, **_kwargs):
        raise PermissionError

    with monkeypatch.context() as patch:
        patch.setattr(Path, "open", denied)
        assert not media_index._verify_scan(tmp_path, summary, stop)
    stop.set()
    assert not media_index._verify_scan(tmp_path, summary, stop)
