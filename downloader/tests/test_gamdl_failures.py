"""What happens when gamdl, its updates or Navidrome go wrong.

A stand-in for gamdl is put on the PATH. It prints what gamdl 3.9.1 prints, with
its colour codes and its exit codes: 0 after a playlist it gave up on.
"""

from __future__ import annotations

import http.client
import io
import json
import os
import re
import subprocess
import sys
import threading
import time
import tomllib
import urllib.error
from pathlib import Path

import pytest

from gamdl_sync import daemon as module
from gamdl_sync import navidrome, updater
from gamdl_sync.__main__ import main
from gamdl_sync.config import Settings
from gamdl_sync.daemon import NO_TOOL, UNUSABLE_GAMDL, Daemon, Paths, _explain, _gave_up
from gamdl_sync.gamdl_runner import (
    GAMDL_REQUIREMENT,
    REQUIRED_FLAGS,
    gamdl_version,
    probe_capabilities,
    run_gamdl,
)
from gamdl_sync.m3u import read_entries, repair_playlist
from gamdl_sync.playlists import load_playlist_urls, write_playlist_urls
from gamdl_sync.updater import UpdateOutcome, Updater, _binary_runs

ROOT = Path(__file__).resolve().parents[2]
ROCK = "https://music.apple.com/us/playlist/rock/pl.u-AAAAAA111111"
JAZZ = "https://music.apple.com/us/playlist/jazz/pl.u-BBBBBB222222"

#: A traceback can hold a version and options too.
CRASH = (
    "import sys\n"
    "sys.stderr.write('gamdl 3.9.1 --save-playlist --cookies-path\\nImportError: no module\\n')\n"
    "sys.exit(1)\n"
)
GOOD_HELP = "Options:\n" + "\n".join(f"  {flag} TEXT" for flag in REQUIRED_FLAGS)


