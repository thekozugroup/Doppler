"""What happens when gamdl, its updates or Navidrome go wrong.

A stand-in for gamdl is put on the PATH. It prints what gamdl 3.9.1 prints, with
its colour codes and its exit codes: 0 after a playlist it gave up on.
"""

from __future__ import annotations

import dataclasses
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
import zlib
from pathlib import Path

import pytest

from gamdl_sync import daemon as module
from gamdl_sync import navidrome, updater
from gamdl_sync.__main__ import main
from gamdl_sync.config import SONG_CODEC_PRIORITIES, Settings
from gamdl_sync.daemon import (
    DISK_FULL,
    NAME_IN_USE,
    NO_KEY,
    NO_TOOL,
    NOT_ALLOWED,
    UNUSABLE_GAMDL,
    Daemon,
    Paths,
    _explain,
)
from gamdl_sync.gamdl_output import RunReport
from gamdl_sync.gamdl_runner import (
    DEFAULT_IDLE_TIMEOUT,
    DEFAULT_OVERALL_TIMEOUT,
    GAMDL_REQUIREMENT,
    REQUIRED_FLAGS,
    GamdlResult,
    gamdl_version,
    probe_capabilities,
    run_gamdl,
)
from gamdl_sync.m3u import read_entries, repair_playlist
from gamdl_sync.playlists import load_playlist_urls, write_playlist_urls
from gamdl_sync.state import StatusStore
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

    # A test that has not set up an output must never fall through to an
    # installed gamdl, including in the release workflow.
    install("sys.exit(127)")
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


RECORDED = Path(__file__).parent / "gamdl_output"


def replay(name: str, *slots: str, code: int = 0) -> str:
    """A gamdl that prints a recorded output, and writes these playlist slots."""
    text = (RECORDED / f"{name}.txt").read_text(encoding="utf-8")
    write = (
        "out = os.path.join(option('--output-path'), option('--playlist-folder-template'))\n"
        "os.makedirs(out, exist_ok=True)\n"
        "up = os.path.relpath(option('--output-path'), out)\n"
        f"slots = {slots!r}\n"
        "body = ''.join((f'{up}/{slot}' if slot else '') + chr(10) for slot in slots)\n"
        "path = os.path.join(out, option('--playlist-file-template') + '.m3u8')\n"
        "open(path, 'w').write('#EXTM3U' + chr(10) + body)\n"
    )
    return f"print({text!r}, end='')\n{write if slots else ''}sys.exit({code})"


@pytest.fixture
def library(daemon, tmp_path: Path):
    """Five songs on disk and in the published playlist, as in the recorded outputs."""
    music = tmp_path / "music"
    (music / "playlists").mkdir(parents=True)
    songs = [f"0{number} Song {number}.m4a" for number in range(1, 6)]
    for song in songs:
        (music / song).write_text("x")
    published = music / "playlists" / "Rock.m3u8"
    published.write_text("#EXTM3U\n" + "".join(f"../{song}\n" for song in songs))
    return songs, published


def entries(path: Path) -> list[str]:
    return [line.removeprefix("../") for line in read_entries(path)]


@pytest.mark.parametrize(
    ("name", "code", "expected"),
    [
        ("404", 0, "could not find that playlist"),
        ("401", 0, "rejected the sign-in (401)"),
        ("429", 0, "limiting requests (429)"),
        ("offline", 0, "could not be reached"),
        ("no_subscription", 0, "active subscription"),
        ("not_signed_in", 1, "cookies are missing"),
        ("no_cookies_file", 1, "cookies are missing"),
    ],
)
def test_a_playlist_gamdl_gave_up_on_is_failed(
    daemon, tool, library, name: str, code: int, expected: str
):
    songs, published = library
    tool(replay(name, code=code))
    outcome = daemon.sync_one(daemon.settings, ROCK, "Rock", "Rock")
    assert outcome.status == "failed"
    assert expected in outcome.error
    assert entries(published) == songs
    # The same before anything was published.
    published.unlink()
    outcome = daemon.sync_one(daemon.settings, ROCK, "Rock", "Rock")
    assert (outcome.status, expected in outcome.error) == ("failed", True)


def test_an_exit_code_alone_is_a_failure(daemon, tool, library):
    songs, published = library
    tool(replay("ok", *songs[:2], code=3))
    outcome = daemon.sync_one(daemon.settings, ROCK, "Rock", "Rock")
    assert outcome.status == "partial"
    assert "stopped with an error" in outcome.error
    # What was published was longer, so it stays.
    assert entries(published) == songs
    # Something is better than nothing.
    published.unlink()
    outcome = daemon.sync_one(daemon.settings, ROCK, "Rock", "Rock")
    assert (outcome.status, outcome.available) == ("partial", 2)
    assert entries(published) == songs[:2]


def test_a_complete_run(daemon, tool, library):
    songs, published = library
    tool(replay("ok", *songs))
    outcome = daemon.sync_one(daemon.settings, ROCK, "Rock", "Rock")
    assert (outcome.status, outcome.total, outcome.missing, outcome.error) == ("complete", 5, 0, "")
    # One that Apple no longer lists is taken out.
    tool(replay("ok", *songs[1:]))
    daemon.sync_one(daemon.settings, ROCK, "Rock", "Rock")
    assert entries(published) == songs[1:]


@pytest.mark.parametrize(
    ("name", "expected"),
    [("refused_after_two", "refused the request (403)"), ("offline_after_two", "not be reached")],
)
def test_tracks_that_failed_keep_their_place(daemon, tool, library, name: str, expected: str):
    songs, published = library
    tool(replay(name, *songs[:2]))
    outcome = daemon.sync_one(daemon.settings, ROCK, "Rock", "Rock")
    assert outcome.status == "partial"
    assert outcome.error.startswith("3 of 5 tracks failed. ")
    assert expected in outcome.error
    assert outcome.missing == 0
    assert entries(published) == songs


def test_only_the_track_that_failed_is_kept(daemon, tool, library):
    # Song 2 failed. Songs 3 and 4 were taken out of the playlist, 5 is new in second place.
    songs, published = library
    published.write_text("#EXTM3U\n" + "".join(f"../{song}\n" for song in songs[:4]))
    tool(
        say("INFO", "Track   1/-  ", 'Downloading "Song 1"')
        + "\n"
        + say("INFO", "Track   3/-  ", 'Downloading "Song 2"')
        + "\n"
        + say("ERROR", "Track   3/-  ", 'Error downloading "Song 2"')
        + "\n"
        + replay("404", songs[0], songs[4]).split("\n", 1)[1]
    )
    outcome = daemon.sync_one(daemon.settings, ROCK, "Rock", "Rock")
    assert outcome.status == "partial"
    assert entries(published) == [songs[0], songs[4], songs[1]]


def test_every_track_failed(daemon, tool, library):
    songs, published = library
    tool(replay("refused_all"))
    outcome = daemon.sync_one(daemon.settings, ROCK, "Rock", "Rock")
    assert outcome.status == "failed"
    assert outcome.error.startswith("5 of 5 tracks failed. Apple refused the request (403)")
    assert entries(published) == songs


def test_tracks_apple_does_not_offer_are_counted_as_missing(daemon, tool, library):
    songs, published = library
    tool(replay("not_offered", songs[0], "", songs[2], "", songs[4]))
    outcome = daemon.sync_one(daemon.settings, ROCK, "Rock", "Rock")
    assert (outcome.status, outcome.error) == ("partial", "")
    assert (outcome.total, outcome.available, outcome.missing) == (5, 3, 2)
    assert entries(published) == songs[::2]


@pytest.mark.parametrize(
    ("name", "expected"),
    [("tool_failed", "5 of 5 tracks failed. The activity log says why."), ("no_tool", NO_TOOL)],
)
def test_what_failed_here_is_not_blamed_on_apple(daemon, tool, name: str, expected: str):
    songs = [f"0{number} Song {number}.m4a" for number in range(1, 6)]
    tool(replay(name, *songs))
    outcome = daemon.sync_one(daemon.settings, ROCK, "Rock", "Rock")
    assert (outcome.status, outcome.error, outcome.missing) == ("failed", expected, 0)


