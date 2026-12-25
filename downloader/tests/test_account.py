"""Synthetic sessions only. Never invoke a real login."""

import json
import subprocess
import sys
from pathlib import Path

import pytest

from gamdl_sync import account, daemon
from gamdl_sync.__main__ import main
from gamdl_sync.config import Settings
from gamdl_sync.doctor import FAIL, OK, _check_account
from gamdl_sync.gamdl_runner import GamdlResult
from gamdl_sync.migrations import run_migrations

URL = "https://music.apple.com/us/playlist/example/pl.u-AAAAAA11111"
OTHER = "https://music.apple.com/us/playlist/other/pl.u-BBBBBB22222"


def login(config):
    session = account.private_folder(config) / "apple-auth.json"
    session.write_text("private-session")
    session.chmod(0o600)
    account.set_state(config, "signed-in")
    return session


def test_status_requires_completed_sign_in(tmp_path):
    session = account.private_folder(tmp_path) / "apple-auth.json"
    session.write_text("device without a session")
    assert account.refresh(tmp_path) == "required"
    assert _check_account(tmp_path).status == FAIL
    login(tmp_path)
    assert _check_account(tmp_path).status == OK
    account.set_state(tmp_path, "expired")
    assert account.refresh(tmp_path) == "expired"
    assert "expired" in _check_account(tmp_path).detail
    session.unlink()
    assert account.refresh(tmp_path) == "required"


def test_session_is_tightened_without_reading_it(tmp_path, monkeypatch):
    session = login(tmp_path)
    session.chmod(0o644)
    session.parent.chmod(0o755)
    real = Path.open

    def guard(path, *args, **kw):
        assert path != session
        return real(path, *args, **kw)

    monkeypatch.setattr(Path, "open", guard)
    assert account.refresh(tmp_path) == "signed-in"
    assert session.stat().st_mode & 0o777 == 0o600
    assert session.parent.stat().st_mode & 0o777 == 0o700


@pytest.mark.parametrize(
    "link",
    ["apple-auth.json", "apple-auth.json.lock", "auth.yml", "media-v5.sqlite3", ".doppler.lock"],
)
def test_private_paths_cannot_redirect_outside_config(tmp_path, link):
    target = tmp_path / "unrelated"
    target.write_text("untouched")
    target.chmod(0o644)
    (account.private_folder(tmp_path) / link).symlink_to(target)
    assert account.status(tmp_path) == "unavailable"
    with pytest.raises(PermissionError), account.exclusive(tmp_path):
        pytest.fail("followed a symlink")
    assert target.read_text() == "untouched" and target.stat().st_mode & 0o777 == 0o644


@pytest.mark.parametrize("flag,launcher", [("1", "./scripts/trial.sh"), ("0", "docker compose")])
def test_diagnostics_use_the_right_installation(tmp_path, monkeypatch, capsys, flag, launcher):
    monkeypatch.setenv("DOPPLER_TRIAL", flag)
    monkeypatch.setattr(sys.stdin, "isatty", lambda: False)
    command = f"{launcher} exec gamdl-downloader doppler auth"
    assert command in _check_account(tmp_path).detail
    assert account.authenticate(tmp_path) == 1
    assert command in capsys.readouterr().err


def test_sign_in_and_download_are_exclusive(tmp_path, monkeypatch):
    with account.exclusive(tmp_path):
        with pytest.raises(account.AccountBusyError), account.exclusive(tmp_path):
            pytest.fail("lock acquired twice")
        assert account.authenticate(tmp_path, logout=True) == 1
    with account.exclusive(tmp_path):
        pass


@pytest.mark.parametrize("code", [0, 1])
def test_interactive_cli_only_publishes_status(tmp_path, monkeypatch, capsys, caplog, code):
    monkeypatch.setattr(sys.stdin, "isatty", lambda: True)
    monkeypatch.setattr(sys.stdout, "isatty", lambda: True)
    monkeypatch.setenv("NAVIDROME_PASSWORD", "sample-nav-secret")
    monkeypatch.setenv("GAMDL_CONFIG", "unsafe")
    commands = []

    def run(args, *, env, check):
        commands.append(args)
        assert not check and "NAVIDROME_PASSWORD" not in env and "GAMDL_CONFIG" not in env
        assert args[-2:] == ["--apple-auth-path", str(tmp_path / ".gamdl" / "apple-auth.json")]
        Path(args[-1]).write_text("private-session")
        return subprocess.CompletedProcess(args, code)

    monkeypatch.setattr(subprocess, "run", run)
    cli = ["--config-dir", str(tmp_path)]
    assert main([*cli, "auth"]) == code
    assert commands[0][0:5] == [
        "gamdl",
        "--config",
        str(tmp_path / ".gamdl" / "auth.yml"),
        "auth",
        "--sign-in-again",
    ]
    marker = tmp_path / account.STATUS_FILE
    assert json.loads(marker.read_text()) == {"state": "signed-in" if not code else "required"}
    assert marker.stat().st_mode & 0o777 == 0o600
    assert (tmp_path / ".gamdl" / "apple-auth.json").stat().st_mode & 0o777 == 0o600
    assert main([*cli, "logout"]) == code
    assert commands[-1][:4] == ["gamdl", "--no-config", "auth", "--logout"]
    assert account.status(tmp_path) == "required"
    assert "private-session" not in str(capsys.readouterr()) + caplog.text
    assert not (tmp_path / "logs").exists()


