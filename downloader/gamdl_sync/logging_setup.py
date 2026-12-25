"""Logging configuration.

Output goes two places: stdout, so ``docker logs`` still works the way people
expect, and a rotating file under ``/config/logs`` that the web UI reads. The
file is what removed the need to mount the docker socket into the web container
just to show a log view.
"""

from __future__ import annotations

import logging
import logging.handlers
import os
import re
import stat
import sys
from pathlib import Path

__all__ = ["DEFAULT_LOG_DIR", "setup_logging"]

DEFAULT_LOG_DIR = Path("/config/logs")
_LOG_NAME = "downloader.log"
_MAX_BYTES = 4 * 1024 * 1024
_BACKUPS = 3

# ANSI escapes from gamdl's rich output would render as noise in the web UI.
_ANSI_RE = re.compile(r"\x1b\[[0-9;?]*[a-zA-Z]")

# Remove the whole record. Truncating at the first space can leak a quoted
# password, a second cookie, or the continuation of a response in a traceback.
_PRIVATE = re.compile(
    r"""\b(?:authorization|bearer|cookie|set-cookie|media-user-token|itua|myacinfo|dqsid|pltvcid|x-apple-[\w-]*token|"""
    r"""password|passcode|verification[ _-]?code|two[ _-]?factor[ _-]?(?:authentication[ _-]?)?code|one[ _-]?time[ _-]?(?:code|password)|otp|2fa|api[ _-]?key|"""
    r"""(?:access|refresh|(?:music[ _-]?)?user|developer|auth|session|id)[ _-]?token|client[ _-]?secret|private[ _-]?key|secret|token)\b["'\s:=]|"""
    r"""(?:^|[\s"'])[a-z][a-z0-9]{0,50}_[a-z0-9_]{1,80}["']?\s*[:=]|"""
    r"[a-z]{2,12}://\S|@[\w.-]{1,128}\.[a-z]{2}|\bbasic\s+\S{8}|-----BEGIN |^[a-z0-9+/=_-]{48}",
    re.I | re.M,
)


class _SanitizingFormatter(logging.Formatter):
    """Apply the same policy to stderr, stdout and the Activity log."""

    def format(self, record: logging.LogRecord) -> str:
        message = _ANSI_RE.sub("", super().format(record)).replace("\r", "")
        if len(message) > 16_384 or _PRIVATE.search(message):
            return "[private details removed]"
        return message


class _PrivateLog(logging.handlers.RotatingFileHandler):
    """Enforce owner-only permissions at creation and on each rotation."""

    def _open(self):
        path = Path(self.baseFilename)
        if path.parent.is_symlink():
            raise PermissionError("The logs folder must be a directory")
        flags = os.O_WRONLY | os.O_CREAT | os.O_APPEND | os.O_NOFOLLOW | os.O_NONBLOCK
        fd = os.open(path, flags, 0o600)
        try:
            info = os.fstat(fd)
            if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or info.st_uid != os.geteuid():
                raise PermissionError("Use a regular log owned by the downloader")
            os.fchmod(fd, 0o600)
            return os.fdopen(fd, "a", encoding="utf-8")
        except BaseException:
            os.close(fd)
            raise

    def handleError(self, record: logging.LogRecord) -> None:  # noqa: N802
        # logging's default error path echoes the unformatted record and args.
        print(
            "Could not write the downloader log. Check permissions and disk space.", file=sys.stderr
        )


def setup_logging(log_dir: Path | str | None = None, *, level: str | None = None) -> Path | None:
    """Configure the root logger. Returns the log file path, if one was created."""
    resolved_level = (level or os.environ.get("LOG_LEVEL") or "INFO").upper()
    numeric = getattr(logging, resolved_level, logging.INFO)

    logging.raiseExceptions = False
    root = logging.getLogger()
    root.setLevel(numeric)
    for handler in list(root.handlers):
        root.removeHandler(handler)

    formatter = _SanitizingFormatter(
        fmt="%(asctime)s %(levelname)-7s %(message)s",
        datefmt="%Y-%m-%d %H:%M:%S",
    )

    stream = logging.StreamHandler(sys.stdout)
    stream.setFormatter(formatter)
    root.addHandler(stream)

    directory = Path(log_dir) if log_dir is not None else DEFAULT_LOG_DIR
    try:
        directory.mkdir(parents=True, exist_ok=True)
        path = directory / _LOG_NAME
        file_handler = _PrivateLog(
            path, maxBytes=_MAX_BYTES, backupCount=_BACKUPS, encoding="utf-8"
        )
        file_handler.setFormatter(formatter)
        root.addHandler(file_handler)
        return path
    except OSError as exc:
        root.warning("file logging disabled (%s); logs remain on stdout", exc)
        return None