def test_the_log_has_the_reason_and_not_the_traceback(daemon, tool, library, caplog):
    tool(replay("404"))
    with caplog.at_level("INFO"):
        daemon.sync_one(daemon.settings, ROCK, "Rock", "Rock")
    lines = [r.getMessage() for r in caplog.records if r.getMessage().startswith("gamdl | Rock | ")]
    assert len(lines) == 5
    assert lines[4].startswith("gamdl | Rock | Error: the download stopped, gamdl gave up | ")
    assert "GamdlApiResponseError: Error fetching from AMP API (Status code: 404)" in lines[2]
    assert 'Error downloading "Unknown Title"' in lines[2]
    assert not [line for line in lines if "File " in line or "Traceback" in line]


def test_progress_is_shown_with_the_last_known_number_of_tracks(daemon, tool, library, monkeypatch):
    seen: list[tuple[int, int]] = []
    monkeypatch.setattr(
        daemon.status, "set_progress", lambda _url, current, total: seen.append((current, total))
    )
    tool(replay("ok"))
    daemon.sync_one(daemon.settings, ROCK, "Rock", "Rock")
    assert (seen[0], seen[-1]) == ((1, 0), (5, 0))
    daemon.status.update(ROCK, songCount=4)
    seen.clear()
    daemon.sync_one(daemon.settings, ROCK, "Rock", "Rock")
    assert (seen[0], seen[-1]) == ((1, 4), (5, 5))


def test_a_run_ended_with_the_container_is_not_a_failure(daemon, tool, library):
    songs, published = library
    tool("time.sleep(30)")
    threading.Timer(0.5, daemon.stop_event.set).start()
    outcome = daemon.sync_one(daemon.settings, ROCK, "Rock", "Rock")
    assert (outcome.status, outcome.error) == ("idle", "")
    assert entries(published) == songs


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
        ("[ERROR    12:00:00] [URL   1/1  ] URL is not valid or supported: x", "could not find"),
        ("httpx.HTTPStatusError: Server error '503 Service Unavailable' for url", "server error"),
        ("requests.HTTPError: HTTP 401", "(401)"),
        ("Exception: Exited with code 1: /usr/local/bin/N_m3u8DL-RE http", "yt-dlp"),
    ],
)
def test_the_reason_is_read_from_errors_only(line: str, expected: str):
    report = RunReport()
    report.feed("[INFO     12:00:00] Starting Gamdl 3.9.1")
    report.feed(line)
    assert expected in _explain(report, Settings(), GamdlResult(1, []))


def test_an_error_with_one_track_is_not_giving_up():
    report = RunReport()
    report.feed('[INFO     12:00:00] [Track   1/-  ] Downloading "x"')
    report.feed('[ERROR    12:00:00] [Track   1/-  ] Error downloading "x"')
    assert (report.gave_up, report.failed) == (False, {1: "x"})
    # A track that was never started stands for the playlist.
    report.feed('[ERROR    12:00:00] [Track   2/-  ] Error downloading "Unknown Title"')
    assert (report.gave_up, report.failed) == (True, {1: "x"})


def test_a_warning_is_not_a_reason():
    report = RunReport()
    report.feed("[WARNING  12:00:00] Your cookies.txt is old")
    assert "stopped with an error" in _explain(report, Settings(), GamdlResult(1, []))


def test_the_last_error_counts():
    report = RunReport()
    report.feed("[ERROR    12:00:00] [URL   1/1  ] Error (Status code: 429)")
    report.feed("[ERROR    12:00:00] [URL   1/1  ] Error (Status code: 401)")
    assert "(401)" in _explain(report, Settings(), GamdlResult(1, []))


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


def test_tracks_apple_refuses_in_a_quality_name_the_setting(daemon, tool):
    started = say("INFO", "Track   1/-  ", 'Downloading "Song"')
    raised = (
        "print('Traceback (most recent call last):\\n  File \"x\", line 1\\n    raise')\n"
        "print('gamdl.GamdlApiResponseError: Error fetching license exchange data')\n"
    )
    failed = say("ERROR", "Track   1/-  ", 'Error downloading "Song"')
    tool(f"{WRITE}{started}\n{raised}{failed}\nplaylist('one.m4a', 'two.m4a')")
    lossless = dataclasses.replace(daemon.settings, song_codec="alac")
    assert daemon.sync_one(lossless, ROCK, "Rock", "Rock").error.endswith(NO_KEY)
    # AAC is what is recommended, so with AAC there is nothing to recommend.
    assert "says why" in daemon.sync_one(daemon.settings, ROCK, "Rock", "Rock").error


def test_a_container_made_again_is_brought_up_to_date(tmp_path: Path):
    state = tmp_path / "state.json"
    subject = Updater(nm3u8dlre_path=tmp_path / "n", state_path=state, interval=86400)
    assert subject.due("3.8.0")
    state.write_text(json.dumps({"lastRun": time.time(), "gamdlVersion": "3.9.1"}))
    assert not subject.due("3.9.1")
    assert not subject.due()
    assert subject.due("3.8.0")
    # A file of an older release does not name the version.
    state.write_text(json.dumps({"lastRun": time.time()}))
    assert not subject.due("3.8.0")
    state.write_text("[1]")
    assert subject.due("3.9.1")


def test_a_long_download_that_keeps_talking_is_not_idle():
    code = "import time\nfor _ in range(8):\n    print('x', flush=True); time.sleep(0.3)"
    result = run_gamdl(["-c", code], executable=sys.executable, idle_timeout=1.0)
    assert (result.returncode, len(result.lines)) == (0, 8)


def test_a_stop_reaches_what_gamdl_started(tmp_path: Path):
    mark = tmp_path / "helper"
    helper = f"import time; time.sleep(2); open({str(mark)!r}, 'w')"
    code = (
        "import subprocess, sys, time\n"
        f"subprocess.Popen([sys.executable, '-c', {helper!r}])\n"
        "print('ready', flush=True); time.sleep(60)"
    )
    stop = threading.Event()
    run_gamdl(
        ["-c", code], executable=sys.executable, on_line=lambda _: stop.set(), stop_event=stop
    )
    time.sleep(2.5)
    assert not mark.exists()


def test_only_the_end_of_the_output_is_kept():
    code = "print(*range(50), sep='\\n')"
    result = run_gamdl(["-c", code], executable=sys.executable, max_retained_lines=10)
    assert result.lines == [str(number) for number in range(40, 50)]


def test_the_options_a_download_needs():
    # Each of these is passed on every run, and gamdl without it downloads
    # nothing or writes the playlist file where nobody looks.
    assert set(REQUIRED_FLAGS) == {
        "--cookies-path",
        "--output-path",
        "--save-playlist",
        "--playlist-folder-template",
        "--playlist-file-template",
    }


def one_cycle(daemon, monkeypatch: pytest.MonkeyPatch) -> None:
    """`Daemon.run` until it waits for the next cycle."""
    monkeypatch.setattr(module, "load_settings", lambda _path: daemon.settings)
    monkeypatch.setattr(module, "apply_compat_patches", lambda: None)
    monkeypatch.setattr(daemon, "install_signal_handlers", lambda: None)
    monkeypatch.setattr(daemon, "_sleep", lambda _seconds: daemon.stop_event.set())
    daemon.run()


def test_the_loop_asks_gamdl_what_it_can_do_at_its_start(daemon, tool, monkeypatch):
    daemon.settings = dataclasses.replace(daemon.settings, auto_update=False)
    tool("", help_text="  --version", version="5.0")
    one_cycle(daemon, monkeypatch)
    status = daemon.status.read()
    assert [status[url]["lastError"] for url in (ROCK, JAZZ)] == [UNUSABLE_GAMDL] * 2


def test_what_a_cut_off_run_left_is_cleared(daemon, tool, monkeypatch, tmp_path: Path):
    daemon.settings = dataclasses.replace(daemon.settings, auto_update=False)
    left = tmp_path / "music" / ".gamdl-staging" / "old"
    left.mkdir(parents=True)
    tool(replay("404"))
    one_cycle(daemon, monkeypatch)
    assert not left.exists()


def test_a_request_for_a_playlist_that_is_not_listed_starts_no_cycle(daemon, monkeypatch):
    daemon.settings = dataclasses.replace(daemon.settings, auto_update=False)
    cycles: list[list[str]] = []
    monkeypatch.setattr(
        daemon, "_cycle_and_rescan", lambda _settings, _all, targets: cycles.append(targets)
    )
    daemon._requested_urls = {"https://music.apple.com/us/playlist/gone/pl.u-CCCCCC333333"}
    one_cycle(daemon, monkeypatch)
    assert cycles == []


