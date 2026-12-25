"""Invoking gamdl.

Two things matter here. First, every argument is rebuilt from the current
:class:`~gamdl_sync.config.Settings` on every playlist, so a setting changed in
the web UI takes effect on the next playlist rather than the next container
restart. Second, we only pass flags this build of gamdl actually advertises —
gamdl renames and moves options between releases, and a stack that dies on
``no such option`` after an auto-update is not a stack anyone can leave running.
"""

from __future__ import annotations

import codecs
import contextlib
import io
import logging
import os
import re
import select
import shutil
import signal
import subprocess
import threading
import time
from collections.abc import Callable, Iterable
from dataclasses import dataclass
from pathlib import Path
from typing import Literal

from .config import Settings
from .gamdl_output import read_summary
from .naming import escape_for_gamdl_template
from .playlists import normalize_url

log = logging.getLogger(__name__)

__all__ = [
    "GAMDL_REQUIREMENT",
    "REQUIRED_FLAGS",
    "GamdlCapabilities",
    "GamdlResult",
    "build_args",
    "probe_capabilities",
    "run_gamdl",
]

# Keep the same dependency in pyproject.toml and the Dockerfile.
GAMDL_REQUIREMENT = "gamdl[widevine]>=5,<6"

# Missing these can write to the wrong location, change a user's filenames,
# discard the session or prevent us from checking a run.
REQUIRED_FLAGS = (
    "--apple-auth-path",
    "--output-dir",
    "--temp-path",
    "--database-path",
    "--concurrent-downloads",
    "--save-playlist",
    "--playlist-folder-template",
    "--playlist-file-template",
    "--album-folder-template",
    "--compilation-folder-template",
    "--no-album-folder-template",
    "--single-disc-file-template",
    "--multi-disc-file-template",
    "--no-album-file-template",
    "--song-codec-priority",
    "--no-progress",
    "--no-tracebacks",
)
_AUTH_FLAGS = {"--apple-auth-path", "--sign-in-again", "--logout"}


#: Kill gamdl if it produces no output at all for this long. A real download
#: prints steadily; silence means a stalled connection or a wedged helper.
DEFAULT_IDLE_TIMEOUT = 900.0
#: A ceiling for one playlist, so a pathological run cannot occupy the loop
#: forever. Large playlists on slow links still fit comfortably.
DEFAULT_OVERALL_TIMEOUT = 6 * 3600.0
#: How long gamdl gets to finish after it was asked to stop, before it and its
#: helpers are killed.
KILL_GRACE = 10.0

_ANSI_RE = re.compile(r"\x1b\[[0-9;]*[A-Za-z]")


@dataclass(frozen=True)
class GamdlCapabilities:
    """Which options the installed gamdl understands."""

    flags: frozenset[str]
    version: str = ""
    #: Why gamdl could not be asked, in a few words. Empty when it answered.
    error: str = ""

    def has(self, flag: str) -> bool:
        return flag in self.flags

    @classmethod
    def permissive(cls) -> GamdlCapabilities:
        """Every known option. A stand-in until gamdl has been asked."""
        return cls(flags=frozenset(_ALL_KNOWN_FLAGS))

    @property
    def missing(self) -> list[str]:
        """The options a download cannot do without and this gamdl lacks."""
        return [flag for flag in REQUIRED_FLAGS if flag not in self.flags]

    @property
    def usable(self) -> bool:
        return not self.error and not self.missing

    @property
    def problem(self) -> str:
        """What is wrong with this gamdl, for the log. Empty when it can be used."""
        if self.usable:
            return ""
        if self.error:
            return self.error
        return f"gamdl {self.version or 'of an unknown version'} has no {', '.join(self.missing)}"


_ALL_KNOWN_FLAGS = {
    *REQUIRED_FLAGS,
    "--lyrics-file-format",
    "--no-lyrics-file",
    "--save-cover",
    "--cover-format",
    "--embedded-cover-size",
    "--file-cover-size",
    "--overwrite",
    "--truncate",
    "--language",
}


