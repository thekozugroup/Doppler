"""Manage the gamdl session privately. Publish only a small status value."""

from __future__ import annotations

import fcntl
import os
import shutil
import stat
import subprocess
import sys
import tempfile
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from typing import Literal

from .gamdl_runner import gamdl_env
from .state import PRIVATE_FILE_MODE, FileLock, atomic_write_bytes, atomic_write_json, read_json

AccountState = Literal["required", "signed-in", "expired", "unavailable"]
SIGN_IN_REQUIRED = "Sign in to Apple Music again in Settings to resume downloads."
BUSY = "The downloader is busy. Wait for the current download or sign-in to finish."
UNAVAILABLE = "Doppler cannot access the private Apple session. Check the config folder owner and permissions."
STATUS_FILE = ".download-account.json"
# The downloader's private tmpfs is discarded even after a forced shutdown.
LOGIN_STAGING = Path("/dev/shm")


class AccountBusyError(Exception):
    """Another process holds the local lock. Never remove gamdl's own lock."""


def _secure(path: Path, *, directory: bool = False) -> bool:
    """Reject redirects and shared files before tightening permissions."""
    try:
        info = path.lstat()
    except FileNotFoundError:
        return False
    proper = (
        stat.S_ISDIR(info.st_mode)
        if directory
        else stat.S_ISREG(info.st_mode) and info.st_nlink == 1
    )
    if not proper or info.st_uid != os.geteuid():
        raise PermissionError(UNAVAILABLE)
    mode = 0o700 if directory else PRIVATE_FILE_MODE
    if stat.S_IMODE(info.st_mode) != mode:
        path.chmod(mode, follow_symlinks=False)
        if stat.S_IMODE(path.lstat().st_mode) != mode:
            raise PermissionError(UNAVAILABLE)
    return info.st_size > 0


def private_folder(config: Path) -> Path:
    folder = config / ".gamdl"
    folder.mkdir(mode=0o700, parents=True, exist_ok=True)
    _secure(folder, directory=True)
    for name in (
        "apple-auth.json",
        "apple-auth.json.lock",
        "auth.yml",
        "media-v5.sqlite3",
        ".doppler.lock",
    ):
        _secure(folder / name)
    # gamdl tries to import and then delete legacy SDK directories when an
    # account file is absent. This is a fresh sign-in, never a device import.
    if os.path.lexists(folder / "apple-auth"):
        raise PermissionError(UNAVAILABLE)
    return folder


@contextmanager
def _lock(path: Path) -> Iterator[None]:
    fd = os.open(path, os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, PRIVATE_FILE_MODE)
    try:
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError as exc:
            raise AccountBusyError(BUSY) from exc
        yield
    finally:
        os.close(fd)


@contextmanager
def exclusive(config: Path) -> Iterator[Path]:
    """Keep status changes, updates and rip from racing across processes.

    The library takes a second, independent lock for the lifetime of each
    gamdl process. Both locks survive atomic file replacement.
    """
    folder = private_folder(config)
    with _lock(folder / ".doppler.lock"):
        yield folder


@contextmanager
def pending_login(private: Path) -> Iterator[Path]:
    """Isolate the SDK's intermediate snapshots from the live session.

    Hold the original session lock too. The SDK itself locks the temporary
    copy, which starts with the existing device identity when available.
    """
    session = private / "apple-auth.json"
    with (
        _lock(private / "apple-auth.json.lock"),
        tempfile.TemporaryDirectory(dir=LOGIN_STAGING, prefix=".doppler-login-") as folder,
    ):
        candidate = Path(folder) / session.name
        if _secure(session):
            shutil.copy(session, candidate, follow_symlinks=False)
        yield candidate


def set_state(config: Path, state: AccountState) -> None:
    """Publish just the state to the UI and MCP, without account identifiers."""
    atomic_write_json(config / STATUS_FILE, {"state": state}, mode=PRIVATE_FILE_MODE)


def status(config: Path) -> AccountState:
    # The SDK writes a device snapshot even on a cancelled sign-in or logout.
    # Only an explicit successful auth may set the signed-in marker.
    try:
        folder = private_folder(config)
        if not _secure(folder / "apple-auth.json"):
            return "required"
        marker = config / STATUS_FILE
        if not _secure(marker):
            return "required"
        raw = read_json(marker, {})
        if isinstance(raw, dict):
            if raw.get("state") == "expired":
                return "expired"
            if raw.get("state") == "signed-in":
                return "signed-in"
    except OSError:
        return "unavailable"
    return "required"


def refresh(config: Path) -> AccountState:
    state = status(config)
    if state != "signed-in":
        set_state(config, state)
    return state


def signed_in(config: Path) -> None:
    """Keep counts and unrelated failures. Only the account pause is over."""
    set_state(config, "signed-in")
    path = config / "playlist-status.json"
    try:
        with FileLock(path, timeout=1, required=True):
            data = read_json(path)
            if not isinstance(data, dict):
                return
            changed = False
            for entry in data.values():
                if not isinstance(entry, dict) or entry.get("status") != "failed":
                    continue
                reason = entry.get("lastError")
                if isinstance(reason, str) and (
                    reason.endswith(SIGN_IN_REQUIRED) or reason in (UNAVAILABLE, BUSY)
                ):
                    entry.update(status="idle", lastError="")
                    entry.pop("failedAt", None)
                    changed = True
            if changed:
                atomic_write_json(path, data)
    except OSError:
        print("Signed in. Check the playlist status file permissions.", file=sys.stderr)


def auth_command() -> str:
    launcher = "./scripts/trial.sh" if os.environ.get("DOPPLER_TRIAL") == "1" else "docker compose"
    return f"{launcher} exec gamdl-downloader doppler auth"


def confirm(config: Path, private: Path, candidate: Path | None = None) -> None:
    """Require a successful exchange and a private, nonempty session."""
    session = private / "apple-auth.json"
    if not _secure(candidate or session):
        raise PermissionError(UNAVAILABLE)
    _secure(private / "auth.yml")
    if candidate:
        atomic_write_bytes(session, candidate.read_bytes())
    signed_in(config)


def authenticate(config: Path, *, logout: bool = False) -> int:
    """Run upstream's masked prompts on the owner's TTY, outside daemon logs."""
    if not logout and not (sys.stdin.isatty() and sys.stdout.isatty()):
        print(
            f"Use an interactive terminal. Run {auth_command()} without -T.",
            file=sys.stderr,
        )
        return 1
    try:
        with exclusive(config) as private:
            # Unlike rip, gamdl auth requires a YAML settings file. It saves
            # only the selected account path. Keep it in the private directory.
            args = (
                ["--no-config", "auth", "--logout"]
                if logout
                else ["--config", str(private / "auth.yml"), "auth", "--sign-in-again"]
            )
            session = private / "apple-auth.json"
            set_state(config, "required")
            previous = os.umask(0o077)
            try:
                result = subprocess.run(
                    ["gamdl", *args, "--apple-auth-path", str(session)],
                    env=gamdl_env(interactive=True),
                    check=False,
                )
            finally:
                os.umask(previous)
            if result.returncode:
                print(SIGN_IN_REQUIRED, file=sys.stderr)
                return 1
            if not logout:
                confirm(config, private)
            return 0
    except AccountBusyError:
        print(BUSY, file=sys.stderr)
    except OSError:
        print(UNAVAILABLE, file=sys.stderr)
    except KeyboardInterrupt:
        print("Sign-in cancelled.", file=sys.stderr)
    return 1