def test_the_health_record_says_how_long_nothing_happened(daemon, monkeypatch):
    monkeypatch.setattr(module, "HEARTBEAT_INTERVAL", 0.05)
    daemon._active_at = time.monotonic() - 100
    thread = threading.Thread(target=daemon._heartbeat_loop, daemon=True)
    thread.start()
    time.sleep(0.4)
    daemon.stop_event.set()
    thread.join()
    record = json.loads(daemon.paths.heartbeat.read_text(encoding="utf-8"))
    assert 99 < record["stalledFor"] < 110


@pytest.mark.parametrize("rolled_back", [True, False])
def test_the_options_are_read_again_after_a_rollback_or_a_repair(
    daemon, tool, monkeypatch, rolled_back: bool
):
    # Neither changes the version, and gamdl was replaced all the same.
    tool("", help_text="--cookies-path")
    daemon.caps = probe_capabilities()
    if rolled_back:
        daemon.caps = dataclasses.replace(daemon.caps, flags=frozenset(REQUIRED_FLAGS))

    def run(_self, **_options) -> UpdateOutcome:
        tool("")
        return UpdateOutcome("3.9.1", "3.9.1", gamdl_rolled_back=rolled_back)

    monkeypatch.setattr(updater.Updater, "run", run)
    monkeypatch.setattr(updater.Updater, "due", lambda *_: True)
    monkeypatch.setattr(module, "apply_compat_patches", lambda: None)
    before = daemon.caps
    daemon._maybe_update(daemon.settings)
    assert daemon.caps is not before
    assert daemon.caps.usable


def test_an_update_that_raises_still_has_its_gamdl_read_again(daemon, tool, monkeypatch):
    tool("", help_text="--cookies-path")
    daemon.caps = probe_capabilities()

    def run(_self, **_options) -> UpdateOutcome:
        tool("")
        raise RuntimeError("no answer")

    monkeypatch.setattr(updater.Updater, "run", run)
    monkeypatch.setattr(module, "apply_compat_patches", lambda: None)
    with pytest.raises(RuntimeError):
        daemon._maybe_update(daemon.settings)
    assert daemon.caps.usable


@pytest.mark.parametrize(
    "body", ["[]", "null", '{"assets": null}', '{"assets": [null, {"browser_download_url": null}]}']
)
def test_an_odd_answer_about_releases_is_no_update(tmp_path: Path, monkeypatch, body: str):
    monkeypatch.setattr(
        updater.urllib.request, "urlopen", lambda *_, **__: io.BytesIO(body.encode())
    )
    subject = Updater(nm3u8dlre_path=tmp_path / "n", state_path=tmp_path / "state.json")
    assert subject._latest_nm3u8dlre_url() == ""


def test_an_answer_that_is_cut_off_is_no_update(tmp_path: Path, monkeypatch):
    def cut(*_, **__):
        raise http.client.IncompleteRead(b"{")

    monkeypatch.setattr(updater.urllib.request, "urlopen", cut)
    monkeypatch.setattr(Updater, "_update_gamdl", lambda _self, _outcome: None)
    subject = Updater(nm3u8dlre_path=tmp_path / "n", state_path=tmp_path / "state.json")
    subject.run(update_gamdl=True)
    # Written, so the update is not made again at every cycle.
    assert not subject.due()


def started(place: int, title: str) -> str:
    return say("INFO", f"Track {place:>3}/-  ", f'Downloading "{title}"') + "\n"


def failed(place: int, title: str) -> str:
    return started(place, title) + say(
        "ERROR", f"Track {place:>3}/-  ", f'Error downloading "{title}"'
    )


def test_songs_with_one_title_are_not_mixed_up(daemon, tool, library, tmp_path: Path):
    # Two different songs called Intro. Both failed, and later only the second.
    songs, published = library
    music = tmp_path / "music"
    intros = ["a/01 Intro.m4a", "b/01 Intro.m4a"]
    for intro in intros:
        (music / intro).parent.mkdir()
        (music / intro).write_text("x")
    published.write_text("#EXTM3U\n" + "".join(f"../{intro}\n" for intro in intros))
    both = f"{failed(1, 'Intro')}\n{failed(2, 'Intro')}\n"
    tool(both + replay("404", "", "", songs[2]).split("\n", 1)[1])
    daemon.sync_one(daemon.settings, ROCK, "Rock", "Rock")
    assert entries(published) == [*intros, songs[2]]
    tool(f"{failed(2, 'Intro')}\n" + replay("404", intros[0], "").split("\n", 1)[1])
    daemon.sync_one(daemon.settings, ROCK, "Rock", "Rock")
    assert entries(published) == intros


def test_a_file_that_is_gone_is_not_put_back(daemon, tool, library, tmp_path: Path):
    songs, published = library
    (tmp_path / "music" / songs[2]).unlink()
    tool(replay("refused_after_two", *songs[:2]))
    outcome = daemon.sync_one(daemon.settings, ROCK, "Rock", "Rock")
    assert entries(published) == [*songs[:2], *songs[3:]]
    assert (outcome.status, outcome.total, outcome.available) == ("partial", 5, 4)


def test_a_playlist_of_tracks_apple_does_not_offer(daemon, tool):
    skip = say("WARNING", "Track   1/-  ", 'Skipping "Song": Media is not streamable: 1')
    tool(started(1, "Song") + skip)
    outcome = daemon.sync_one(daemon.settings, ROCK, "Rock", "Rock")
    assert (outcome.status, outcome.missing, outcome.error) == ("partial", 1, "")


def test_a_track_that_is_not_found_is_not_the_playlist(daemon, tool, library):
    tool(
        started(1, "Song 1")
        + "print('Traceback (most recent call last):\\n  File \"x\", line 1')\n"
        + "print('GamdlApiResponseError: Error fetching webplayback data (Status code: 404)')\n"
        + say("ERROR", "Track   1/-  ", 'Error downloading "Song 1"')
    )
    outcome = daemon.sync_one(daemon.settings, ROCK, "Rock", "Rock")
    assert outcome.error == "1 of 1 track failed. The activity log says why."


def test_a_title_is_not_read_as_a_reason():
    report = RunReport()
    report.feed('[ERROR    12:00:00] [Track   1/-  ] Error downloading "Status Code 401"')
    assert "stopped with an error" in _explain(report, Settings(), GamdlResult(1, []))


def test_a_long_answer_is_not_put_in_the_log_whole():
    report = RunReport()
    for line in ("Traceback (most recent call last):", '  File "x", line 1', "E: " + "x" * 9000):
        assert report.feed(line) == []
    shown = report.feed('[ERROR    12:00:00] [Track   1/-  ] Error downloading "Song"')
    assert len(shown) == 1
    assert len(shown[0]) < 400


def test_a_run_ended_with_the_container_does_not_count_as_a_download(tmp_path: Path):
    store = StatusStore(tmp_path / "status.json")
    store.mark_finished(ROCK, "idle")
    assert "lastDownloaded" not in store.read()[ROCK]
    store.mark_finished(ROCK, "complete")
    assert "lastDownloaded" in store.read()[ROCK]


def replay_moved(name: str) -> str:
    """The same, after a change of the folder pattern: each line names a new file."""
    return replay(name, *(f"new/Song {number}.m4a" for number in range(1, 6)))


@pytest.mark.parametrize("name", ["refused_all", "tool_failed", "no_tool"])
def test_a_line_for_a_file_that_never_came_is_not_a_track(daemon, tool, library, name: str):
    # gamdl writes the line first and downloads after that.
    songs, published = library
    tool(replay_moved(name))
    outcome = daemon.sync_one(daemon.settings, ROCK, "Rock", "Rock")
    assert (outcome.status, outcome.available) == ("failed", 5)
    assert entries(published) == songs


def test_a_track_that_came_replaces_the_old_file(daemon, tool, library, tmp_path: Path):
    songs, published = library
    (tmp_path / "music" / "new").mkdir()
    for number in (1, 2):
        (tmp_path / "music" / "new" / f"Song {number}.m4a").write_text("x")
    tool(replay_moved("refused_after_two"))
    daemon.sync_one(daemon.settings, ROCK, "Rock", "Rock")
    assert entries(published) == ["new/Song 1.m4a", "new/Song 2.m4a", *songs[2:]]