def gamdl_env(*, interactive: bool = False) -> dict[str, str]:
    """Click reads GAMDL_* automatically. Do not forward account keys or overrides."""
    allowed = (
        "PATH",
        "LANG",
        "LC_ALL",
        "LC_CTYPE",
        "TZ",
        "SSL_CERT_FILE",
        "SSL_CERT_DIR",
        "REQUESTS_CA_BUNDLE",
        "HTTP_PROXY",
        "HTTPS_PROXY",
        "NO_PROXY",
    )
    env = {key: os.environ[key] for key in allowed if key in os.environ}
    env.update(PYTHONUNBUFFERED="1", PYTHONDONTWRITEBYTECODE="1", PYTHONUTF8="1", HOME="/")
    if interactive:
        env["TERM"] = os.environ.get("TERM", "xterm")
    else:
        env.update(NO_COLOR="1", TERM="dumb", COLUMNS="1024")
    return env


def _ask(executable: str, flags: list[str], timeout: float) -> tuple[str, str]:
    """Only trust successful commands. Do not copy tool diagnostics to public logs."""
    flag = " ".join(flags)
    resolved = shutil.which(executable)
    if not resolved:
        return "", "gamdl is not installed"
    try:
        proc = subprocess.run(
            [resolved, *flags],
            env=gamdl_env(),
            stdin=subprocess.DEVNULL,
            capture_output=True,
            text=True,
            timeout=timeout,
            check=False,
        )
    except subprocess.TimeoutExpired:
        return "", f"gamdl {flag} gave no answer within {timeout:.0f} seconds"
    except (OSError, subprocess.SubprocessError, UnicodeDecodeError) as exc:
        return "", f"gamdl {flag} could not be run ({type(exc).__name__})"
    if proc.returncode != 0:
        return "", f"gamdl {flag} failed with exit code {proc.returncode}"
    return proc.stdout or "", ""


def probe_capabilities(executable: str = "gamdl", timeout: float = 60.0) -> GamdlCapabilities:
    """Ask gamdl what it supports. Cached by the caller for the process lifetime."""
    # Without --no-config even 'rip --help' may create a YAML file in $HOME.
    text, error = _ask(executable, ["--no-config", "rip", "--help"], timeout)
    flags = frozenset(re.findall(r"--[a-z0-9][a-z0-9-]*", text))
    version = "" if error else gamdl_version(executable, timeout)
    if not error and not re.fullmatch(r"5(?:\.\d+)+", version):
        error = f"Expected gamdl 5.x, found {version or 'an unknown version'}"
    if not error and set(REQUIRED_FLAGS) <= flags:
        auth, error = _ask(executable, ["--no-config", "auth", "--help"], timeout)
        if not error and _AUTH_FLAGS.difference(re.findall(r"--[a-z0-9][a-z0-9-]*", auth)):
            error = "gamdl auth lacks the required sign-in options"
        if not error:
            scan, error = _ask(executable, ["--no-config", "database", "scan", "--help"], timeout)
            if not error and "--directory" not in scan:
                error = "gamdl cannot index an existing music folder"
    caps = GamdlCapabilities(flags=flags, version=version, error=error)
    if caps.usable:
        log.info(
            "gamdl capabilities: %d options detected (%s)",
            len(flags),
            caps.version or "unknown version",
        )
    return caps