def test_non_tty_is_rejected_without_touching_session(tmp_path, monkeypatch):
    login(tmp_path)
    monkeypatch.setattr(sys.stdin, "isatty", lambda: False)
    monkeypatch.setattr(subprocess, "run", lambda *_a, **_k: pytest.fail("launched gamdl"))
    assert account.authenticate(tmp_path) == 1
    assert account.status(tmp_path) == "signed-in"


def test_signing_in_clears_only_the_account_pause(tmp_path):
    app = daemon.Daemon(daemon.Paths(tmp_path))
    app.status.mark_finished(URL, "complete", song_count=9, playlist_file="Example.m3u8")
    app.status.mark_paused([URL], "Apple rejected the sign-in (401). " + account.SIGN_IN_REQUIRED)
    app.status.mark_paused([OTHER], daemon.DISK_FULL)
    other = app.status.read()[OTHER]
    login(tmp_path)
    account.signed_in(tmp_path)
    entries = app.status.read()
    assert entries[OTHER] == other
    assert entries[URL]["status"] == "idle" and not entries[URL]["lastError"]
    assert "failedAt" not in entries[URL]
    assert entries[URL]["songCount"] == 9 and entries[URL]["playlistFile"] == "Example.m3u8"


def test_missing_sign_in_leaves_every_playlist_and_cookie_in_place(tmp_path, monkeypatch, caplog):
    paths = daemon.Paths(tmp_path)
    music = tmp_path / "music"
    playlists = music / "playlists"
    playlists.mkdir(parents=True)
    settings = Settings(output_location=str(music), playlist_m3u_dir=str(playlists))
    app = daemon.Daemon(paths)
    monkeypatch.setattr(daemon, "index_library", lambda *_: pytest.fail("indexed without login"))
    monkeypatch.setattr(daemon, "run_gamdl", lambda *_: pytest.fail("downloaded without login"))
    previous = playlists / "Original.m3u8"
    previous.write_text("#EXTM3U\n../Song.m4a\n")
    files = [
        previous,
        playlists / "Other.m3u",
        tmp_path / "cookies.txt",
        tmp_path / "music.apple.com_cookies.txt",
    ]
    for path in files[1:]:
        path.write_text("keep-private")
    before = {path: path.read_bytes() for path in files}
    run_migrations(paths)
    app.status.mark_finished(URL, "complete", playlist_file=str(previous), song_count=1)
    app.names.set_name(URL, "Renamed")
    app._run_cycle(settings, [URL])
    assert {path: path.read_bytes() for path in files} == before
    entry = app.status.read()[URL]
    assert entry["lastError"] == account.SIGN_IN_REQUIRED and entry["songCount"] == 1
    assert entry["playlistFile"] == str(previous)
    assert "keep-private" not in caplog.text and account.SIGN_IN_REQUIRED in caplog.text


def test_expiry_stops_the_cycle_and_survives_restart(tmp_path, monkeypatch, caplog):
    paths = daemon.Paths(tmp_path)
    login(tmp_path)
    music = tmp_path / "music"
    settings = Settings(
        output_location=str(music),
        playlist_m3u_dir=str(music / "playlists"),
        temp_path=str(tmp_path / "tmp"),
        concurrency=4,
    )
    monkeypatch.setattr(daemon, "index_library", lambda *_: True)
    calls = []

    def fail(args, *, on_line, **_kw):
        calls.append(args)
        on_line("Errors (1):")
        on_line("  ✗ Session: Authentication failed (check your Apple Music sign-in)")
        return GamdlResult(1, [])

    monkeypatch.setattr(daemon, "run_gamdl", fail)
    for _ in range(2):
        app = daemon.Daemon(paths)
        app._run_cycle(settings, [URL, OTHER])
        assert account.status(tmp_path) == "expired"
        assert all(
            account.SIGN_IN_REQUIRED in entry["lastError"] for entry in app.status.read().values()
        )
    assert len(calls) == 1 and account.SIGN_IN_REQUIRED in caplog.text


def test_private_upgrade_skips_examples_and_linked_files(tmp_path):
    paths = daemon.Paths(tmp_path)
    paths.logs.mkdir()
    paths.control.mkdir()
    paths.migrations.write_text('{"2024.secure-config-permissions":true}')
    protected = [
        paths.settings,
        paths.playlists,
        paths.status,
        paths.config_dir / "mcp.json",
        paths.logs / "downloader.log.1",
        paths.control / "sync-now",
    ]
    sample = paths.config_dir / "settings.json.example"
    for path in [*protected, sample]:
        path.write_text("{}")
        path.chmod(0o644)
    paths.overrides.symlink_to(sample)
    paths.tag_cache.hardlink_to(sample)
    assert "2026.private-config-files" in run_migrations(paths)
    for path in protected:
        assert path.stat().st_mode & 0o777 == 0o600 and path.read_text() == "{}"
    assert sample.stat().st_mode & 0o777 == 0o644
    assert "2026.private-config-files" not in run_migrations(paths)