def test_a_track_with_an_edited_title_keeps_its_place(daemon, tool, library, monkeypatch):
    songs, published = library
    monkeypatch.setattr(
        "gamdl_sync.m3u._tags_for", lambda path, _cache: (1, f"{path.stem[3:]} (Remastered)", "")
    )
    tool(replay("refused_after_two", *songs[:2]))
    daemon.sync_one(daemon.settings, ROCK, "Rock", "Rock")
    assert entries(published) == songs


def test_a_run_stopped_early_leaves_a_longer_file(daemon, tool, library, caplog):
    songs, published = library
    tool(replay("ok", *songs[:2]).replace("sys.exit(0)", "time.sleep(30)"))
    threading.Timer(1, daemon.stop_event.set).start()
    with caplog.at_level("INFO"):
        outcome = daemon.sync_one(daemon.settings, ROCK, "Rock", "Rock")
    assert (outcome.status, outcome.error, outcome.available) == ("idle", "", 5)
    # It goes on at the next start, so it is not an error in the log either.
    assert not [text for text in caplog.messages if "| Error: " in text]
    assert entries(published) == songs


@pytest.fixture
def renamed(daemon, library):
    """The published playlist, which is called Rock 2 from now on."""
    songs, published = library
    daemon.names.set_name(ROCK, "Rock 2")
    daemon.status.mark_finished(ROCK, "complete", playlist_file=str(published))
    return songs, published, published.with_name("Rock 2.m3u8")


@pytest.mark.parametrize("name", ["401", "offline", "refused_after_two", "refused_all"])
def test_a_rename_and_a_failure_together_lose_nothing(daemon, tool, renamed, name: str):
    songs, published, target = renamed
    tool(replay(name, *(songs[:2] if name == "refused_after_two" else ())))
    daemon._run_cycle(daemon.settings, [ROCK])
    assert entries(target) == songs
    assert "#PLAYLIST:Rock 2" in target.read_text(encoding="utf-8")
    assert not published.exists()
    assert not (published.parent / ".trash").exists()
    status = daemon.status.read()[ROCK]
    assert (status["playlistFile"], status["songCount"]) == (str(target), 5)


def test_a_renamed_playlist_that_is_not_checked_keeps_its_file(daemon, tool, renamed):
    songs, _, target = renamed
    tool(replay("ok"))
    daemon._run_cycle(daemon.settings, [ROCK, JAZZ], [JAZZ])
    assert entries(target) == songs


def test_a_rename_that_is_refused_keeps_the_old_file(daemon, tool, renamed, monkeypatch):
    songs, published, _ = renamed

    def refuse(*_args, **_options):
        raise OSError(28, "No space left on device")

    monkeypatch.setattr(module, "atomic_write_text", refuse)
    tool(replay("404"))
    daemon._run_cycle(daemon.settings, [ROCK])
    assert entries(published) == songs


def test_two_playlists_can_swap_names(daemon, tool, library):
    songs, published = library
    other = published.with_name("Jazz.m3u8")
    other.write_text(f"#EXTM3U\n../{songs[0]}\n")
    for url, name, path in ((ROCK, "Jazz", published), (JAZZ, "Rock", other)):
        daemon.names.set_name(url, name)
        daemon.status.mark_finished(url, "complete", playlist_file=str(path))
    tool(replay("401"))
    daemon._run_cycle(daemon.settings, [ROCK, JAZZ])
    assert (entries(published), entries(other)) == (songs[:1], songs)


def test_a_file_in_the_way_of_a_rename_goes_to_the_trash(daemon, tool, renamed):
    songs, _, target = renamed
    target.write_text("#EXTM3U\n../kept by hand.m4a\n")
    tool(replay("401"))
    daemon._run_cycle(daemon.settings, [ROCK])
    assert entries(target) == songs
    assert entries(target.parent / ".trash" / target.name) == ["kept by hand.m4a"]


def test_a_new_playlist_folder_gets_the_published_playlists(daemon, tool, renamed, tmp_path: Path):
    songs, published, _ = renamed
    folder = tmp_path / "elsewhere"
    settings = dataclasses.replace(daemon.settings, playlist_m3u_dir=str(folder))
    tool(replay("401"))
    daemon._run_cycle(settings, [ROCK])
    assert read_entries(folder / "Rock 2.m3u8") == [f"../music/{song}" for song in songs]
    # What is in the old folder is not touched.
    assert published.exists()


@pytest.mark.parametrize(
    ("raised", "expected"),
    [
        ("OSError: [Errno 28] No space left on device: '/data/music/x.m4a'", DISK_FULL),
        ("PermissionError: [Errno 13] Permission denied: '/data/music/x.m4a'", NOT_ALLOWED),
        ("OSError: [Errno 30] Read-only file system: '/data/music'", NOT_ALLOWED),
        ("PermissionError: [Errno 13] Permission denied: '/usr/local/bin/N_m3u8DL-RE'", NO_TOOL),
    ],
)
def test_a_reason_at_the_machine_is_named(daemon, tool, library, raised: str, expected: str):
    tool(
        started(1, "Song 1")
        + "print('Traceback (most recent call last):\\n  File \"x\", line 1')\n"
        + f"print({raised!r})\n"
        + say("ERROR", "Track   1/-  ", 'Error downloading "Song 1"')
    )
    outcome = daemon.sync_one(daemon.settings, ROCK, "Rock", "Rock")
    assert outcome.error == f"1 of 1 track failed. {expected}"


@pytest.mark.parametrize(
    "reason",
    [
        "Media is not streamable: 1",
        "Requested format is not available: 1 (codec: alac)",
        "Decryption is not available: 1",
    ],
)
def test_each_way_apple_does_not_offer_a_track(daemon, tool, reason: str):
    skip = say("WARNING", "Track   1/-  ", f'Skipping "Song": {reason}')
    tool(started(1, "Song") + skip)
    outcome = daemon.sync_one(daemon.settings, ROCK, "Rock", "Rock")
    assert (outcome.status, outcome.missing) == ("partial", 1)


def test_the_reason_can_be_that_of_the_last_track(daemon, tool, library):
    # gamdl ended without a word of its own after a track that failed.
    tool(replay("refused_all", code=1))
    outcome = daemon.sync_one(daemon.settings, ROCK, "Rock", "Rock")
    assert "refused the request (403)" in outcome.error


def test_the_log_has_the_exception_that_ended_gamdl(daemon, tool, library, caplog):
    tool(replay("not_signed_in", code=1))
    with caplog.at_level("INFO"):
        daemon.sync_one(daemon.settings, ROCK, "Rock", "Rock")
    assert any('"media-user-token" cookie not found' in r.getMessage() for r in caplog.records)


def test_only_a_failed_playlist_has_a_time_of_failure(tmp_path: Path):
    store = StatusStore(tmp_path / "status.json")
    store.mark_finished(ROCK, "partial")
    assert "failedAt" not in store.read()[ROCK]


@pytest.mark.parametrize(
    "error", [EOFError("ended early"), zlib.error("bad data"), http.client.IncompleteRead(b"x")]
)
def test_a_cut_off_archive_is_an_update_that_failed(tmp_path: Path, monkeypatch, error):
    def cut(*_args):
        raise error

    monkeypatch.setattr(updater, "_download", lambda *_: None)
    monkeypatch.setattr(updater, "_safe_extract", cut)
    monkeypatch.setattr(Updater, "_latest_nm3u8dlre_url", lambda _self: "https://example.test/x")
    monkeypatch.setattr(Updater, "_update_gamdl", lambda _self, _outcome: None)
    subject = Updater(nm3u8dlre_path=tmp_path / "n", state_path=tmp_path / "state.json")
    assert "download failed" in subject.run(update_gamdl=True).errors[0]
    assert not subject.due()


def test_a_file_that_lists_all_tracks_keeps_the_line_of_a_failed_one(daemon, tool):
    settings = dataclasses.replace(daemon.settings, prune_playlist_entries=False)
    tool(replay_moved("refused_all"))
    outcome = daemon.sync_one(settings, ROCK, "Rock", "Rock")
    assert (outcome.status, outcome.available) == ("failed", 0)
    assert len(entries(Path(outcome.playlist_file))) == 5


