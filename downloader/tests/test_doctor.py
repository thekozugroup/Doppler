import os

import pytest

from gamdl_sync.__main__ import become_daemon_user, main
from gamdl_sync.doctor import _soonest_expiry


def _line(expiry: str) -> str:
    return "\t".join([".apple.com", "TRUE", "/", "TRUE", expiry, "name", "value"])


def test_soonest_expiry_skips_session_cookies_and_dates_not_in_seconds() -> None:
    odd = ["0", "nan", "inf", "1930000000000", "13376000000000000", "soon"]
    assert _soonest_expiry("\n".join(map(_line, odd))) is None
    assert _soonest_expiry("\n".join(map(_line, [*odd, "2000000000", "1900000000"]))) == 1.9e9


@pytest.fixture
def ids(monkeypatch: pytest.MonkeyPatch):
    """Records the changes of user instead of making them."""
    calls: list[tuple[str, object]] = []
    for name in ("setgroups", "setgid", "setuid"):
        monkeypatch.setattr(os, name, lambda value, name=name: calls.append((name, value)))
    monkeypatch.setattr(os, "getuid", lambda: 0)
    monkeypatch.setenv("HOME", "/root")
    for name in ("PUID", "PGID"):
        monkeypatch.delenv(name, raising=False)
    return calls


def test_a_command_started_as_root_runs_as_the_daemon_does(ids, monkeypatch):
    monkeypatch.setenv("PUID", "1001")
    become_daemon_user()
    # The group first: after setuid it cannot be changed any more.
    assert ids == [("setgroups", [1000]), ("setgid", 1000), ("setuid", 1001)]
    assert os.environ["HOME"] == "/"


def test_the_user_is_kept_without_puid_or_when_it_is_not_root(ids, monkeypatch):
    become_daemon_user()
    monkeypatch.setenv("PUID", "")
    become_daemon_user()
    monkeypatch.setenv("PUID", "1001")
    monkeypatch.setattr(os, "getuid", lambda: 1001)
    become_daemon_user()
    assert ids == []


def test_a_puid_that_is_no_number_is_said(ids, monkeypatch, capsys):
    monkeypatch.setenv("PUID", "me")
    become_daemon_user()
    assert ids == []
    assert "could not run as PUID me" in capsys.readouterr().err


@pytest.mark.parametrize(("command", "changes"), [("sync-now", True), ("run", False)])
def test_only_the_commands_change_user(ids, monkeypatch, tmp_path, command, changes):
    monkeypatch.setenv("PUID", "1001")
    monkeypatch.setattr("gamdl_sync.__main__.Daemon.run", lambda _self: 0)
    assert main(["--config-dir", str(tmp_path), command]) == 0
    assert bool(ids) is changes
