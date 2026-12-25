"""A local socket, a real isolated child and an offline account double."""

import asyncio
import contextlib
import fcntl
import json
import socket
import sys
import threading
import time
from types import SimpleNamespace

import pytest

from gamdl_sync import account, auth_worker, web_login

# Run the real worker entry point with only Apple's side replaced. The fake
# deliberately prints and raises sensitive inputs to test the output boundary.
STUB = r"""
import os, runpy, sys, socket, time
from unittest.mock import AsyncMock
from types import SimpleNamespace

def offline(event, _args):
    if event in {"socket.connect", "socket.getaddrinfo", "socket.sendto"}:
        raise AssertionError

sys.addaudithook(offline)

async def connect(session, *, get_credentials, get_2fa_code, sign_in_again):
    assert sign_in_again
    user, secret = await get_credentials()
    for value in (user, secret):
        assert value not in sys.argv and value not in os.environ.values()
        print(value, file=sys.stderr)
        print(value)
    if secret != "private-fixture":
        raise ValueError(secret)
    if user == "again@example.invalid":
        assert session.read_text() == '{"previous":true}'
    session.write_text('{"device":true}')
    if user in ("challenge@example.invalid", "late@example.invalid"):
        value = await get_2fa_code()
        print(value, file=sys.stderr)
        if value != "412590":
            raise ValueError(value)
        if user == "late@example.invalid":
            time.sleep(0.06)
    if user == "no-session@example.invalid":
        session.unlink()
    if user == "second@example.invalid":
        await get_credentials()
    return AsyncMock()

async def logout(session):
    if session.read_text() == '{"delay":true}':
        time.sleep(0.45)
    session.write_text('{"device":true}')

sys.modules['gamdl.api'] = SimpleNamespace(AppleMusicApi=SimpleNamespace(
    from_apple_auth=connect, logout_apple_auth=logout))
"""


@pytest.fixture
def server(tmp_path, monkeypatch):
    directory = tmp_path / "run"
    directory.mkdir()
    config = tmp_path / "cfg"
    worker = tmp_path / "stub.py"
    worker.write_text(STUB + f"\nrunpy.run_path({str(web_login.WORKER)!r},run_name='__main__')\n")
    executable = tmp_path / "gamdl"
    executable.touch()
    (tmp_path / "python").symlink_to(sys.executable)
    monkeypatch.setenv("DOPPLER_WEB_LOGIN", "1")
    stage = tmp_path / "memory"
    stage.mkdir()
    monkeypatch.setattr(account, "LOGIN_STAGING", stage)
    monkeypatch.setattr(web_login, "shutil", SimpleNamespace(which=lambda _: str(executable)))
    monkeypatch.setattr(web_login, "WORKER", worker)
    with web_login.serve(config, directory):
        yield config, directory / "auth.sock"
    assert not (directory / "auth.sock").exists()


@contextlib.contextmanager
def connect(path, op=b"S"):
    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as client:
        client.settimeout(6)
        client.connect(str(path))
        client.sendall(op)
        yield client


def send_credentials(client, name="challenge"):
    assert client.recv(1) == b"R"
    client.sendall(json.dumps([f"{name}@example.invalid", "private-fixture"]).encode() + b"\n")


def assert_private(config, caplog, capfd):
    out, err = capfd.readouterr()
    for text in [out, err, caplog.text, *(p.read_text() for p in config.rglob("*") if p.is_file())]:
        assert (
            "private-fixture" not in text and "412590" not in text and "example.invalid" not in text
        )


def released(config):
    deadline = time.monotonic() + 5
    while time.monotonic() < deadline:
        try:
            with account.exclusive(config):
                return
        except account.AccountBusyError:
            time.sleep(0.02)
    pytest.fail("account lock still held")


def test_private_two_step_exchange_and_logout(server, capfd, caplog):
    config, path = server
    assert path.is_socket() and path.stat().st_mode & 0o777 == 0o600
    assert path.parent.stat().st_mode & 0o777 == 0o700
    with connect(path) as client:
        send_credentials(client)
        assert client.recv(1) == b"2"
        assert account.status(config) == "required"
        with pytest.raises(account.AccountBusyError), account.exclusive(config):
            pytest.fail("concurrent session access")
        with connect(path) as other:
            assert other.recv(1) == b"B"
        client.sendall(b"412590\n")
        assert client.recv(1) == b"+"
    assert account.status(config) == "signed-in"
    session = config / ".gamdl" / "apple-auth.json"
    assert session.stat().st_mode & 0o777 == 0o600
    with connect(path) as client:
        assert client.recv(1) == b"A"
    with connect(path, b"L") as client:
        assert client.recv(1) == b"+"
    assert account.status(config) == "required" and session.is_file()
    assert_private(config, caplog, capfd)


@pytest.mark.parametrize(
    "name,expected", [("direct", b"+"), ("second", b"F"), ("no-session", b"U")]
)
def test_result_requires_one_verified_exchange_and_session(server, name, expected, capfd, caplog):
    config, path = server
    with connect(path) as client:
        send_credentials(client, name)
        assert client.recv(1) == expected
    assert account.status(config) == ("signed-in" if expected == b"+" else "required")
    assert_private(config, caplog, capfd)