def test_a_renamed_file_is_known_by_its_title_tag(daemon, tool, library, monkeypatch):
    songs, published = library
    for number, song in enumerate(songs, 1):
        (published.parent.parent / song).rename(published.parent.parent / f"{number}.m4a")
    names = [f"{number}.m4a" for number in range(1, 6)]
    published.write_text("#EXTM3U\n" + "".join(f"../{name}\n" for name in names))
    monkeypatch.setattr(
        "gamdl_sync.m3u._tags_for", lambda path, _cache: (1, f"Song {path.stem}", "")
    )
    tool(replay("refused_after_two", *names[:2]))
    daemon.sync_one(daemon.settings, ROCK, "Rock", "Rock")
    assert entries(published) == names


def test_a_playlist_without_tracks_and_one_without_a_file(daemon, tool):
    tool("print('[INFO     12:00:00] Finished with 0 error(s)')")
    outcome = daemon.sync_one(daemon.settings, ROCK, "Rock", "Rock")
    assert (outcome.status, outcome.error) == ("failed", "Apple lists no tracks in this playlist.")
    tool(replay("ok"))
    outcome = daemon.sync_one(daemon.settings, ROCK, "Rock", "Rock")
    assert outcome.status == "failed"
    assert "no playlist file was written" in outcome.error


def test_atmos_does_not_fall_back_to_what_apple_refuses():
    # gamdl takes the first quality that is listed, and lossless is listed.
    assert "alac" not in SONG_CODEC_PRIORITIES["atmos"].split(",")


# --------------------------------------------------------------------------- #
# A folder or a file that cannot be used
# --------------------------------------------------------------------------- #


@pytest.mark.parametrize(
    ("code", "expected"), [(13, NOT_ALLOWED), (30, NOT_ALLOWED), (28, DISK_FULL), (122, DISK_FULL)]
)
@pytest.mark.parametrize("folder", ["playlists", module.STAGING_DIRNAME])
def test_a_folder_that_cannot_be_made_is_said_at_the_playlist(
    daemon, tool, tmp_path: Path, monkeypatch, folder: str, code: int, expected: str
):
    daemon.status.mark_finished(JAZZ, "complete", song_count=5)
    make = Path.mkdir

    def refuse(self, *args, **options):
        if folder in self.parts:
            raise OSError(code, os.strerror(code), str(self))
        return make(self, *args, **options)

    settings = dataclasses.replace(
        daemon.settings, playlist_m3u_dir=str(tmp_path / "music" / "playlists")
    )
    tool(replay("ok"))
    if folder != "playlists":
        Path(settings.playlist_m3u_dir).mkdir(parents=True)
    monkeypatch.setattr(Path, "mkdir", refuse)
    daemon._cycle_and_rescan(settings, [ROCK, JAZZ], [ROCK, JAZZ])
    status = daemon.status.read()
    assert [(status[url]["status"], status[url]["lastError"]) for url in (ROCK, JAZZ)] == [
        ("failed", expected)
    ] * 2


@pytest.fixture
def jazz(daemon, library):
    """A second playlist beside the first, with one track."""
    songs, published = library
    other = published.with_name("Jazz.m3u8")
    other.write_text(f"#EXTM3U\n../{songs[0]}\n")
    daemon.names.set_name(JAZZ, "Jazz")
    daemon.status.mark_finished(JAZZ, "complete", playlist_file=str(other))
    return other


def test_one_rename_that_fails_leaves_the_other_playlists_alone(
    daemon, tool, renamed, jazz, monkeypatch
):
    songs, published, target = renamed
    read = Path.read_text

    def refuse(self, *args, **options):
        if self == published:
            raise OSError(5, "Input/output error")
        return read(self, *args, **options)

    monkeypatch.setattr(Path, "read_text", refuse)
    tool(replay("ok", songs[0]))
    daemon._run_cycle(daemon.settings, [ROCK, JAZZ])
    status = daemon.status.read()
    assert (status[ROCK]["status"], status[JAZZ]["status"]) == ("failed", "complete")
    assert status[ROCK]["lastError"]
    # Not written as an empty file, not moved to the trash, and still known.
    monkeypatch.setattr(Path, "read_text", read)
    assert entries(published) == songs
    assert not target.exists()
    assert status[ROCK]["playlistFile"] == str(published)


def test_a_name_too_long_for_the_disk_is_a_track_that_is_not_there(daemon, tool, renamed):
    songs, published, target = renamed
    with published.open("a", encoding="utf-8") as file:
        file.write(f"../{'x' * 300}.m4a\n")
    tool(replay("401"))
    daemon._run_cycle(daemon.settings, [ROCK])
    assert entries(target)[:5] == songs


def test_a_track_that_cannot_be_looked_up_is_not_taken_for_a_missing_one(
    daemon, tool, library, monkeypatch
):
    songs, published = library
    stat = Path.stat

    def refuse(self, **options):
        if self.name == Path(songs[2]).name:
            raise PermissionError(13, "Permission denied")
        return stat(self, **options)

    daemon.names.set_name(ROCK, "Rock")
    daemon.status.mark_finished(ROCK, "complete", song_count=5, available_count=5)
    monkeypatch.setattr(Path, "stat", refuse)
    tool(replay("ok", *songs))
    daemon._run_cycle(daemon.settings, [ROCK])
    status = daemon.status.read()[ROCK]
    assert (status["status"], status["lastError"]) == ("failed", NOT_ALLOWED)
    assert (status["songCount"], status["availableCount"]) == (5, 5)
    assert entries(published) == songs


def test_a_swap_that_fails_halfway_changes_nothing(daemon, tool, library, jazz, monkeypatch):
    songs, published = library
    daemon.status.mark_finished(ROCK, "complete", playlist_file=str(published))
    daemon.names.set_name(ROCK, "Jazz")
    daemon.names.set_name(JAZZ, "Rock")
    write = module.atomic_write_text

    def refuse(path, *args, **options):
        if Path(path).name.startswith(".Rock."):
            raise OSError(28, "No space left on device")
        return write(path, *args, **options)

    monkeypatch.setattr(module, "atomic_write_text", refuse)
    tool(replay("ok", *songs))
    daemon._run_cycle(daemon.settings, [ROCK, JAZZ])
    assert (entries(published), entries(jazz)) == (songs, songs[:1])
    status = daemon.status.read()
    assert (status[ROCK]["lastError"], status[JAZZ]["lastError"]) == (
        NAME_IN_USE.format("Rock"),
        DISK_FULL,
    )
    assert [path.name for path in published.parent.iterdir() if path.name.endswith(".new")] == []


def test_a_swap_leaves_nothing_in_the_trash(daemon, tool, library, jazz):
    songs, published = library
    daemon.status.mark_finished(ROCK, "complete", playlist_file=str(published))
    daemon.names.set_name(ROCK, "Jazz")
    daemon.names.set_name(JAZZ, "Rock")
    tool(replay("401"))
    daemon._run_cycle(daemon.settings, [ROCK, JAZZ])
    assert (entries(published), entries(jazz)) == (songs[:1], songs)
    assert not (published.parent / ".trash").exists()


def test_a_published_file_that_is_gone_empties_nothing(daemon, tool, renamed):
    songs, published, target = renamed
    target.write_text("#EXTM3U\n../" + "\n../".join(songs) + "\n")
    published.unlink()
    tool(replay("401"))
    daemon._run_cycle(daemon.settings, [ROCK])
    assert entries(target) == songs
    assert "401" in daemon.status.read()[ROCK]["lastError"]


def test_a_playlist_that_kept_its_name_is_not_written_again(daemon, tool, library):
    _, published = library
    daemon.names.set_name(ROCK, "Rock")
    daemon.status.mark_finished(ROCK, "complete", playlist_file=str(published))
    before = (published.stat().st_ino, published.stat().st_mtime_ns)
    tool(replay("401"))
    daemon._run_cycle(daemon.settings, [ROCK])
    assert (published.stat().st_ino, published.stat().st_mtime_ns) == before


def test_a_rename_keeps_the_line_of_a_track_that_is_not_there(daemon, tool, renamed, tmp_path):
    songs, _, target = renamed
    (tmp_path / "music" / songs[2]).unlink()
    settings = dataclasses.replace(daemon.settings, prune_playlist_entries=False)
    tool(replay("401"))
    daemon._run_cycle(settings, [ROCK])
    assert entries(target) == songs


