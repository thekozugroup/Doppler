"""Private transport for the Settings sign-in window. No network listener."""

from __future__ import annotations

import contextlib
import fcntl
import logging
import os
import select
import shutil
import socket
import stat
import struct
import subprocess
import threading
import time
from collections.abc import Iterator
from pathlib import Path

from . import account
from .gamdl_runner import gamdl_env

log = logging.getLogger(__name__)
DIRECTORY = Path("/run/doppler")
WORKER = Path(__file__).with_name("auth_worker.py")
MAX_SECONDS = 240


def _launch(channel: socket.socket, session: Path, logout: bool) -> subprocess.Popen:
    # Follow the updater's active link, without resolving the interpreter
    # symlink out of its virtual environment.
    executable = shutil.which("gamdl")
    if not executable:
        raise FileNotFoundError
    python = Path(executable).resolve(strict=True).with_name("python")
    fd = channel.fileno()
    return subprocess.Popen(
        [
            str(python),
            "-I",
            "-B",
            str(WORKER),
            str(fd),
            str(session),
            "logout" if logout else "auth",
        ],
        pass_fds=(fd,),
        stdin=subprocess.DEVNULL,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        env=gamdl_env(),
        umask=0o077,
    )


def _finish(
    process: subprocess.Popen, channel: socket.socket | None, stop: threading.Event
) -> bool:
    deadline = time.monotonic() + MAX_SECONDS
    # Linux reports a peer closing its write side even if unread bytes
    # remain. Only the isolated worker ever reads the credential frame.
    disconnected = select.poll()
    if channel is not None:
        disconnected.register(channel, select.POLLRDHUP | select.POLLHUP | select.POLLERR)
    try:
        while not stop.is_set() and time.monotonic() < deadline:
            try:
                return (
                    process.wait(timeout=0.25) == 0
                    and not stop.is_set()
                    and time.monotonic() < deadline
                    and not disconnected.poll(0)
                )
            except subprocess.TimeoutExpired:
                if disconnected.poll(0):
                    return False
        return False
    finally:
        if process.poll() is None:
            process.kill()
            process.wait()


def _handle(config: Path, channel: socket.socket, stop: threading.Event) -> bytes:
    """Only the operation byte reaches the daemon, never the credential frame."""
    channel.settimeout(3)
    peer = channel.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, 12)
    if struct.unpack("3i", peer)[1] != os.geteuid():
        return b"U"
    op = channel.recv(1)
    if op not in (b"S", b"L"):
        return b"U"
    with account.exclusive(config) as private:
        if op == b"L":
            account.set_state(config, "required")
            process = _launch(channel, private / "apple-auth.json", True)
            # Finish an explicitly confirmed local logout even if its
            # initiating window closes before the SDK removes the session.
            return b"+" if _finish(process, None, stop) else b"F"
        state = account.status(config)
        if state == "signed-in":
            return b"A"
        if state == "unavailable":
            return b"U"
        with account.pending_login(private) as candidate:
            account.set_state(config, state)
            channel.sendall(b"R")
            process = _launch(channel, candidate, False)
            if not _finish(process, channel, stop):
                return b"F"
            account.confirm(config, private, candidate)
        return b"+"


def _respond(
    config: Path, channel: socket.socket, stop: threading.Event, ready: threading.Event
) -> None:
    with channel:
        try:
            response = _handle(config, channel, stop)
        except account.AccountBusyError:
            response = b"B"
        except Exception:
            # No socket input or SDK diagnostics in Activity or container logs.
            response = b"U"
        # The account lock is already released. A client that receives our
        # reply can immediately begin the next operation.
        ready.set()
        with contextlib.suppress(OSError):
            channel.sendall(response)


def _listen(listener: socket.socket, config: Path, stop: threading.Event) -> None:
    active = None
    ready = threading.Event()
    ready.set()
    while not stop.is_set():
        try:
            channel, _ = listener.accept()
        except TimeoutError:
            continue
        except OSError:
            break
        if not ready.is_set():
            with channel, contextlib.suppress(OSError):
                channel.sendall(b"B")
            continue
        ready.clear()
        active = threading.Thread(target=_respond, args=(config, channel, stop, ready), daemon=True)
        active.start()
    if active:
        active.join(timeout=4)


@contextlib.contextmanager
def serve(config: Path, directory: Path = DIRECTORY) -> Iterator[None]:
    """Bind only inside a dedicated local volume shared with the web container."""
    if os.environ.get("DOPPLER_WEB_LOGIN") != "1":
        yield
        return
    path = directory / "auth.sock"
    with contextlib.ExitStack() as stack:
        try:
            fd = os.open(directory, os.O_DIRECTORY | os.O_NOFOLLOW | os.O_RDONLY)
            stack.callback(os.close, fd)
            if os.fstat(fd).st_uid != os.geteuid():
                raise PermissionError
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            os.fchmod(fd, 0o700)
            with contextlib.suppress(FileNotFoundError):
                if not stat.S_ISSOCK(path.lstat().st_mode):
                    raise PermissionError
                path.unlink()
            listener = stack.enter_context(socket.socket(socket.AF_UNIX, socket.SOCK_STREAM))
            listener.bind(str(path))
            path.chmod(0o600)
            listener.listen(3)
            listener.settimeout(0.5)
        except OSError:
            stack.close()
            log.warning("Browser sign-in is unavailable. Use doppler auth in a terminal.")
            yield
            return
        stop = threading.Event()
        thread = threading.Thread(target=_listen, args=(listener, config, stop), daemon=True)
        thread.start()
        try:
            yield
        finally:
            stop.set()
            thread.join(timeout=5)
            with contextlib.suppress(OSError):
                path.unlink()
