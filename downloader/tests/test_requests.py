"""Requests that arrive while the daemon is busy, against the real loop and a fake gamdl."""

from __future__ import annotations

import dataclasses
import json
import os
import threading
import time
from pathlib import Path

import pytest

from gamdl_sync import account
from gamdl_sync import daemon as module
from gamdl_sync.control import CANCEL, RELOAD, SYNC_NOW, ControlChannel
from gamdl_sync.daemon import Daemon, Paths, SyncOutcome
from gamdl_sync.gamdl_runner import GamdlCapabilities

A, B, C, D = (f"https://music.apple.com/us/playlist/{n}/pl.u-{n * 6}" for n in "abcd")


class Loop:
    """`Daemon.run` in a thread. `during` maps the n-th download to what happens while it runs."""

    def __init__(self, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, urls: list[str]):
        self.config = tmp_path / "config"
        self.config.mkdir()
        self.list(urls)
        self.synced: list[tuple[int, str]] = []
        self.during: dict[int, object] = {}
        self.frequency = 3600
        (account.private_folder(self.config) / "apple-auth.json").write_text("synthetic")
        account.set_state(self.config, "signed-in")
        self.daemon = Daemon(Paths(config_dir=self.config))
        real = module.load_settings

        def load(path):
            return dataclasses.replace(
                real(path),
                output_location=str(tmp_path / "music"),
                playlist_m3u_dir=str(tmp_path / "music" / "playlists"),
                temp_path=str(tmp_path / "temp"),
                frequency=self.frequency,
                auto_update=False,
                concurrency=1,
            )

        def sync(_settings, url, name, title=""):
            self.synced.append((self.daemon.cycle, url))
            action = self.during.get(len(self.synced))
            if action:
                action()
            return SyncOutcome(status="complete", name=name)

        monkeypatch.setattr(module, "load_settings", load)
        monkeypatch.setattr(module, "CONTROL_POLL_INTERVAL", 0.02)
        monkeypatch.setattr(
            module, "probe_capabilities", lambda: GamdlCapabilities(flags=frozenset({"--x"}))
        )
        monkeypatch.setattr(module, "index_library", lambda *_: True)
        monkeypatch.setattr(module, "run_migrations", lambda _paths: None)
        monkeypatch.setattr(self.daemon, "sync_one", sync)
        monkeypatch.setattr(self.daemon, "install_signal_handlers", lambda: None)
        self.thread = threading.Thread(target=self.daemon.run, daemon=True)

    def list(self, urls: list[str]) -> None:
        (self.config / "playlists.txt").write_text("\n".join(urls) + "\n", encoding="utf-8")

    def ask(self, *urls: str) -> None:
        self.daemon.control.emit(SYNC_NOW, {"urls": list(urls)} if urls else {})

    def until(self, count: int, *, quiet: float = 0.15) -> list[tuple[int, str]]:
        """What was downloaded once `count` downloads ran, and no more in the time after."""
        deadline = time.monotonic() + 5
        while len(self.synced) < count and time.monotonic() < deadline:
            time.sleep(0.01)
        time.sleep(quiet)
        return self.synced