def test_a_file_in_the_trash_is_not_written_over(daemon, tool, renamed):
    _, published, target = renamed
    trash = published.parent / ".trash"
    trash.mkdir()
    (trash / target.name).write_text("the first")
    target.write_text("the second")
    tool(replay("401"))
    daemon._run_cycle(daemon.settings, [ROCK])
    assert (trash / target.name).read_text() == "the first"
    assert sorted(path.read_text() for path in trash.iterdir()) == ["the first", "the second"]


def test_a_run_cut_short_keeps_tracks_it_did_not_reach(daemon, tool, library):
    # Two published, three new ones above them, and the end after those three.
    songs, published = library
    published.write_text("#EXTM3U\n" + "".join(f"../{song}\n" for song in songs[3:]))
    tool(replay("ok", *songs[:3], code=3))
    outcome = daemon.sync_one(daemon.settings, ROCK, "Rock", "Rock")
    assert (outcome.status, outcome.available) == ("partial", 2)
    assert entries(published) == songs[3:]
    # One that has them all is taken.
    tool(replay("ok", *songs[1:], code=3))
    daemon.sync_one(daemon.settings, ROCK, "Rock", "Rock")
    assert entries(published) == songs[1:]


# --------------------------------------------------------------------------- #
# A download that was ended
# --------------------------------------------------------------------------- #


@pytest.mark.parametrize(
    ("body", "limits", "said", "logged"),
    [
        ("time.sleep(30)", {"idle_timeout": 0.5}, "stood still for 15 minutes", "no output for 15"),
        (
            "while True: print('x', flush=True); time.sleep(0.1)",
            {"overall_timeout": 0.5},
            "took longer than 6 hours",
            "longer than 6 hours",
        ),
        ("os.kill(os.getpid(), 9)", {}, "the memory was full", "ended by signal 9"),
        ("os.kill(os.getpid(), 11)", {}, "stopped with an error", "ended by signal 11"),
        (
            "print('[CRITICAL 12:00:00] Something new'); sys.exit(1)",
            {},
            "stopped with an error",
            "ended with code 1 | Something new",
        ),
        ("sys.exit(3)", {}, "stopped with an error", "ended with code 3"),
    ],
)
def test_the_end_of_a_download_is_said_and_logged(
    daemon, tool, library, monkeypatch, caplog, body: str, limits: dict, said: str, logged: str
):
    songs, published = library
    run = module.run_gamdl
    monkeypatch.setattr(
        module, "run_gamdl", lambda *a, **options: run(*a, **options, **limits, kill_grace=0.5)
    )
    tool(body)
    with caplog.at_level("INFO"):
        outcome = daemon.sync_one(daemon.settings, ROCK, "Rock", "Rock")
    assert outcome.status == "failed"
    assert said in outcome.error
    # Found by the word an agent looks for and by the name Activity filters by.
    [line] = [text for text in caplog.messages if text.startswith("gamdl | Rock | Error: ")]
    assert logged in line
    assert entries(published) == songs


def test_the_limits_are_the_ones_that_are_said():
    assert (DEFAULT_IDLE_TIMEOUT, DEFAULT_OVERALL_TIMEOUT) == (15 * 60, 6 * 3600)
    assert "15 minutes" in module._ENDED["idle"]
    assert "6 hours" in module._ENDED["limit"]


def test_a_good_download_logs_no_error(daemon, tool, library, caplog):
    songs, _ = library
    tool(replay("ok", *songs))
    with caplog.at_level("INFO"):
        daemon.sync_one(daemon.settings, ROCK, "Rock", "Rock")
    assert not [text for text in caplog.messages if "| Error: " in text]


# --------------------------------------------------------------------------- #
# One playlist that cannot be moved, beside others that can
# --------------------------------------------------------------------------- #

POP = "https://music.apple.com/us/playlist/pop/pl.u-CCCCCC333333"


@pytest.fixture
def three(daemon, library, jazz):
    """Rock, Jazz and Pop, published with five tracks, one and two."""
    songs, published = library
    pop = published.with_name("Pop.m3u8")
    pop.write_text(f"#EXTM3U\n../{songs[1]}\n../{songs[2]}\n")
    daemon.names.set_name(ROCK, "Rock")
    daemon.names.set_name(POP, "Pop")
    daemon.status.mark_finished(ROCK, "complete", playlist_file=str(published))
    daemon.status.mark_finished(POP, "complete", playlist_file=str(pop))
    return songs, published, jazz, pop


def refuse_stat(monkeypatch, *refused: Path) -> None:
    """These files cannot be looked up, as on a network folder that went away."""
    stat = os.stat

    def refuse(path, *args, **options):
        if str(path) in {str(file) for file in refused}:
            raise OSError(116, "Stale file handle", str(path))
        return stat(path, *args, **options)

    monkeypatch.setattr(os, "stat", refuse)


def test_a_file_that_cannot_be_looked_up_holds_up_its_own_playlist_only(
    daemon, tool, three, monkeypatch
):
    songs, published, jazz, _ = three
    daemon.names.set_name(ROCK, "Rock 2")
    daemon.names.set_name(JAZZ, "Jazz 2")
    tool(replay("ok", *songs))
    with monkeypatch.context() as patch:
        refuse_stat(patch, published)
        daemon._cycle_and_rescan(daemon.settings, [ROCK, JAZZ, POP], [ROCK, JAZZ, POP])
    status = daemon.status.read()
    assert [status[url]["status"] for url in (ROCK, JAZZ, POP)] == [
        "failed",
        "complete",
        "complete",
    ]
    assert entries(published) == songs
    assert jazz.with_name("Jazz 2.m3u8").exists()


def test_a_good_download_replaces_a_file_that_cannot_be_looked_up(daemon, tool, three, monkeypatch):
    songs, _, jazz, _ = three
    tool(replay("ok", *songs))
    with monkeypatch.context() as patch:
        refuse_stat(patch, jazz)
        daemon._cycle_and_rescan(daemon.settings, [ROCK, JAZZ, POP], [ROCK, JAZZ, POP])
    status = daemon.status.read()
    assert [status[url]["status"] for url in (ROCK, JAZZ, POP)] == ["complete"] * 3
    assert entries(jazz) == songs


@pytest.mark.parametrize(("name", "code"), [("refused_after_two", 0), ("ok", 3)])
def test_a_cut_short_download_keeps_a_file_that_cannot_be_read(
    daemon, tool, library, monkeypatch, name: str, code: int
):
    songs, published = library
    tool(replay(name, *songs[:2], code=code))
    daemon.names.set_name(ROCK, "Rock")
    read = Path.read_text

    def refuse(self, *args, **options):
        if self == published:
            raise OSError(5, "Input/output error")
        return read(self, *args, **options)

    with monkeypatch.context() as patch:
        patch.setattr(Path, "read_text", refuse)
        daemon._run_cycle(daemon.settings, [ROCK])
    assert daemon.status.read()[ROCK]["status"] == "failed"
    assert entries(published) == songs


def test_a_new_folder_does_not_wait_for_the_old_one(daemon, tool, renamed, tmp_path, monkeypatch):
    songs, published, _ = renamed
    folder = tmp_path / "elsewhere"
    tool(replay("ok", *songs))
    refuse_stat(monkeypatch, published)
    daemon._cycle_and_rescan(
        dataclasses.replace(daemon.settings, playlist_m3u_dir=str(folder)), [ROCK], [ROCK]
    )
    assert daemon.status.read()[ROCK]["status"] == "complete"
    assert len(read_entries(folder / "Rock 2.m3u8")) == 5


def chain(daemon) -> None:
    """Rock wants a new name, Jazz wants Rock's and Pop wants Jazz's."""
    for url, name in ((ROCK, "New"), (JAZZ, "Rock"), (POP, "Jazz")):
        daemon.names.set_name(url, name)