def build_args(
    settings: Settings,
    url: str,
    *,
    playlist_folder_template: str,
    playlist_file_template: str,
    caps: GamdlCapabilities,
    config_dir: Path = Path("/config"),
) -> list[str]:
    """Assemble the full gamdl argv for one playlist.

    ``playlist_folder_template`` and ``playlist_file_template`` are literal names
    (already sanitised); they are brace-escaped here because gamdl renders
    templates through ``string.Formatter`` and a literal ``{`` would raise.
    """
    args = ["--no-config", "rip"]

    def add(flag: str, *values: str) -> None:
        if caps.has(flag):
            args.append(flag)
            args.extend(values)
        else:
            log.debug("skipping %s — not supported by this gamdl build", flag)

    def add_switch(flag: str, enabled: bool) -> None:
        if enabled and caps.has(flag):
            args.append(flag)

    private = config_dir / ".gamdl"
    add("--apple-auth-path", str(private / "apple-auth.json"))
    # Keep the new index separate from any old gamdl database.
    add("--database-path", str(private / "media-v5.sqlite3"))
    add("--output-dir", settings.output_location)
    add("--temp-path", settings.temp_path)
    add("--concurrent-downloads", str(settings.concurrency))
    add_switch("--no-progress", True)
    add_switch("--no-tracebacks", True)

    add_switch("--save-playlist", True)
    add("--playlist-folder-template", escape_for_gamdl_template(playlist_folder_template))
    add("--playlist-file-template", escape_for_gamdl_template(playlist_file_template))

    add("--album-folder-template", settings.album_folder_template)
    add("--compilation-folder-template", settings.compilation_folder_template)
    add("--no-album-folder-template", settings.no_album_folder_template)
    add("--single-disc-file-template", settings.single_disc_file_template)
    add("--multi-disc-file-template", settings.multi_disc_file_template)
    add("--no-album-file-template", settings.no_album_file_template)

    add("--song-codec-priority", settings.song_codec_priority)
    add("--language", settings.language)

    if settings.download_lyrics:
        add("--lyrics-file-format", settings.lyrics_format)
    else:
        add_switch("--no-lyrics-file", True)

    add("--embedded-cover-size", str(settings.cover_size))
    if settings.save_cover:
        add_switch("--save-cover", True)
        add("--cover-format", "jpg" if settings.cover_format == "raw" else settings.cover_format)
        add("--file-cover-size", str(settings.cover_size))

    add_switch("--overwrite", settings.overwrite)
    if settings.truncate:
        add("--truncate", str(settings.truncate))

    # Old hand-edited URLs remain the keys for local status and names. The
    # CLI takes the playlist URL without track selectors or sharing metadata.
    args.append(normalize_url(url))
    return args


@dataclass
class GamdlResult:
    returncode: int
    lines: list[str]
    track_total: int = 0
    track_current: int = 0
    #: Why gamdl was ended from here. Empty when it ended by itself.
    ended_for: Literal["", "stop", "idle", "limit"] = ""

    @property
    def ok(self) -> bool:
        return self.returncode == 0