@pytest.mark.parametrize("failure", ["bad-code", "bad-format", "cancel", "timeout"])
def test_failed_or_abandoned_challenge_leaves_no_session_grant(
    server, failure, monkeypatch, capfd, caplog
):
    config, path = server
    if failure == "timeout":
        monkeypatch.setattr(web_login, "MAX_SECONDS", 2)
    with connect(path) as client:
        send_credentials(client)
        assert client.recv(1) == b"2"
        if failure == "bad-code":
            client.sendall(b"111111\n")
        if failure == "bad-format":
            client.sendall(b"bad\n")
        if failure != "cancel":
            assert client.recv(1) == b"F"
    released(config)
    assert account.status(config) == "required"
    assert not (config / ".gamdl" / "apple-auth.json").exists()
    assert not list(account.LOGIN_STAGING.iterdir())
    assert_private(config, caplog, capfd)


def test_disconnect_after_correct_code_does_not_replace_the_existing_device(server):
    config, path = server
    private = account.private_folder(config)
    original = private / "apple-auth.json"
    original.write_text('{"previous":true}')
    account.set_state(config, "expired")
    with connect(path) as client:
        send_credentials(client, "late")
        assert client.recv(1) == b"2"
        client.sendall(b"412590\n")
    released(config)
    assert account.status(config) == "expired"
    assert original.read_text() == '{"previous":true}'
    assert not list(account.LOGIN_STAGING.iterdir())
    with connect(path) as client:
        send_credentials(client, "again")
        assert client.recv(1) == b"+"
    assert original.read_text() == '{"device":true}'
    assert account.status(config) == "signed-in"


@pytest.mark.parametrize("reason", ["stop", "disconnect", "deadline"])
def test_worker_finishing_during_cancellation_is_not_accepted(reason, monkeypatch):
    now = 10
    stop = threading.Event()
    monkeypatch.setattr(web_login, "time", SimpleNamespace(monotonic=lambda: now))
    connection, peer = socket.socketpair()

    def wait(timeout):
        nonlocal now
        if reason == "disconnect":
            peer.close()
        elif reason == "deadline":
            now += web_login.MAX_SECONDS
        else:
            stop.set()
        return 0

    with connection, peer:
        process = SimpleNamespace(wait=wait, poll=lambda: 0)
        assert not web_login._finish(process, connection, stop)


def test_existing_gamdl_lock_also_protects_web_sign_in(server):
    config, path = server
    with (account.private_folder(config) / "apple-auth.json.lock").open("wb") as handle:
        fcntl.flock(handle, fcntl.LOCK_EX)
        with connect(path) as client:
            assert client.recv(1) == b"B"
    assert account.status(config) == "required"


def test_confirmed_local_logout_completes_even_if_the_window_closes(server):
    config, path = server
    session = account.private_folder(config) / "apple-auth.json"
    session.write_text('{"delay":true}')
    account.set_state(config, "signed-in")
    with connect(path, b"L"):
        deadline = time.monotonic() + 3
        while account.status(config) != "required":
            assert time.monotonic() < deadline
            time.sleep(0.02)
    released(config)
    assert session.read_text() == '{"device":true}'
    assert account.status(config) == "required"


@pytest.mark.parametrize("invalid", ["missing", "twice", "truncated", "extra-code", "newline"])
def test_sdk_callbacks_fail_closed_on_malformed_or_repeated_requests(tmp_path, invalid):
    async def connect(path, *, get_credentials, get_2fa_code, sign_in_again):
        if invalid != "missing":
            await get_credentials()
        if invalid == "twice":
            await get_credentials()
        if invalid == "extra-code":
            await get_2fa_code()
            await get_2fa_code()
        return contextlib.nullcontext()

    async def logout(path):
        assert path.parent == tmp_path

    api = SimpleNamespace(from_apple_auth=connect, logout_apple_auth=logout)
    auth_worker.check_api(api)
    session = tmp_path / "sample"
    connection, peer = socket.socketpair()
    with connection, peer:
        value = "test\npass" if invalid == "newline" else "test"
        frame = json.dumps(["user", value]).encode()
        peer.sendall(frame if invalid == "truncated" else frame + b"\n123456\n")
        peer.shutdown(socket.SHUT_WR)
        with pytest.raises(ValueError):
            asyncio.run(auth_worker.exchange(api, connection, session, logout=False))
        asyncio.run(auth_worker.exchange(api, connection, session, logout=True))
        assert not session.exists()
    with pytest.raises(TypeError):
        auth_worker.check_api(
            SimpleNamespace(from_apple_auth=lambda: None, logout_apple_auth=logout)
        )


def test_invalid_action_and_busy_account_reject_before_credentials(server):
    config, path = server
    with connect(path, b"X") as client:
        assert client.recv(1) == b"U"
    with account.exclusive(config), connect(path) as client:
        assert client.recv(1) == b"B"


@pytest.mark.parametrize("payload", [b'{"bad":true}\n', b"null\n", b'[" ","bad"]\n', b"x" * 8200])
def test_malformed_frames_fail_closed(server, payload):
    config, path = server
    with connect(path) as client:
        assert client.recv(1) == b"R"
        client.sendall(payload)
        assert client.recv(1) == b"F"
    assert account.status(config) == "required"


def test_sign_in_socket_cannot_replace_a_file_or_a_live_listener(tmp_path, monkeypatch):
    monkeypatch.setenv("DOPPLER_WEB_LOGIN", "1")
    path = tmp_path / "auth.sock"
    path.write_text("keep")
    with web_login.serve(tmp_path, tmp_path):
        assert path.read_text() == "keep"
    path.unlink()
    with web_login.serve(tmp_path, tmp_path):
        inode = path.stat().st_ino
        with web_login.serve(tmp_path, tmp_path):
            assert path.stat().st_ino == inode
        assert path.is_socket()
    monkeypatch.delenv("DOPPLER_WEB_LOGIN")
    with web_login.serve(tmp_path, tmp_path):
        assert not path.exists()