@pytest.mark.parametrize("order", [[ROCK, JAZZ, POP], [POP, JAZZ, ROCK]])
@pytest.mark.parametrize("place", ["trash", "replace", "read"])
def test_a_chain_of_names_stays_whole_when_its_end_is_held(
    daemon, tool, three, monkeypatch, place: str, order: list[str]
):
    songs, published, jazz, pop = three
    chain(daemon)
    new = published.with_name("New.m3u8")
    if place == "trash":
        new.write_text("#EXTM3U\n../by hand.m4a\n")
        (published.parent / ".trash").write_text("not a folder")
    elif place == "replace":
        replace = Path.replace

        def refuse(self, target):
            if Path(target) == new:
                raise OSError(5, "Input/output error")
            return replace(self, target)

        monkeypatch.setattr(Path, "replace", refuse)
    else:
        refuse_stat(monkeypatch, published)
    tool(replay("ok", *songs))
    daemon._run_cycle(daemon.settings, order, [ROCK, JAZZ])
    monkeypatch.undo()
    assert (entries(published), entries(jazz), entries(pop)) == (songs, songs[:1], songs[1:3])
    assert not list(published.parent.glob("*.new"))
    status = daemon.status.read()
    assert [status[url]["status"] for url in (ROCK, JAZZ)] == ["failed", "failed"]
    assert "still has it" not in status[ROCK]["lastError"]
    assert status[JAZZ]["lastError"] == NAME_IN_USE.format("New")
    # Not part of this cycle, but its file could not get its name either.
    assert status[POP]["lastError"] == NAME_IN_USE.format("Rock")


def test_a_chain_of_names_moves_as_one(daemon, tool, three):
    songs, published, jazz, _ = three
    chain(daemon)
    tool(replay("401"))
    daemon._run_cycle(daemon.settings, [ROCK, JAZZ, POP])
    assert entries(published.with_name("New.m3u8")) == songs
    assert (entries(published), entries(jazz)) == (songs[:1], songs[1:3])
    assert sorted(path.name for path in published.parent.iterdir()) == [
        "Jazz.m3u8",
        "New.m3u8",
        "Rock.m3u8",
    ]


@pytest.mark.parametrize("order", [[ROCK, JAZZ], [JAZZ, ROCK]])
def test_a_swap_of_names_that_stops_halfway_goes_on_in_the_next_cycle(
    daemon, tool, three, monkeypatch, order: list[str]
):
    songs, published, jazz, _ = three
    daemon.names.set_name(ROCK, "Jazz")
    daemon.names.set_name(JAZZ, "Rock")
    tool(replay("401"))
    with monkeypatch.context() as patch:
        stop_halfway(patch)
        daemon._run_cycle(daemon.settings, order)
    status = daemon.status.read()
    files = [Path(status[url]["playlistFile"]) for url in (ROCK, JAZZ)]
    assert [entries(file) for file in files] == [songs, songs[:1]]
    daemon._run_cycle(daemon.settings, order)
    assert (entries(jazz), entries(published)) == (songs, songs[:1])
    assert not list(published.parent.glob(".*.new"))


def stop_halfway(patch, after: int = 1) -> None:
    """So many files are put in place, no other."""
    replace, moved = Path.replace, []

    def refuse(self, target):
        if self.suffix == ".new":
            if len(moved) == after:
                raise OSError(5, "Input/output error")
            moved.append(target)
        return replace(self, target)

    patch.setattr(Path, "replace", refuse)


@pytest.mark.parametrize("order", [[ROCK, JAZZ], [JAZZ, ROCK]])
@pytest.mark.parametrize("then", ["again", "back"])
def test_the_only_copy_of_a_list_outlives_what_comes_after(
    daemon, tool, three, monkeypatch, order: list[str], then: str
):
    songs, published, jazz, _ = three
    daemon.names.set_name(ROCK, "Jazz")
    daemon.names.set_name(JAZZ, "Rock")
    tool(replay("401"))
    with monkeypatch.context() as patch:
        stop_halfway(patch)
        daemon._run_cycle(daemon.settings, order)
    if then == "back":
        daemon.names.set_name(ROCK, "Rock")
        daemon.names.set_name(JAZZ, "Jazz")
    else:
        with monkeypatch.context() as patch:
            stop_halfway(patch, after=0)
            daemon._run_cycle(daemon.settings, order)
    daemon._run_cycle(daemon.settings, order)
    files = (published, jazz) if then == "back" else (jazz, published)
    assert [entries(file) for file in files] == [songs, songs[:1]]
    assert not list(published.parent.glob(".*.new"))


def test_each_playlist_says_why_when_the_status_cannot_be_written(daemon, monkeypatch, caplog):
    def full(*_args, **_options):
        raise OSError(28, "No space left on device")

    monkeypatch.setattr(daemon.names, "prune", full)
    monkeypatch.setattr(daemon.status, "mark_finished", full)
    daemon._cycle_and_rescan(daemon.settings, [ROCK, POP], [ROCK, POP])
    assert len(error_lines(caplog, "No space left")) == 2


@pytest.mark.parametrize("known", [False, True])
def test_a_playlist_without_a_file_does_not_replace_one_that_was_held(
    daemon, tool, library, monkeypatch, known: bool
):
    songs, published = library
    daemon.status.mark_finished(ROCK, "complete", playlist_file=str(published))
    daemon.names.set_name(ROCK, "Rock 2")
    daemon.names.set_name(JAZZ, "Rock")
    if known:
        gone = published.with_name("Gone.m3u8")
        daemon.status.mark_finished(JAZZ, "complete", playlist_file=str(gone))
    tool(replay("ok", *songs[:2]))
    with monkeypatch.context() as patch:
        refuse_stat(patch, published)
        daemon._run_cycle(daemon.settings, [ROCK, JAZZ])
    assert entries(published) == songs
    assert daemon.status.read()[JAZZ]["lastError"] == NAME_IN_USE.format("Rock 2")


def test_a_rename_writes_the_title_and_not_the_file_name(daemon, tool, renamed):
    _, published, _ = renamed
    daemon.names.set_name(ROCK, "Rock / Pop?")
    tool(replay("401"))
    daemon._run_cycle(daemon.settings, [ROCK])
    [target] = published.parent.glob("*.m3u8")
    assert "#PLAYLIST:Rock / Pop?" in target.read_text(encoding="utf-8")


def test_a_cycle_that_ends_early_is_said_at_what_was_not_downloaded(
    daemon, tool, three, monkeypatch
):
    songs, *_ = three
    tool(replay("ok", *songs))
    guarded = daemon._sync_guarded

    def end(settings, url, *args):
        if url == JAZZ:
            raise OSError(5, "Input/output error")
        return guarded(settings, url, *args)

    monkeypatch.setattr(daemon, "_sync_guarded", end)
    daemon._cycle_and_rescan(daemon.settings, [ROCK, JAZZ, POP], [ROCK, JAZZ])
    status = daemon.status.read()
    assert [status[url]["status"] for url in (ROCK, JAZZ, POP)] == [
        "complete",
        "failed",
        "complete",
    ]
    assert "unexpected error" in status[JAZZ]["lastError"]


def test_the_temporary_folder_is_made(daemon, tool, library, tmp_path: Path):
    tool(replay("ok"))
    settings = dataclasses.replace(daemon.settings, temp_path=str(tmp_path / "new" / "temp"))
    daemon._run_cycle(settings, [ROCK])
    assert (tmp_path / "new" / "temp").is_dir()


def test_each_held_playlist_says_its_own_reason(daemon, tool, three, monkeypatch):
    _, published, jazz, _ = three
    chain(daemon)
    read = Path.read_text

    def refuse(self, *args, **options):
        if self == published:
            raise OSError(5, "Input/output error")
        if self == jazz:
            raise PermissionError(13, "Permission denied")
        return read(self, *args, **options)

    with monkeypatch.context() as patch:
        patch.setattr(Path, "read_text", refuse)
        daemon._run_cycle(daemon.settings, [ROCK, JAZZ, POP])
    status = daemon.status.read()
    assert "unexpected error" in status[ROCK]["lastError"]
    assert (status[JAZZ]["lastError"], status[POP]["lastError"]) == (
        NOT_ALLOWED,
        NAME_IN_USE.format("Rock"),
    )