def run_gamdl(
    args: Iterable[str],
    *,
    executable: str = "gamdl",
    on_line: Callable[[str], None] | None = None,
    on_progress: Callable[[int, int], None] | None = None,
    stop_event: threading.Event | None = None,
    env: dict[str, str] | None = None,
    max_retained_lines: int = 400,
    idle_timeout: float = DEFAULT_IDLE_TIMEOUT,
    overall_timeout: float = DEFAULT_OVERALL_TIMEOUT,
    kill_grace: float = KILL_GRACE,
) -> GamdlResult:
    """Run gamdl, streaming its output.

    Output is streamed rather than buffered so the UI shows progress while a long
    playlist downloads. Only the tail is retained in memory — a 2,000-track
    playlist would otherwise accumulate megabytes of log lines per cycle.
    """
    resolved = shutil.which(executable) or executable
    argv = [resolved, *args]
    process_env = {**gamdl_env(), **(env or {})}
    retained: list[str] = []
    current = total = 0

    try:
        proc = subprocess.Popen(
            argv,
            # A scheduled run must fail promptly if sign-in is needed.
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            bufsize=0,
            # Stop the full process group on shutdown.
            start_new_session=True,
            env=process_env,
        )
    except (OSError, ValueError) as exc:
        log.error("failed to start gamdl: %s", exc)
        return GamdlResult(returncode=127, lines=[f"failed to start gamdl: {exc}"])

    def handle(raw: str) -> None:
        nonlocal current, total
        # gamdl colours its lines whatever NO_COLOR says.
        line = _ANSI_RE.sub("", raw)
        if on_line:
            on_line(line)
        retained.append(line)
        if len(retained) > max_retained_lines:
            del retained[: len(retained) - max_retained_lines]
        # Completion order can differ from playlist order. Only count outcomes.
        if line.startswith("Finished:") and (summary := read_summary(line)):
            total = summary.discovered
            current = total
            if on_progress and total:
                on_progress(current, total)
        elif re.match(r"^[✓↷] .+: (?:downloaded|overwritten|skipped|media saved)\b", line):
            current += 1
            if on_progress:
                on_progress(current, 0)

    # The output is waited for one second at a time, never read with a blocking
    # call: a child that goes quiet — a stalled connection, a hung process —
    # would hold the loop, and nothing would notice the deadlines or a stop.
    #
    # Being asked to stop is not enough either. A helper can ignore SIGTERM, and
    # one that outlives gamdl keeps the output open. So everything in the group
    # is killed after a grace period, and the output is given up on after that.
    assert proc.stdout is not None
    descriptor = proc.stdout.fileno()
    # Also ends a line at "\r", which is how progress bars are drawn.
    decoder = io.IncrementalNewlineDecoder(
        codecs.getincrementaldecoder("utf-8")(errors="replace"), translate=True
    )
    pending = ""
    reason = ""
    ended_for: Literal["", "stop", "idle", "limit"] = ""
    started = last_output = time.monotonic()
    ends_at: float | None = None
    killed = finished = False
    try:
        while True:
            readable, _, _ = select.select([descriptor], [], [], min(1.0, kill_grace))
            now = time.monotonic()
            if readable:
                chunk = os.read(descriptor, 65536)
                if not chunk:
                    break
                last_output = now
                *lines, pending = (pending + decoder.decode(chunk)).split("\n")
                pending = pending[:16384]
                for line in lines:
                    handle(line)

            if ends_at is not None:
                if now >= ends_at:
                    if killed:
                        log.warning("gamdl's output is still open after it was killed")
                        break
                    _terminate(proc, force=True)
                    killed = True
                    ends_at = now + kill_grace
                continue
            if stop_event is not None and stop_event.is_set():
                ended_for, reason = "stop", "stopped"
            elif idle_timeout and (now - last_output) > idle_timeout:
                ended_for, reason = "idle", f"no output for {int(now - last_output)}s"
            elif overall_timeout and (now - started) > overall_timeout:
                ended_for, reason = "limit", f"exceeded the {int(overall_timeout)}s limit"
            elif not readable and proc.poll() is not None:
                # gamdl has ended and something it started has not.
                ends_at = now + kill_grace
            if reason:
                _terminate(proc)
                ends_at = now + kill_grace
        if pending:
            handle(pending)
        finished = True
    finally:
        try:
            proc.wait(timeout=30 if finished else 1)
        except subprocess.TimeoutExpired:
            _terminate(proc, force=True)
            with contextlib.suppress(subprocess.TimeoutExpired):
                proc.wait(timeout=10)
        proc.stdout.close()

    if reason:
        message = f"gamdl was stopped: {reason}"
        log.warning("%s", message)
        retained.append(message)

    return GamdlResult(
        returncode=proc.returncode if proc.returncode is not None else 1,
        lines=retained,
        track_total=total,
        track_current=current,
        ended_for=ended_for,
    )


def _terminate(proc: subprocess.Popen, *, force: bool = False) -> None:
    """Signal the whole process group so helper binaries die with gamdl."""
    # start_new_session made the group's id the child's own. It is not looked up:
    # that fails once gamdl itself has ended, and its helpers would be left.
    with contextlib.suppress(OSError):
        os.killpg(proc.pid, signal.SIGKILL if force else signal.SIGTERM)


def gamdl_version(executable: str = "gamdl", timeout: float = 60.0) -> str:
    """Installed gamdl version, or an empty string if it cannot be determined."""
    text, error = _ask(executable, ["--version"], timeout)
    if error:
        return ""
    match = re.search(r"(?im)^gamdl,? version (\d+(?:\.\d+)+)\s*$", text)
    return match.group(1) if match else ""


def ensure_directories(*paths: Path | str) -> None:
    for path in paths:
        try:
            Path(path).mkdir(parents=True, exist_ok=True)
        except OSError as exc:
            log.warning("could not create %s: %s", path, exc)