@pytest.fixture
def tool(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    """Install a Python script as the ``gamdl`` command."""
    folder = tmp_path / "bin"
    folder.mkdir()
    monkeypatch.setenv("PATH", f"{folder}{os.pathsep}{os.environ['PATH']}")

    def install(
        body: str, *, help_text: str = GOOD_HELP, version: str = "3.9.1", crash: bool = False
    ) -> None:
        path = folder / "gamdl"
        path.write_text(
            f"#!{sys.executable}\n{CRASH if crash else ''}"
            "import os, sys, time\n"
            "if sys.argv[1:] == ['--help']:\n"
            f"    print({help_text!r}); sys.exit()\n"
            "if sys.argv[1:] == ['--version']:\n"
            f"    print('gamdl, version {version}'); sys.exit()\n"
            "def option(name): return sys.argv[sys.argv.index(name) + 1]\n"
            f"{body}\n",
            encoding="utf-8",
        )
        path.chmod(0o755)

    return install


# --------------------------------------------------------------------------- #
# Which gamdl can be used
# --------------------------------------------------------------------------- #


def test_the_requirement_is_the_same_everywhere():
    project = tomllib.loads((ROOT / "downloader/pyproject.toml").read_text(encoding="utf-8"))
    assert GAMDL_REQUIREMENT in project["project"]["dependencies"]
    dockerfile = (ROOT / "Dockerfile").read_text(encoding="utf-8")
    assert f'"{GAMDL_REQUIREMENT}"' in dockerfile
    assert not re.search(r"pip install[^\n]* gamdl\b", dockerfile)


def test_a_gamdl_with_every_option_can_be_used(tool, capsys):
    tool("")
    caps = probe_capabilities()
    assert (caps.usable, caps.version, caps.problem) == (True, "3.9.1", "")
    assert main(["check-gamdl"]) == 0


def test_a_crashing_gamdl_is_not_read_as_a_working_one(tool, capsys):
    tool("", crash=True)
    caps = probe_capabilities()
    assert not caps.usable
    assert not caps.flags
    assert "exit code 1" in caps.problem
    assert "ImportError" in caps.problem
    assert gamdl_version() == ""
    assert main(["check-gamdl"]) == 1


def test_a_gamdl_without_the_options_is_named(tool, capsys):
    tool("", help_text="Commands:\n  rip\n  auth\nOptions:\n  --version", version="5.0")
    caps = probe_capabilities()
    assert not caps.usable
    assert "gamdl 5.0 has no --cookies-path" in caps.problem
    assert main(["check-gamdl"]) == 1
    assert GAMDL_REQUIREMENT in capsys.readouterr().err


def test_no_gamdl_at_all(monkeypatch, tmp_path: Path):
    monkeypatch.setenv("PATH", str(tmp_path))
    assert probe_capabilities().problem == "gamdl is not installed"


# --------------------------------------------------------------------------- #
# Updates
# --------------------------------------------------------------------------- #


@pytest.fixture
def update(tool, tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    """Run an update in which pip installs what each call is given."""
    calls: list[tuple[str, ...]] = []

    def run(upgrade, rollback=lambda: 0) -> UpdateOutcome:
        def pip(_self, *args: str, timeout: int = 240):
            calls.append(args)
            code = (upgrade if args[0] == "--upgrade" else rollback)()
            return subprocess.CompletedProcess(args, code or 0, "", "")

        monkeypatch.setattr(Updater, "_pip", pip)
        monkeypatch.setattr(Updater, "_venv_writable", lambda _self: True)
        subject = Updater(nm3u8dlre_path=tmp_path / "re", state_path=tmp_path / "update.json")
        return subject.run(update_gamdl=True, update_nm3u8dlre=False)

    run.calls = calls
    return run


def test_a_good_update_is_kept(tool, update):
    tool("", version="3.8.5")
    outcome = update(lambda: tool("", version="3.9.1"))
    assert (outcome.gamdl_before, outcome.gamdl_after) == ("3.8.5", "3.9.1")
    assert outcome.gamdl_changed
    assert not outcome.gamdl_rolled_back
    assert update.calls == [("--upgrade", GAMDL_REQUIREMENT)]


@pytest.mark.parametrize(
    "bad",
    [
        lambda tool: tool("", help_text="  --version", version="4.0.0"),
        lambda tool: tool("", crash=True),
    ],
    ids=["without the options", "crashing"],
)
def test_a_bad_update_is_rolled_back(tool, update, bad):
    tool("", version="3.8.5")
    outcome = update(lambda: bad(tool), lambda: tool("", version="3.8.5"))
    assert outcome.gamdl_rolled_back
    assert outcome.gamdl_after == "3.8.5"
    assert update.calls[1] == ("gamdl==3.8.5", "--force-reinstall")
    assert "cannot be used" in outcome.errors[0]


def test_a_failed_rollback_is_said(tool, update):
    tool("", version="3.8.5")

    def never():
        raise subprocess.TimeoutExpired("pip", 1)

    outcome = update(lambda: tool("", help_text="  --version", version="4.0.0"), never)
    assert not outcome.gamdl_rolled_back
    assert any("rollback failed" in error for error in outcome.errors)


def test_a_binary_that_only_complains_does_not_run(tmp_path: Path):
    binary = tmp_path / "re"
    binary.write_text("#!/bin/sh\necho 'required file not found' >&2\nexit 127\n")
    binary.chmod(0o755)
    assert not _binary_runs(binary)
    binary.write_text("#!/bin/sh\necho 0.2.1\n")
    assert _binary_runs(binary)


@pytest.fixture
def daemon(tmp_path: Path):
    config = tmp_path / "config"
    config.mkdir()
    (config / "playlists.txt").write_text(f"{ROCK}\n{JAZZ}\n", encoding="utf-8")
    subject = Daemon(Paths(config_dir=config))
    subject.settings = Settings(
        output_location=str(tmp_path / "music"),
        playlist_m3u_dir=str(tmp_path / "music" / "playlists"),
        temp_path=str(tmp_path / "temp"),
    )
    return subject


def test_a_gamdl_that_cannot_be_used_is_repaired_before_the_day_is_over(
    daemon, tool, monkeypatch: pytest.MonkeyPatch
):
    tool("", help_text="  --version", version="5.0")
    daemon.caps = probe_capabilities()
    daemon.paths.update_state.write_text(json.dumps({"lastRun": time.time()}))
    patched: list[bool] = []

    def run(_self, *, update_gamdl: bool, update_nm3u8dlre: bool = True) -> UpdateOutcome:
        tool("", version="3.9.1")
        return UpdateOutcome(gamdl_before="5.0", gamdl_after="3.9.1")

    monkeypatch.setattr(updater.Updater, "run", run)
    monkeypatch.setattr(module, "apply_compat_patches", lambda: patched.append(True))
    daemon._maybe_update(daemon.settings)
    assert daemon.caps.usable
    assert patched == [True]
    # Now the interval counts again.
    daemon._maybe_update(daemon.settings)
    assert patched == [True]


def test_nothing_is_run_with_a_gamdl_that_cannot_be_used(daemon, tool, tmp_path: Path):
    mark = tmp_path / "ran"
    tool(f"open({str(mark)!r}, 'w')", help_text="  --version", version="5.0")
    daemon.caps = probe_capabilities()
    daemon._run_cycle(daemon.settings, [ROCK])
    entry = daemon.status.read()[ROCK]
    assert (entry["status"], entry["lastError"]) == ("failed", UNUSABLE_GAMDL)
    assert not mark.exists()


# --------------------------------------------------------------------------- #
# A download
# --------------------------------------------------------------------------- #

WRITE = """
folder = os.path.join(option('--output-path'), *option('--playlist-folder-template').split('/'))
os.makedirs(folder, exist_ok=True)
name = option('--playlist-file-template')
def playlist(*tracks):
    with open(os.path.join(folder, name + '.m3u8'), 'w') as out:
        for track in tracks:
            path = os.path.join(option('--output-path'), track)
            out.write(os.path.relpath(path, folder) + '\\n')
"""


def say(level: str, action: str, text: str) -> str:
    return f"print({f'{chr(27)}[31m[{level:<8} 12:00:00]{chr(27)}[0m {chr(27)}[2m[{action}]{chr(27)}[0m {text}'!r})"


def test_a_download_is_published(daemon, tool, tmp_path: Path):
    (tmp_path / "music").mkdir()
    (tmp_path / "music" / "one.m4a").write_text("x")
    tool(WRITE + "print('\\x1b[2m[Track   1/1  ]\\x1b[0m Downloading')\nplaylist('one.m4a')")
    outcome = daemon.sync_one(daemon.settings, ROCK, "Rock", "Rock")
    assert (outcome.status, outcome.total, outcome.error) == ("complete", 1, "")
    published = tmp_path / "music" / "playlists" / "Rock.m3u8"
    assert "../one.m4a" in published.read_text(encoding="utf-8")
    assert not list((tmp_path / "music" / ".gamdl-staging").iterdir())


def test_a_playlist_gamdl_gave_up_on_is_not_complete(daemon, tool, tmp_path: Path):
    # gamdl ends with exit code 0 here.
    published = tmp_path / "music" / "playlists" / "Rock.m3u8"
    published.parent.mkdir(parents=True)
    published.write_text("#EXTM3U\none.m4a\n", encoding="utf-8")
    error = f'Error processing "{ROCK}": Error fetching from AMP API (Status code: 404): {{}}'
    tool(say("ERROR", "URL   1/1  ", error))
    outcome = daemon.sync_one(daemon.settings, ROCK, "Rock", "Rock")
    assert outcome.status == "failed"
    assert "could not find that playlist" in outcome.error
    assert "one.m4a" in published.read_text(encoding="utf-8")


def test_tracks_skipped_for_want_of_the_tool_are_not_blamed_on_apple(daemon, tool):
    skip = 'Skipping "Song": Required dependency not found: N_m3u8DL-RE'
    tool(WRITE + say("WARNING", "Track   1/1  ", skip) + "\nplaylist('one.m4a')")
    outcome = daemon.sync_one(daemon.settings, ROCK, "Rock", "Rock")
    assert (outcome.status, outcome.error) == ("failed", NO_TOOL)


def test_two_playlists_with_one_short_name_do_not_mix(daemon, tool, tmp_path: Path):
    # With a limit of 20 both files are called the same.
    from dataclasses import replace

    settings = replace(daemon.settings, truncate=20, concurrency=2)
    (tmp_path / "music").mkdir()
    for track in ("a.m4a", "b.m4a"):
        (tmp_path / "music" / track).write_text("x")
    tool(
        WRITE
        + "name = name[:15]\n"
        + "playlist('a.m4a' if 'rock' in sys.argv[-1] else 'b.m4a')\ntime.sleep(0.5)"
    )
    daemon.names.set_name(ROCK, "Songs of the summer: rock")
    daemon.names.set_name(JAZZ, "Songs of the summer: jazz")
    daemon._run_cycle(settings, [ROCK, JAZZ])
    folder = tmp_path / "music" / "playlists"
    tracks = {path.stem[-4:]: read_entries(path) for path in folder.glob("*.m3u8")}
    assert tracks == {"rock": ["../a.m4a"], "jazz": ["../b.m4a"]}


@pytest.mark.parametrize(
    ("line", "expected"),
    [
        ('[ERROR    12:00:00] [Track 401/650] Error downloading "Song"', "stopped with an error"),
        (
            '[ERROR    12:00:00] [Track   1/9  ] Error downloading "Cookies & Cream"',
            "stopped with an error",
        ),
        ('[INFO     12:00:00] [Track   1/9  ] Downloading "Subscription"', "stopped with an error"),
        ("Exception: media 1440340403 has no data", "stopped with an error"),
        ("GamdlApiResponseError: Error fetching account info (Status code: 401)", "(401)"),
        ("httpx.HTTPStatusError: Client error '403 Forbidden' for url", "(403)"),
        ("GamdlApiResponseError: Error fetching from AMP API (Status code: 429)", "(429)"),
        ('ValueError: "media-user-token" cookie not found in cookies.', "cookies are missing"),
        ('File "/config/cookies.txt" does not exist. Create the file', "cookies are missing"),
        (
            "[CRITICAL 12:00:00] No active Apple Music subscription found, you won't be able",
            "active subscription",
        ),
        ("Exception: Exited with code 1: /usr/local/bin/N_m3u8DL-RE http", "yt-dlp"),
    ],
)
def test_the_reason_is_read_from_errors_only(line: str, expected: str):
    assert expected in _explain(["[INFO     12:00:00] Starting Gamdl 3.9.1", line])


def test_an_error_with_one_track_is_not_giving_up():
    assert not _gave_up(['[ERROR    12:00:00] [Track   1/9  ] Error downloading "x"'])
    assert _gave_up(["[CRITICAL 12:00:00] No active Apple Music subscription found"])


# --------------------------------------------------------------------------- #
# A child that does not end
# --------------------------------------------------------------------------- #


def test_a_child_that_ignores_the_stop_is_killed():
    code = (
        "import signal, time\n"
        "signal.signal(signal.SIGTERM, signal.SIG_IGN)\n"
        "print('ready', flush=True)\n"
        "time.sleep(300)"
    )
    stop = threading.Event()
    started = time.monotonic()
    result = run_gamdl(
        ["-c", code],
        executable=sys.executable,
        on_line=lambda _line: stop.set(),
        stop_event=stop,
        kill_grace=1,
    )
    assert time.monotonic() - started < 15
    assert result.returncode == -9
    assert any("stopped" in line for line in result.lines)


@pytest.mark.parametrize("own_session", [False, True])
def test_a_helper_that_outlives_gamdl_does_not_hold_the_loop(own_session: bool):
    # It has the output open, so the end of the output never comes. In a session
    # of its own it cannot be reached either.
    code = (
        "import subprocess, sys\n"
        "subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(8)'], "
        f"start_new_session={own_session})\n"
        "print('Track 2/2', flush=True)"
    )
    started = time.monotonic()
    result = run_gamdl(["-c", code], executable=sys.executable, kill_grace=1)
    assert time.monotonic() - started < 7
    assert (result.returncode, result.track_total) == (0, 2)


def test_lines_are_read_whole_and_plain():
    lines: list[str] = []
    code = (
        "import sys, time\n"
        "out = sys.stdout.buffer\n"
        "text = '\\x1b[32mcaf\\u00e9\\x1b[0m\\r50%\\r\\nend'.encode()\n"
        "for byte in text:\n"
        "    out.write(bytes([byte])); out.flush()\n"
    )
    run_gamdl(["-c", code], executable=sys.executable, on_line=lines.append)
    assert lines == ["café", "50%", "end"]


# --------------------------------------------------------------------------- #
# The health record
# --------------------------------------------------------------------------- #


def test_waiting_and_downloading_count_as_doing_something(daemon, tool):
    tool("print('a line')")
    for act in (
        lambda: daemon._beat("sleeping"),
        lambda: daemon.sync_one(daemon.settings, ROCK, "Rock", "Rock"),
    ):
        daemon._beat("sleeping")
        daemon._active_at -= 7200
        act()
        assert time.monotonic() - daemon._active_at < 60


# --------------------------------------------------------------------------- #
# Navidrome
# --------------------------------------------------------------------------- #

NAVIDROME = {
    "NAVIDROME_URL": "http://navidrome:4533",
    "NAVIDROME_USER": "me",
    "NAVIDROME_PASSWORD": "hunter22",
}


class _Reply(io.BytesIO):
    def __enter__(self):
        return self

    def __exit__(self, *_args):
        return None


@pytest.mark.parametrize(
    "error",
    [
        http.client.InvalidURL("URL can't contain control characters. u=me&t=abc"),
        http.client.BadStatusLine("junk"),
        http.client.IncompleteRead(b""),
        urllib.error.URLError("down"),
        TimeoutError(),
    ],
)
def test_no_navidrome_error_is_raised_or_quoted(error, caplog):
    def opener(*_args, **_kwargs):
        raise error

    assert navidrome.trigger_scan(NAVIDROME, opener) is False
    assert type(error).__name__ in caplog.text
    assert "t=abc" not in caplog.text


@pytest.mark.parametrize(
    "body",
    [
        "[]",
        "null",
        '{"subsonic-response": []}',
        '{"subsonic-response": {"error": "no"}}',
        "{",
        "",
        "[" * 100_000,
    ],
)
def test_odd_navidrome_answers_are_a_failed_rescan(body: str):
    opener = lambda *_args, **_kwargs: _Reply(body.encode())  # noqa: E731
    assert navidrome.trigger_scan(NAVIDROME, opener) is False


def test_navidrome_cannot_put_the_sign_in_into_the_log(caplog):
    def opener(url, **_kwargs):
        token = re.search(r"&t=(\w+)", url)[1]
        text = {"message": f"no user for {token}\nhunter22"}
        body = {"subsonic-response": {"status": "failed", "error": text}}
        return _Reply(json.dumps(body).encode())

    assert navidrome.trigger_scan(NAVIDROME, opener) is False
    assert "no user for … …" in caplog.text


def test_a_rescan_that_raises_does_not_end_the_daemon(daemon, monkeypatch, caplog):
    def fail():
        raise RuntimeError("http://navidrome/?t=secret")

    seen = iter([(), (("a", 1, 1),)])
    monkeypatch.setattr(daemon, "_run_cycle", lambda *_args: None)
    monkeypatch.setattr(navidrome, "configured", lambda: True)
    monkeypatch.setattr(navidrome, "library_signature", lambda _folder: next(seen))
    monkeypatch.setattr(navidrome, "trigger_scan", fail)
    daemon._cycle_and_rescan(daemon.settings, [ROCK], [ROCK])
    assert "RuntimeError" in caplog.text
    assert "secret" not in caplog.text


# --------------------------------------------------------------------------- #
# Files that people and other programs write
# --------------------------------------------------------------------------- #


def test_a_byte_order_mark_does_not_join_the_first_address(tmp_path: Path):
    path = tmp_path / "playlists.txt"
    path.write_text(f"{ROCK}\n", encoding="utf-8-sig")
    assert load_playlist_urls(path) == [ROCK]
    path.write_text(f"# mine\n{ROCK}\n", encoding="utf-8-sig")
    write_playlist_urls(path, [JAZZ])
    assert path.read_text(encoding="utf-8") == f"# mine\n{JAZZ}\n"


def test_a_folder_that_starts_with_a_hash_is_not_a_comment(tmp_path: Path):
    (tmp_path / "#1 Hits").mkdir()
    (tmp_path / "#1 Hits" / "a.m4a").write_text("x")
    source = tmp_path / "staging" / "Rock.m3u"
    source.parent.mkdir()
    source.write_text("../#1 Hits/a.m4a\n", encoding="utf-8")
    result = repair_playlist(source, m3u_dir=tmp_path, output_root=tmp_path, title="Rock")
    published = tmp_path / "Rock.m3u8"
    published.write_text(result.text, encoding="utf-8")
    assert read_entries(published) == ["./#1 Hits/a.m4a"]