def test_a_held_playlist_keeps_its_reason_when_the_cycle_ends_early(
    daemon, tool, three, monkeypatch
):
    _, published, *_ = three
    daemon.names.set_name(ROCK, "Rock 2")

    def end(*_args):
        raise PermissionError(13, "Permission denied")

    monkeypatch.setattr(daemon, "_sync_guarded", end)
    with monkeypatch.context() as patch:
        refuse_stat(patch, published)
        daemon._cycle_and_rescan(daemon.settings, [ROCK, JAZZ], [ROCK, JAZZ])
    status = daemon.status.read()
    assert "unexpected error" in status[ROCK]["lastError"]
    assert status[JAZZ]["lastError"] == NOT_ALLOWED


def test_a_file_two_playlists_share_is_not_deleted_with_the_first(daemon, tool, renamed):
    songs, published, target = renamed
    daemon.names.set_name(JAZZ, "Rock")
    daemon.status.mark_finished(JAZZ, "complete", playlist_file=str(published))
    tool(replay("401"))
    daemon._run_cycle(daemon.settings, [ROCK, JAZZ])
    assert (entries(target), entries(published)) == (songs, songs)


def test_a_folder_with_the_name_of_a_playlist_file_is_left_alone(daemon, tool, library):
    _, published = library
    folder = published.with_name("mine.m3u8")
    folder.mkdir()
    tool(replay("401"))
    daemon._run_cycle(daemon.settings, [ROCK])
    assert folder.is_dir()


def error_lines(caplog, name: str) -> list[str]:
    return [text for text in caplog.messages if name in text and "Error: " in text]


@pytest.mark.parametrize("where", ["cycle", "playlist", "rename"])
def test_an_unexpected_error_is_in_the_log_with_the_name_that_is_shown(
    daemon, tool, three, monkeypatch, caplog, where: str
):
    _, published, *_ = three
    # What is shown is the file's name, which the title can differ from.
    daemon.names.set_name(ROCK, "Rock/Pop")
    daemon.status.update(ROCK, name="Rock")

    def fail(*_args, **_options):
        raise OSError(116, "Stale\nfile handle")

    with monkeypatch.context() as patch:
        if where == "cycle":
            patch.setattr(daemon.names, "prune", fail)
        elif where == "playlist":
            patch.setattr(daemon, "sync_one", fail)
        else:
            daemon.names.set_name(ROCK, "Hits")
            refuse_stat(patch, published)
        daemon._cycle_and_rescan(daemon.settings, [ROCK], [ROCK])
    shown = daemon.status.read()[ROCK]
    assert "unexpected error" in shown["lastError"]
    assert shown["name"] == {"cycle": "Rock", "playlist": "Rock／Pop", "rename": "Hits"}[where]
    assert ("durationSeconds" in shown) == (where == "playlist")
    [line] = error_lines(caplog, f"{shown['name']} | ")
    assert "Stale file handle" in line


def test_a_playlist_never_downloaded_is_named_when_a_cycle_ends(daemon, monkeypatch, caplog):
    monkeypatch.setattr(daemon.names, "prune", lambda _urls: 1 / 0)
    daemon._cycle_and_rescan(daemon.settings, [POP], [POP])
    assert "pop | Error: ZeroDivisionError: division by zero" in error_lines(caplog, "pop")[0]


def test_a_good_run_leaves_no_line_with_the_word_error(daemon, tool, library, caplog):
    songs, _ = library
    tool(replay("ok", *songs))
    with caplog.at_level("INFO"):
        daemon._run_cycle(daemon.settings, [ROCK])
    assert caplog.messages and not [text for text in caplog.messages if "error" in text.lower()]


def test_a_file_that_cannot_be_looked_up_keeps_its_name(daemon, monkeypatch, library):
    _, published = library
    refuse_stat(monkeypatch, published)
    assert module._takes_a_name(published)


@pytest.mark.parametrize(
    ("output", "code", "reason"),
    [
        ("401", 0, "Status code: 401"),
        ("refused_after_two", 0, "Status code: 403"),
        ("no_subscription", 0, "No active Apple Music subscription"),
        ("ok", 3, "Error: the download stopped"),
    ],
)
def test_the_reason_is_in_the_log_at_every_level(
    daemon, tool, library, caplog, output: str, code: int, reason: str
):
    songs, _ = library
    tool(replay(output, *songs[:2], code=code))
    daemon.sync_one(daemon.settings, ROCK, "Rock", "Rock")
    errors = [record.message for record in caplog.records if record.levelname == "ERROR"]
    assert errors and all(text.startswith("gamdl | Rock | ") for text in errors)
    assert reason in "".join(errors)


def test_a_check_of_one_playlist_marks_the_one_that_is_in_its_way(
    daemon, tool, three, monkeypatch, caplog
):
    _, _, jazz, _ = three
    daemon.names.set_name(ROCK, "Jazz")
    daemon.names.set_name(JAZZ, "Jazz 2")
    with monkeypatch.context() as patch:
        refuse_stat(patch, jazz)
        daemon._run_cycle(daemon.settings, [ROCK, JAZZ, POP], [ROCK])
    status = daemon.status.read()
    assert status[ROCK]["lastError"] == NAME_IN_USE.format("Jazz 2")
    assert "Jazz | Error: the file of “Jazz 2” still has it" in caplog.messages
    assert (status[JAZZ]["name"], status[JAZZ]["status"]) == ("Jazz 2", "failed")
    assert status[POP]["status"] == "complete"


def test_a_playlist_that_waited_for_a_name_is_not_failed_once_it_has_it(
    daemon, tool, three, monkeypatch
):
    _, rock, jazz, _ = three
    everything = [ROCK, JAZZ, POP]
    daemon._run_cycle(daemon.settings, everything)
    daemon.names.set_name(ROCK, "Jazz")
    daemon.names.set_name(JAZZ, "Jazz 2")
    with monkeypatch.context() as patch:
        refuse_stat(patch, jazz)
        daemon._run_cycle(daemon.settings, everything)
        # Still in its way: the reason stays.
        daemon._run_cycle(daemon.settings, everything, [POP])
        assert daemon.status.read()[ROCK]["lastError"] == NAME_IN_USE.format("Jazz 2")
    # The one that was in the way is checked, as the message says.
    daemon._run_cycle(daemon.settings, everything, [JAZZ])
    status = daemon.status.read()
    assert (status[ROCK]["status"], status[ROCK]["lastError"]) == ("complete", "")
    assert Path(status[ROCK]["playlistFile"]) == jazz and not rock.exists()


@pytest.mark.parametrize(
    ("entry", "state"),
    [
        ({"playlistFile": "/m/a.m3u8", "missingCount": 2}, "partial"),
        ({"playlistFile": "/m/a.m3u8", "missingCount": 0}, "complete"),
        ({}, "idle"),
    ],
)
def test_what_a_playlist_is_after_it_waited(daemon, entry, state):
    daemon.status.update(ROCK, status="failed", lastError=NAME_IN_USE.format("x"), **entry)
    daemon.status.update(JAZZ, status="failed", lastError="The disk is full.")
    daemon._forget_solved([ROCK, JAZZ, POP])
    status = daemon.status.read()
    # One that is being downloaded again is not touched.
    daemon.status.update(ROCK, status="running", lastError=NAME_IN_USE.format("x"))
    daemon._forget_solved([ROCK])
    assert daemon.status.read()[ROCK]["status"] == "running"
    assert (status[ROCK]["status"], status[ROCK]["lastError"]) == (state, "")
    assert status[JAZZ]["lastError"] == "The disk is full." and POP not in status


@pytest.mark.parametrize("output", ["no_tool", "refused_after_two", "404"])
def test_the_reason_that_is_shown_is_in_the_log(daemon, tool, library, caplog, output: str):
    songs, _ = library
    tool(replay(output, *songs[:2]))
    with caplog.at_level("ERROR"):
        daemon._run_cycle(daemon.settings, [ROCK])
    shown = daemon.status.read()[ROCK]
    assert shown["lastError"]
    said = [text for text in caplog.messages if shown["name"] in text]
    assert said
    if "activity log" not in shown["lastError"]:
        assert f"{shown['name']} | Error: {shown['lastError']}" in said


def test_an_empty_playlist_is_in_the_log(daemon, tool, library, caplog):
    tool("print('[INFO     12:00:00] Finished with 0 error(s)')")
    daemon._run_cycle(daemon.settings, [ROCK])
    shown = daemon.status.read()[ROCK]
    assert (
        shown["lastError"] and f"{shown['name']} | Error: {shown['lastError']}" in caplog.messages
    )
