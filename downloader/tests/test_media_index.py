import json
import threading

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
        return GamdlResult(int(len(calls) == 1), ["private-error"])

    monkeypatch.setattr(media_index, "run_gamdl", run)
    assert not media_index.index_library(config, music, stop)
    assert media_index.index_library(config, music, stop)
    assert media_index.index_library(config, music, stop)
    assert len(calls) == 2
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
