"""Trial comparison using empty synthetic metadata and placeholder bytes only."""

import json
import os
import sys
from pathlib import Path

import pytest

from gamdl_sync import trial


@pytest.fixture
def sample(tmp_path):
    config, library = tmp_path / "config", tmp_path / "music"
    config.mkdir()
    lists = library / "playlists"
    lists.mkdir(parents=True)
    first, second = library / "private-1.m4a", library / "private-2.m4a"
    for track in (first, second):
        track.write_bytes(b"placeholder")
    playlist = lists / "private.m3u8"
    playlist.write_text("#EXTM3U\n../private-2.m4a\n../private-1.m4a\n../private-2.m4a\n")

    def finish(when, status="complete"):
        entry = {
            "status": status,
            "lastDownloaded": when,
            "songCount": 3,
            "playlistFile": str(playlist),
        }
        (config / "playlist-status.json").write_text(json.dumps({"private-url": entry}))

    finish("first")
    return config, library, first, playlist, finish


def test_trial_only_records_digests_and_requires_a_second_completion(sample):
    config, root, _, _, finish = sample
    with pytest.raises(trial.TrialError, match="snapshot"):
        trial.check(config, root, snapshot=False)
    output = trial.check(config, root, snapshot=True)
    saved = config / ".trial-check.json"
    assert "3 playlist entries, 2 media files" in output
    assert "private-" not in output + saved.read_text()
    assert saved.stat().st_mode & 0o777 == 0o600
    with pytest.raises(trial.TrialError, match="new download check"):
        trial.check(config, root, snapshot=False)
    finish("next", "partial")
    with pytest.raises(trial.TrialError, match="complete download"):
        trial.check(config, root, snapshot=False)
    finish("next")
    assert trial.check(config, root, snapshot=False).startswith("Verified.")


def test_single_track_trial(sample):
    config, root, track, playlist, _ = sample
    track.unlink()
    playlist.write_text("../private-2.m4a\n")
    report = config / "playlist-status.json"
    state = json.loads(report.read_text())
    state["private-url"]["songCount"] = 1
    report.write_text(json.dumps(state))
    assert "1 playlist entry, 1 media file." in trial.check(config, root, snapshot=True)


@pytest.mark.parametrize("change", ["order", "removed", "extra", "modified", "link"])
def test_trial_refuses_a_changed_library(sample, change):
    config, root, track, playlist, finish = sample
    trial.check(config, root, snapshot=True)
    finish("next")
    if change == "order":
        playlist.write_text("../private-1.m4a\n../private-2.m4a\n../private-2.m4a\n")
    if change == "removed":
        track.unlink()
    if change == "extra":
        (root / "extra.m4a").write_bytes(b"placeholder")
    if change == "modified":
        os.utime(track, (1, 1))
    if change == "link":
        (root / "link").symlink_to(track)
    with pytest.raises(trial.TrialError) as error:
        trial.check(config, root, snapshot=False)
    assert "private-" not in str(error.value)


def test_trial_never_accesses_an_ordinary_installation(monkeypatch, capsys):
    monkeypatch.delenv("DOPPLER_TRIAL", raising=False)
    monkeypatch.setattr(sys, "argv", ["trial", "snapshot"])
    monkeypatch.setattr(trial, "check", lambda *_args, **_kwargs: pytest.fail("read real files"))
    assert trial.main() == 1
    assert "trial.sh" in capsys.readouterr().err


def test_trial_hides_filesystem_details(monkeypatch, capsys):
    monkeypatch.setenv("DOPPLER_TRIAL", "1")
    monkeypatch.setattr(sys, "argv", ["trial", "verify"])

    def check(config: Path, library: Path, *, snapshot: bool):
        assert config == Path("/config") and library == Path("/data/music") and not snapshot
        raise OSError("private-path")

    monkeypatch.setattr(trial, "check", check)
    assert trial.main() == 1
    assert "private-path" not in capsys.readouterr().err