@pytest.fixture
def loop(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    made: list[Loop] = []

    def make(urls: list[str]) -> Loop:
        made.append(Loop(tmp_path, monkeypatch, urls))
        return made[-1]

    yield make
    for item in made:
        item.daemon.stop_event.set()
        item.daemon.wake_event.set()
        item.thread.join(5)


@pytest.mark.parametrize("name", ["settings.json", "playlists.txt"])
def test_unreadable_config_pauses_until_repaired(tmp_path, monkeypatch, name, caplog):
    run = Loop(tmp_path, monkeypatch, [A, B])
    run.daemon._requested_urls.add(A)
    path = run.config / name
    original = path.read_bytes() if path.exists() else b'{"schemaVersion": 2}'
    path.write_bytes(b"sample-private-content\xff")
    waits = []

    original_wait = run.daemon.stop_event.wait

    def wait(interval):
        if interval != module.EMPTY_RETRY_SECONDS:
            return original_wait(interval)
        waits.append(run.daemon._state)
        assert len(waits) == 1
        assert run.synced == []
        assert run.daemon._requested_urls == {A}
        assert path.read_bytes() == b"sample-private-content\xff"
        path.write_bytes(original)
        return False

    monkeypatch.setattr(run.daemon.stop_event, "wait", wait)
    monkeypatch.setattr(run.daemon, "_sleep", lambda _: run.daemon.stop_event.set())
    assert run.daemon.run() == 0
    assert waits == [name.split(".")[0] + "-unavailable"]
    assert run.synced == [(2, A)]
    assert "sample-private-content" not in caplog.text


def test_a_playlist_added_during_a_cycle_is_downloaded_right_after_it(loop):
    run = loop([A, B, C])

    def add():
        run.list([A, B, C, D])
        run.ask(D)

    run.during[1] = add
    run.thread.start()
    # The cycle goes on for the others, and D does not wait for the interval.
    assert run.until(4) == [(1, A), (1, B), (1, C), (2, D)]


def test_requests_read_one_after_the_other_are_all_done(loop):
    run = loop([A, B, C, D])
    run.during[1] = lambda: run.ask(C)
    run.during[2] = lambda: run.ask(D)
    run.thread.start()
    assert run.until(6) == [(1, A), (1, B), (1, C), (1, D), (2, C), (2, D)]


def test_a_request_during_the_last_playlist_is_done_too(loop):
    run = loop([A, B])
    run.during[2] = lambda: run.ask(A)
    run.thread.start()
    assert run.until(3) == [(1, A), (1, B), (2, A)]


@pytest.mark.parametrize("command", [SYNC_NOW, RELOAD])
def test_a_request_for_all_covers_one_for_some(loop, command):
    run = loop([A, B])

    def both():
        run.ask(B)
        run.daemon._handle_commands()
        run.daemon.control.emit(command)

    run.during[1] = both
    run.thread.start()
    assert run.until(4) == [(1, A), (1, B), (2, A), (2, B)]


def test_a_cycle_for_one_playlist_does_not_put_off_the_others(loop):
    run = loop([A, B])
    run.frequency = 1
    run.thread.start()
    run.until(2, quiet=0.4)
    run.ask(B)
    assert run.until(3, quiet=0.1) == [(1, A), (1, B), (2, B)]
    # Due one second after the first cycle, not after the one for B.
    began = time.monotonic()
    run.until(5, quiet=0)
    assert time.monotonic() - began < 0.8
    assert run.synced[3:5] == [(3, A), (3, B)]


def test_a_request_for_a_playlist_that_is_not_listed_checks_nothing(loop):
    run = loop([A, B])
    run.thread.start()
    run.until(2)
    run.ask(D)
    assert run.until(3, quiet=0.3) == [(1, A), (1, B)]


def test_a_request_can_write_the_address_in_another_way(loop):
    run = loop([A, B])
    run.thread.start()
    run.until(2)
    run.ask(B.replace("/us/", "/de/") + "?l=en")
    assert run.until(3)[2:] == [(2, B)]


def test_cancel_still_ends_the_cycle(loop):
    run = loop([A, B, C])
    run.during[1] = lambda: run.daemon.control.emit(CANCEL)
    run.thread.start()
    assert run.until(1) == [(1, A)]


def test_a_request_written_while_one_is_read_is_kept(tmp_path: Path, monkeypatch):
    channel = ControlChannel(tmp_path)
    channel.emit(SYNC_NOW, {"urls": [A]})
    real = Path.read_text

    def read_then_write(self, *args, **kwargs):
        text = real(self, *args, **kwargs)
        monkeypatch.setattr(Path, "read_text", real)
        channel.emit(SYNC_NOW, {"urls": [B]})
        return text

    monkeypatch.setattr(Path, "read_text", read_then_write)
    assert [c.urls for c in channel.poll()] == [[A]]
    assert [c.urls for c in channel.poll()] == [[B]]


def test_a_file_that_is_being_written_is_left_alone(tmp_path: Path):
    writing = tmp_path / ".sync-now.abc.tmp"
    writing.write_text("{}", encoding="utf-8")
    channel = ControlChannel(tmp_path)
    assert channel.poll() == []
    assert writing.exists()
    # Its writer stopped long ago.
    os.utime(writing, (time.time() - 3600,) * 2)
    channel.poll()
    assert not writing.exists()


def test_the_title_apple_gave_is_kept_after_a_download(loop):
    run = loop([A, B])
    (run.config / "playlist-name-cache.json").write_text(
        json.dumps({A: {"name": "AC/DC: Best?", "artwork": "x"}}), encoding="utf-8"
    )
    titles: list[str] = []
    real = run.daemon.sync_one

    def sync(settings, url, name, title=""):
        titles.append(title)
        return real(settings, url, name, title)

    run.daemon.sync_one = sync
    run.during[2] = lambda: run.ask()
    run.thread.start()
    run.until(4)
    assert titles == ["AC/DC: Best?", "b", "AC/DC: Best?", "b"]
    assert run.daemon.names.read()[A] == {"name": "AC/DC: Best?", "artwork": "x"}


def test_a_title_that_is_not_known_is_stored_as_it_reads(loop):
    run = loop([A])
    (run.config / "playlist-overrides.json").write_text(json.dumps({A: "Rock/Pop"}))
    run.thread.start()
    run.until(1)
    assert run.daemon.names.read()[A]["name"] == "Rock/Pop"


def test_a_playlist_listed_while_a_cycle_starts_is_not_missed(loop, monkeypatch):
    run = loop([A])
    real = module.load_playlist_urls
    calls: list[int] = []

    def load(path):
        urls = real(path)
        calls.append(1)
        if len(calls) == 1:
            # Listed and asked for right after the list was read.
            run.list([A, D])
            run.ask(D)
        return urls

    monkeypatch.setattr(module, "load_playlist_urls", load)
    run.thread.start()
    assert run.until(2) == [(1, A), (2, D)]


def test_an_override_does_not_replace_the_title_apple_gave(loop):
    run = loop([A])
    (run.config / "playlist-overrides.json").write_text(json.dumps({A: "Mine"}))
    (run.config / "playlist-name-cache.json").write_text(json.dumps({A: {"name": "Apple"}}))
    run.thread.start()
    run.until(1)
    # The override can be taken away again.
    assert run.daemon.names.read()[A]["name"] == "Apple"
