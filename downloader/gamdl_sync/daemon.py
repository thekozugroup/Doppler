"""The sync loop.

Everything the daemon does for one playlist happens in :meth:`Daemon.sync_one`,
and everything it does over time happens in :meth:`Daemon.run`. The loop is
deliberately boring: read settings, read playlists, sync each one, publish
status, sleep in interruptible slices while watching for control commands.

Design commitments worth stating out loud:

* No single playlist can kill the loop. Every failure is caught, recorded on the
  playlist, and stepped over.
* A stop signal is honoured within a second, not at the end of an hour-long
  sleep.
* We compute where gamdl will write instead of searching for whatever changed
  recently, so two playlists syncing concurrently cannot claim each other's file.
"""

from __future__ import annotations

import contextlib
import errno
import hashlib
import logging
import re
import shutil
import signal
import threading
import time
from collections.abc import Iterable
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from . import navidrome
from .compat import apply_compat_patches
from .config import Settings, load_settings, migrate_settings_file
from .control import CANCEL, RELOAD, SYNC_NOW, ControlChannel
from .gamdl_output import RunReport
from .gamdl_runner import GamdlCapabilities, GamdlResult, build_args, probe_capabilities, run_gamdl
from .m3u import read_entries, repair_playlist
from .migrations import run_migrations
from .naming import (
    predict_gamdl_name,
    resolve_playlist_name,
    resolve_playlist_title,
    uniquify,
)
from .playlists import canonical_key, load_playlist_urls
from .state import (
    NameCache,
    StatusStore,
    atomic_write_text,
    is_regular_file,
    read_json,
    unused_path,
    write_heartbeat,
)
from .tagcache import TagCache

log = logging.getLogger(__name__)

__all__ = ["Daemon", "Paths"]

HEARTBEAT_INTERVAL = 15.0
CONTROL_POLL_INTERVAL = 1.0
EMPTY_RETRY_SECONDS = 60

#: Where gamdl is told to write playlist files, relative to the library root.
#: Deliberately not the published playlist directory — see sync_one.
STAGING_DIRNAME = ".gamdl-staging"


@dataclass(frozen=True)
class Paths:
    """Every path the daemon touches, resolved once."""

    config_dir: Path = Path("/config")

    @property
    def settings(self) -> Path:
        return self.config_dir / "settings.json"

    @property
    def playlists(self) -> Path:
        return self.config_dir / "playlists.txt"

    @property
    def status(self) -> Path:
        return self.config_dir / "playlist-status.json"

    @property
    def name_cache(self) -> Path:
        return self.config_dir / "playlist-name-cache.json"

    @property
    def overrides(self) -> Path:
        return self.config_dir / "playlist-overrides.json"

    @property
    def control(self) -> Path:
        return self.config_dir / "control"

    @property
    def heartbeat(self) -> Path:
        return self.config_dir / ".downloader-heartbeat"

    @property
    def update_state(self) -> Path:
        return self.config_dir / ".update-state.json"

    @property
    def migrations(self) -> Path:
        return self.config_dir / ".migrations.json"

    @property
    def logs(self) -> Path:
        return self.config_dir / "logs"

    @property
    def tag_cache(self) -> Path:
        return self.config_dir / ".tag-cache.json"


@dataclass
class SyncOutcome:
    status: str
    name: str
    playlist_file: str = ""
    total: int = 0
    available: int = 0
    missing: int = 0
    error: str = ""


class Daemon:
    def __init__(self, paths: Paths | None = None) -> None:
        self.paths = paths or Paths()
        self.stop_event = threading.Event()
        self.wake_event = threading.Event()
        self.cancel_event = threading.Event()
        self.status = StatusStore(self.paths.status)
        self.names = NameCache(self.paths.name_cache)
        self.control = ControlChannel(self.paths.control)
        self.tags = TagCache(self.paths.tag_cache)
        self.caps: GamdlCapabilities = GamdlCapabilities.permissive()
        self.cycle = 0
        #: Playlists of this cycle that have no result yet.
        self._unfinished: set[str] = set()
        #: What was asked for and has not been started: these playlists, or all.
        self._requested_urls: set[str] = set()
        self._requested_all = False
        #: When every playlist is to be checked next. A cycle for some of them
        #: does not move it.
        self._full_due = 0.0
        self._last_heartbeat = 0.0
        self._state = "starting"
        self._detail = ""
        #: When the loop last did anything. See _heartbeat_loop.
        self._active_at = time.monotonic()

    # ------------------------------------------------------------------ #
    # Lifecycle
    # ------------------------------------------------------------------ #

    def install_signal_handlers(self) -> None:
        def handle(signum: int, _frame: object) -> None:
            log.info(
                "received %s — shutting down after the current step", signal.Signals(signum).name
            )
            self.stop_event.set()
            self.cancel_event.set()
            self.wake_event.set()

        for sig in (signal.SIGTERM, signal.SIGINT):
            # Not the main thread (tests); the caller handles shutdown there.
            with contextlib.suppress(ValueError, OSError):
                signal.signal(sig, handle)

    def _heartbeat_loop(self) -> None:
        """Publish liveness on a fixed cadence, independent of the sync loop.

        Tying the heartbeat *write* to the loop's own progress meant an hour-long
        download looked identical to a wedged process. But a thread that only
        republishes a timestamp would report health forever while the sync thread
        is stuck, so the record also carries how long ago the loop last did
        something: a step, a line from gamdl, a second of waiting. The healthcheck
        reads that, so neither a long wait nor a long download looks stuck.
        """
        while not self.stop_event.wait(HEARTBEAT_INTERVAL):
            write_heartbeat(
                self.paths.heartbeat,
                state=self._state,
                cycle=self.cycle,
                detail=self._detail,
                stalled_for=time.monotonic() - self._active_at,
            )

    def run(self) -> int:
        self.install_signal_handlers()
        self.control.ensure()
        self._beat("starting", force=True)
        heartbeat = threading.Thread(target=self._heartbeat_loop, name="heartbeat", daemon=True)
        heartbeat.start()
        run_migrations(self.paths)
        migrate_settings_file(self.paths.settings)
        apply_compat_patches()

        self.caps = probe_capabilities()
        if not self.caps.usable:
            # Not a reason to end: the container would only start again, and the
            # web UI would show nothing. The update below may put it right, and
            # until then every playlist says why it is not downloaded.
            log.error("gamdl cannot be used: %s", self.caps.problem)

        while not self.stop_event.is_set():
            self.cycle += 1
            settings = load_settings(self.paths.settings)
            self._beat("starting-cycle", force=True)

            try:
                self._maybe_update(settings)
            except Exception as exc:
                log.warning("update check failed: %s", exc)

            # `configured` is every playlist the user has; `targets` is the
            # subset to sync now. They differ when the web UI asks for a scoped
            # sync — which it does every time a playlist is added. Housekeeping
            # must always reason about the full set: scoping it would treat the
            # other playlists as though the user had deleted them.
            # Requests are read first: whoever asks lists the playlist before asking.
            self._handle_commands()
            configured = load_playlist_urls(self.paths.playlists)
            targets = configured
            if self._requested_urls and not self._requested_all:
                # The same playlist can be written in more than one way. One that
                # is not listed, or no longer, is no reason to check the others.
                asked = {canonical_key(url) for url in self._requested_urls}
                targets = [u for u in configured if canonical_key(u) in asked]
            self._requested_urls = set()
            self._requested_all = False

            if not configured:
                log.info("no playlists configured; waiting %ss", EMPTY_RETRY_SECONDS)
                self._beat("idle-no-playlists")
                self._sleep(EMPTY_RETRY_SECONDS)
                continue

            if targets:
                self.cancel_event.clear()
                self._cycle_and_rescan(settings, configured, targets)

            if self.stop_event.is_set():
                break

            now = time.monotonic()
            if targets is configured:
                self._full_due = now + settings.frequency
            # The interval may have been shortened since.
            wait = max(0.0, min(self._full_due - now, settings.frequency))
            log.info("cycle complete; next check in %ds", wait)
            self._beat("sleeping")
            self._sleep(wait)

        self._beat("stopped", force=True)
        log.info("downloader stopped cleanly")
        return 0

    # ------------------------------------------------------------------ #
    # A cycle
    # ------------------------------------------------------------------ #

    def _cycle_and_rescan(
        self, settings: Settings, configured: list[str], targets: list[str]
    ) -> None:
        """One cycle, then a word to Navidrome. Never raises."""
        folder = Path(settings.playlist_m3u_dir)
        before = navidrome.library_signature(folder)
        self._unfinished = set(targets)
        try:
            self._run_cycle(settings, configured, targets)
        except Exception as exc:
            # Housekeeping runs outside any per-playlist guard, so an ENOSPC
            # on /config or a transient volume error used to propagate out of
            # run() and end the daemon. Log it and try again next cycle.
            log.exception("cycle %d failed; retrying at the next interval", self.cycle)
            known, cached = {}, {}
            # Nothing was downloaded for these, which would not be seen otherwise.
            with contextlib.suppress(Exception):
                known = self.status.read()
                cached = self.names.read()
            for url in [url for url in targets if url in self._unfinished]:
                with contextlib.suppress(Exception):
                    name = (known.get(url) or {}).get("name")
                    self._fail(url, name or resolve_playlist_title(url, name_cache=cached), exc)

        # Only when a playlist file actually changed: an idle hourly cycle
        # should not make the media server walk the whole library.
        try:
            if navidrome.configured() and navidrome.library_signature(folder) != before:
                navidrome.trigger_scan()
        except Exception as exc:
            # Only the kind: the text can hold the address, with its sign-in.
            log.warning("the Navidrome rescan failed: %s", type(exc).__name__)

    def _run_cycle(
        self, settings: Settings, configured: list[str], targets: list[str] | None = None
    ) -> None:
        """Sync ``targets`` (default: everything) out of the ``configured`` set.

        Every step that decides what to *keep* — the status file, the name cache,
        the playlist folder — is driven by ``configured``. Only the download loop
        is driven by ``targets``.
        """
        started = time.monotonic()
        targets = configured if targets is None else targets
        target_set = set(targets)

        self.status.begin_cycle(configured)
        m3u_dir = Path(settings.playlist_m3u_dir)
        for folder in (m3u_dir, Path(settings.output_location), Path(settings.temp_path)):
            folder.mkdir(parents=True, exist_ok=True)

        # What a run that was cut short left behind.
        shutil.rmtree(Path(settings.output_location) / STAGING_DIRNAME, ignore_errors=True)
        self.names.prune(configured)

        overrides = self._read_overrides()
        name_cache = self.names.read()

        # Two separate sets, because they mean different things.
        #
        # `on_disk` is what already exists in the folder. A playlist finding its
        # own file there is not a collision, so that entry gets cleared as it is
        # matched — otherwise every playlist would gain a suffix on the second run.
        #
        # `claimed` is what playlists earlier in this plan have taken. Those are
        # real collisions and must never be cleared. Keeping both in one set let
        # the clear-my-own-file step erase an earlier playlist's reservation, so
        # two playlists with the same title both resolved to the same filename
        # and silently overwrote each other every cycle.
        on_disk: set[str] = {
            path.stem.casefold() for path in m3u_dir.glob("*.m3u*") if _takes_a_name(path)
        }
        claimed: set[str] = set()

        # Names are resolved for every configured playlist even on a scoped run:
        # the collision suffixes depend on the whole set, and the orphan sweep
        # needs to know which filenames are legitimately claimed.
        # (url, filename stem, display title). The last two differ whenever the
        # title contained something a filename cannot carry, which is exactly
        # when the #PLAYLIST tag earns its keep.
        plan: list[tuple[str, str, str]] = []
        for url in configured:
            resolved, source = resolve_playlist_name(
                url, overrides=overrides, name_cache=name_cache, safe=settings.safe_filenames
            )
            title = resolve_playlist_title(url, overrides=overrides, name_cache=name_cache)
            lowered = resolved.casefold()
            if lowered not in claimed:
                on_disk.discard(lowered)
            unique = uniquify(resolved, url, claimed | on_disk)
            claimed.add(unique.casefold())
            plan.append((url, unique, title))
            log.debug("resolved %s -> %r (via %s)", url, unique, source)

        # A playlist whose file could not be moved is not downloaded either: its
        # tracks would be missing from the file under the new name.
        stuck = self._rename_published(
            m3u_dir, output_root=Path(settings.output_location), plan=plan
        )
        names = {url: name for url, name, _ in plan}
        for url, exc in stuck.items():
            # Also one that is not part of this cycle: another one can name it as
            # the reason why it failed.
            self._fail(url, names[url], exc)
            self._unfinished.discard(url)
        self._forget_solved([url for url in names if url not in stuck and url not in target_set])

        work = [item for item in plan if item[0] in target_set and item[0] not in stuck]
        if len(work) != len(plan):
            log.info("syncing %d of %d playlist(s) this cycle", len(work), len(plan))

        if settings.concurrency > 1 and len(work) > 1:
            log.info("syncing %d playlists (%d at a time)", len(work), settings.concurrency)
            with ThreadPoolExecutor(max_workers=settings.concurrency) as pool:
                list(pool.map(lambda item: self._sync_guarded(settings, *item), work))
        else:
            for url, name, _title in work:
                # Between playlists is the only safe point to notice a cancel,
                # and it is the only place the control directory gets read while
                # a cycle is running.
                self._handle_commands()
                if self.stop_event.is_set() or self.cancel_event.is_set():
                    log.info(
                        "cycle cancelled after %d playlist(s)", work.index((url, name, _title))
                    )
                    break
                self._sync_guarded(settings, url, name, _title)

        self._sweep_orphans(settings, [name for _, name, _ in plan])
        self._persist_tag_cache(m3u_dir, [name for _, name, _ in plan])
        log.info("cycle %d finished in %.1fs", self.cycle, time.monotonic() - started)

    def _persist_tag_cache(self, m3u_dir: Path, names: list[str]) -> None:
        """Save the tag cache, keeping only tracks a playlist still references.

        Pruning against what the published playlists actually contain is what
        stops the cache growing without bound as a library churns.
        """
        try:
            # Skip pruning when a playlist could not be read. Its tracks may
            # still be in use, and the next cycle can retry the lookup.
            referenced: set[str] = set()
            for name in names:
                path = m3u_dir / f"{name}.m3u8"
                for line in read_entries(path, m3u_dir):
                    referenced.add(str((m3u_dir / line).resolve(strict=False)))
            self.tags.prune(referenced)
            self.tags.save()
        except Exception as exc:
            log.debug("tag cache not saved: %s", exc)

    def _fail(self, url: str, name: str, exc: Exception, **fields: Any) -> None:
        """Mark a playlist failed for an error of the downloader itself.

        The log gets the reason on one line with the name the web UI shows, so
        searching the log for either finds it.
        """
        reason = " ".join(str(exc).split())
        kind = "" if isinstance(exc, _NameInUseError) else f"{type(exc).__name__}: "
        log.error("%s | Error: %s%s", name, kind, reason)
        # The file that was there still is, so its number of tracks stays.
        self.status.mark_finished(url, "failed", name=name, error=_explain_exception(exc), **fields)

    def _sync_guarded(self, settings: Settings, url: str, name: str, title: str = "") -> None:
        if self.stop_event.is_set() or self.cancel_event.is_set():
            return
        started = time.monotonic()
        self.status.mark_running(url, name=name)
        self._beat("syncing", detail=name)
        try:
            outcome = self.sync_one(settings, url, name, title or name)
        except Exception as exc:
            log.exception("unhandled error syncing %s (%s)", name, url)
            self._fail(url, name, exc, duration_seconds=time.monotonic() - started)
            self._unfinished.discard(url)
            return

        # gamdl does not call each of these an error, and an empty playlist is not
        # said at all. A sentence that points to the log has its reason there.
        if outcome.error and "activity log" not in outcome.error:
            log.error("%s | Error: %s", outcome.name, outcome.error)
        self.status.mark_finished(
            url,
            outcome.status,
            name=outcome.name,
            playlist_file=outcome.playlist_file or None,
            song_count=outcome.total,
            available_count=outcome.available,
            missing_count=outcome.missing,
            duration_seconds=time.monotonic() - started,
            error=outcome.error,
        )
        self._unfinished.discard(url)
        # Only where Apple's title is not known. The file's name is not stored:
        # it has lost the characters a file cannot carry, and can end in the
        # suffix that tells two playlists of one title apart.
        if title and not self.names.read().get(url, {}).get("name"):
            self.names.set_name(url, title)

    # ------------------------------------------------------------------ #
    # One playlist
    # ------------------------------------------------------------------ #

    def sync_one(self, settings: Settings, url: str, name: str, title: str = "") -> SyncOutcome:
        if not self.caps.usable:
            log.error("%s was not downloaded. gamdl cannot be used: %s", name, self.caps.problem)
            return SyncOutcome(status="failed", name=name, error=UNUSABLE_GAMDL)

        output_root = Path(settings.output_location)

        # gamdl always writes into a staging folder, never into the published
        # playlist directory.
        #
        # It has to be a separate directory because the file must be deleted
        # before each run — gamdl only overwrites the lines it touches and never
        # truncates, so a surviving file would keep tracks the playlist no longer
        # contains. Pointing gamdl straight at the published path meant that
        # delete removed the live playlist, and a run that then failed left the
        # user with no playlist file at all.
        #
        # gamdl can only write beneath its own --output-path, so staging lives
        # there, hidden, and is emptied as we go.
        #
        # Each playlist has a folder of its own. With a limit on the length of
        # names, two playlists downloaded at the same time can end up with the
        # same file name.
        folder = hashlib.sha256(url.encode()).hexdigest()[:12]
        staging_dir = output_root / STAGING_DIRNAME / folder
        shutil.rmtree(staging_dir, ignore_errors=True)
        staging_dir.mkdir(parents=True, exist_ok=True)
        try:
            return self._sync_staged(settings, url, name, title, staging_dir)
        finally:
            shutil.rmtree(staging_dir, ignore_errors=True)

    def _sync_staged(
        self, settings: Settings, url: str, name: str, title: str, staging_dir: Path
    ) -> SyncOutcome:
        """Download one playlist, with ``staging_dir`` for gamdl's playlist file."""
        output_root = Path(settings.output_location)
        m3u_dir = Path(settings.playlist_m3u_dir)
        # gamdl replaces its own illegal characters, so the file it writes may
        # not carry the name we asked for.
        staged = staging_dir / f"{predict_gamdl_name(name, settings.truncate)}.m3u"
        target = m3u_dir / f"{name}.m3u8"

        report = RunReport()

        def publish(lines: list[str]) -> None:
            # The playlist name is on every line, so the log can be filtered by it.
            # Errors keep their level: the reason of a failure must be in the log
            # with LOG_LEVEL=ERROR as well.
            for line in lines:
                level = logging.ERROR if _ERROR_LINE.match(line) else logging.INFO
                log.log(level, "gamdl | %s | %s", name, line)

        def on_line(line: str) -> None:
            self._active_at = time.monotonic()
            publish(report.feed(line))

        # gamdl does not know how many tracks a playlist has. The last check does.
        known = self._song_count(url)

        def on_progress(current: int, total: int) -> None:
            self.status.set_progress(url, current, total or (known and max(known, current)))

        args = build_args(
            settings,
            url,
            playlist_folder_template=f"{STAGING_DIRNAME}/{staging_dir.name}",
            playlist_file_template=name,
            caps=self.caps,
        )
        result = run_gamdl(
            args,
            on_line=on_line,
            on_progress=on_progress,
            stop_event=self.stop_event,
        )

        publish(report.close())

        # gamdl also ends with exit code 0 after it gave up on the playlist.
        finished = result.ok and not report.gave_up
        # Ended with the container. The next start goes on with it.
        stopped = not finished and self.stop_event.is_set()
        error = "" if finished else _explain(report, settings, result)
        if not finished and not stopped:
            # On a line of its own: gamdl does not say that it was ended, and
            # "error" and the playlist's name are what the log is searched for.
            publish([f"Error: the download stopped, {_how_it_ended(report, result)}"])

        # The folder holds this playlist only, so any playlist file in it is the
        # one, whatever gamdl made of the name.
        produced = _first_existing(
            staged, staged.with_suffix(".m3u8"), *sorted(staging_dir.glob("*.m3u*"))
        )

        if produced is None:
            # No playlist file this cycle. Keep whatever is already published so
            # the library does not lose a playlist because of one bad run.
            existing = _first_existing(target, m3u_dir / f"{name}.m3u")
            counts = len(read_entries(existing)) if existing is not None else 0
            offered = len(report.started) - len(report.not_offered)
            if stopped:
                status, error = "idle", ""
            elif not finished:
                status = "failed"
            elif report.failed:
                status = "failed"
                error = _tracks_failed(report, settings, len(report.failed))
            elif report.started and not offered:
                # Apple offers none of its tracks. gamdl had nothing to write.
                status = "partial"
            elif existing is None:
                status = "failed"
                error = (
                    "The download finished, but no playlist file was written. "
                    "Check this playlist again."
                    if report.started
                    else "Apple lists no tracks in this playlist."
                )
            else:
                status = "complete"
            return SyncOutcome(
                status=status,
                name=name,
                playlist_file=str(existing) if existing is not None else "",
                total=counts or len(report.started),
                available=counts,
                missing=len(report.not_offered),
                error=error,
            )

        if (report.failed or report.no_tool or not finished) and is_regular_file(target):
            # Its entries are needed. One that cannot be read would look empty and
            # be replaced, so this raises.
            target.read_text(encoding="utf-8", errors="replace")
        repaired = repair_playlist(
            produced,
            m3u_dir=m3u_dir,
            output_root=output_root,
            title=title or name,
            prune_missing=settings.prune_playlist_entries,
            source_dir=produced.parent,
            tag_cache=self.tags,
            failed={**report.failed, **report.no_tool},
            previous=target,
        )

        # A run that died partway leaves a partial file. Publishing it would
        # replace a complete playlist with a truncated one, so an incomplete
        # result is only accepted when it has every track that is there now.
        if not finished:
            published = self._tracks_on_disk(target, output_root=output_root)
            lacking = published - {str(e.absolute_path) for e in repaired.entries}
            if lacking:
                log.warning(
                    "%s: the download was cut short and %d known track(s) are not in it — "
                    "keeping the previous playlist file",
                    name,
                    len(lacking),
                )
                return SyncOutcome(
                    status="idle" if stopped else "partial",
                    name=name,
                    playlist_file=str(target),
                    total=len(published),
                    available=len(published),
                    error="" if stopped else error,
                )

        m3u_dir.mkdir(parents=True, exist_ok=True)
        atomic_write_text(target, repaired.text)
        # An older run may have left a .m3u beside the .m3u8 we now write.
        legacy = m3u_dir / f"{name}.m3u"
        if legacy != target:
            legacy.unlink(missing_ok=True)

        # What Apple does not offer, and nothing that failed here.
        missing = len(
            report.not_offered | (repaired.absent - set(report.failed) - set(report.no_tool))
        )
        lost = set(report.failed) | set(report.no_tool)
        # With every track lost nothing was downloaded, whatever is still there.
        some = "partial" if repaired.available and lost != report.started else "failed"
        if stopped:
            status, error = "idle", ""
        elif not finished:
            status = some
        elif report.no_tool:
            # Those tracks were skipped for one reason, and Apple is not it.
            status, error = some, NO_TOOL
        elif report.failed:
            status, error = some, _tracks_failed(report, settings, len(report.failed))
        else:
            status = "partial" if missing else "complete"

        total = max(repaired.total, len(report.started))
        log.info(
            "%s: %d track(s), %d available%s%s",
            name,
            total,
            repaired.available,
            f", {missing} not offered by Apple" if missing else "",
            f", {len(report.failed)} failed" if report.failed else "",
        )

        return SyncOutcome(
            status=status,
            name=name,
            playlist_file=str(target),
            total=total,
            available=repaired.available,
            missing=missing,
            error=error,
        )

    def _song_count(self, url: str) -> int:
        """How many tracks the playlist had at its last check, or 0."""
        entry = self.status.read().get(url)
        count = entry.get("songCount") if isinstance(entry, dict) else 0
        return count if isinstance(count, int) else 0

    def _rename_published(
        self, m3u_dir: Path, *, output_root: Path, plan: list[tuple[str, str, str]]
    ) -> dict[str, Exception]:
        """Give each published playlist file the name and folder it has now.

        Before anything is downloaded, so a playlist whose download then fails,
        or that is not part of this cycle, has its tracks under the new name.
        Returns the playlists that could not be moved. Their file stays.
        """
        status = self.status.read()
        moves: dict[str, _Move] = {}
        broken: dict[str, Exception] = {}
        for url, name, title in plan:
            recorded = (status.get(url) or {}).get("playlistFile")
            target = m3u_dir / f"{name}.m3u8"
            if not recorded or Path(recorded) == target:
                continue
            # Its own, whatever the names: a cycle that stopped can have left the
            # only copy of another playlist in one.
            own = hashlib.sha1(url.encode()).hexdigest()[:8]
            move = _Move(name, Path(recorded), target, m3u_dir / f".{name}.{own}.new")
            try:
                if not is_regular_file(move.old):
                    continue
                # Raises for a file that cannot be read, which would look empty.
                move.old.read_text(encoding="utf-8", errors="replace")
            except OSError as exc:
                if move.old.parent != m3u_dir:
                    # It stays in the folder used before. This one gets a new file.
                    log.warning("%s: the playlist file cannot be read: %s", name, exc)
                    continue
                broken[url] = exc
            moves[url] = move
            if url in broken:
                continue
            try:
                text = repair_playlist(
                    move.old,
                    m3u_dir=m3u_dir,
                    output_root=output_root,
                    title=title,
                    prune_missing=False,
                    source_dir=move.old.parent,
                    tag_cache=self.tags,
                ).text
                # Each is written before one is put in place: two can swap names.
                atomic_write_text(move.staged, text)
            except OSError as exc:
                broken[url] = exc

        failed: dict[str, Exception] = {}
        done: list[_Move] = []
        kept: list[_Move] = []

        def hold(url: str, exc: Exception) -> None:
            """Leave this file where it is, and so each one that was to replace it."""
            move = moves.pop(url)
            failed[url] = exc
            log.error("%s: the playlist file could not get its new name: %s", move.name, exc)
            if _is_one_of(move.old, [other.target for other in done]):
                # Two were to swap names, and the other one has the place of this
                # file by now. The new copy is the only one: the next cycle moves it.
                self.status.update(url, playlistFile=str(move.staged))
                return
            kept.append(move)
            if move.staged != move.old:
                with contextlib.suppress(OSError):
                    move.staged.unlink(missing_ok=True)
            for other in [u for u, m in moves.items() if _is_one_of(m.target, [move.old])]:
                if other in moves:
                    hold(other, broken.get(other) or _NameInUseError(move.name))

        for url, exc in broken.items():
            if url in moves:
                hold(url, exc)
        for url, move in list(moves.items()):
            try:
                leaving = [other.old for other in moves.values()]
                if (
                    url in moves
                    and is_regular_file(move.target)
                    and not _is_one_of(move.target, leaving)
                ):
                    # Of a playlist that is no longer listed.
                    self._to_trash(move.target)
            except OSError as exc:
                hold(url, exc)
        while moves:
            # First one whose place is free, so a file is only replaced after its
            # tracks are in place under their new name. Only a swap has none.
            url = next(
                (
                    url
                    for url, move in moves.items()
                    if not _is_one_of(move.target, [m.old for u, m in moves.items() if u != url])
                ),
                next(iter(moves)),
            )
            move = moves[url]
            try:
                move.staged.replace(move.target)
            except OSError as exc:
                hold(url, exc)
                continue
            done.append(moves.pop(url))
            self.status.update(url, playlistFile=str(move.target))
            log.info("renamed playlist file %s to %s", move.old.name, move.target.name)

        # A playlist without a file of its own must not be written over one that stayed.
        for url, name, _ in plan:
            target = m3u_dir / f"{name}.m3u8"
            if url in failed or (status.get(url) or {}).get("playlistFile") == str(target):
                continue
            for move in kept:
                if _is_one_of(target, [move.old]):
                    failed[url] = _NameInUseError(move.name)

        # A file in another folder is left there: that folder is not ours now.
        written = [move.target for move in done]
        recorded_now = self._recorded_files()
        for old in (move.old for move in done):
            if old.parent != m3u_dir or old in recorded_now or _is_one_of(old, written):
                continue
            with contextlib.suppress(OSError):
                old.unlink(missing_ok=True)
        return failed

    def _forget_solved(self, urls: list[str]) -> None:
        """Clears the failure of playlists that have got their names, and are not checked now."""
        status = self.status.read()
        for url in urls:
            entry = status.get(url) or {}
            waited = str(entry.get("lastError") or "").startswith(NAME_IN_USE.partition("{}")[0])
            if waited and entry.get("status") == "failed":
                if not entry.get("playlistFile"):
                    state = "idle"
                else:
                    state = "partial" if entry.get("missingCount") else "complete"
                self.status.update(url, status=state, lastError="")

    @staticmethod
    def _tracks_on_disk(playlist: Path, *, output_root: Path) -> set[str]:
        """The entries of a published playlist file whose track is on disk"""
        entries = repair_playlist(
            playlist, title="", m3u_dir=playlist.parent, output_root=output_root, read_tags=False
        ).entries
        return {str(entry.absolute_path) for entry in entries}

    def _recorded_files(self) -> set[Path]:
        """Where each playlist is published, as the status has it."""
        files = (entry.get("playlistFile") for entry in self.status.read().values())
        return {Path(file) for file in files if file}

    def _sweep_orphans(self, settings: Settings, keep_names: list[str]) -> None:
        """Quarantine playlist files that no configured playlist claims.

        Moved to ``.trash`` rather than deleted: this code decides that a file in
        the user's music library is unwanted, and it should not be the last word.
        """
        m3u_dir = Path(settings.playlist_m3u_dir)
        if not m3u_dir.is_dir():
            return
        keep = {name.casefold() for name in keep_names}
        # Also one that could not be given its new name.
        recorded = self._recorded_files()
        for path in sorted(m3u_dir.glob("*.m3u*")):
            if path.stem.casefold() in keep or path in recorded:
                continue
            try:
                if is_regular_file(path):
                    self._to_trash(path)
            except OSError as exc:
                log.warning("could not quarantine %s: %s", path.name, exc)

    @staticmethod
    def _to_trash(path: Path) -> None:
        trash = path.parent / ".trash"
        trash.mkdir(parents=True, exist_ok=True)
        destination = unused_path(trash / path.name)
        shutil.move(str(path), str(destination))
        log.info("moved unclaimed playlist file %s to .trash", path.name)

    # ------------------------------------------------------------------ #
    # Support
    # ------------------------------------------------------------------ #

    def _read_overrides(self) -> dict[str, str]:
        data = read_json(self.paths.overrides, {})
        if not isinstance(data, dict):
            return {}
        return {
            k: v
            for k, v in data.items()
            if isinstance(k, str) and isinstance(v, str) and not k.startswith("_")
        }

    def _maybe_update(self, settings: Settings) -> None:
        if not settings.auto_update:
            return
        from .updater import Updater  # imported lazily; only needed on update cycles

        repair = settings.auto_update_gamdl and not self.caps.usable
        updater = Updater(
            nm3u8dlre_path=settings.nm3u8dlre_path,
            state_path=self.paths.update_state,
            interval=settings.auto_update_interval,
        )
        if not updater.due(self.caps.version) and not repair:
            return
        self._beat("updating-tools")
        changed = True
        try:
            outcome = updater.run(update_gamdl=settings.auto_update_gamdl)
            changed = outcome.gamdl_changed or outcome.gamdl_rolled_back or repair
        finally:
            # Also when the update ended with an error: gamdl can have been
            # replaced before that. The new build came without our guards, and
            # options may have been added or removed.
            if changed:
                apply_compat_patches()
                self.caps = probe_capabilities()

    def _beat(self, state: str, *, detail: str = "", force: bool = False) -> None:
        """Record what the daemon is doing, and publish it if it is time.

        The background thread republishes this on a fixed cadence, so callers
        only need to say what changed rather than remembering to tick.
        """
        self._state = state
        self._detail = detail
        self._active_at = now = time.monotonic()
        if not force and (now - self._last_heartbeat) < HEARTBEAT_INTERVAL:
            return
        self._last_heartbeat = now
        write_heartbeat(self.paths.heartbeat, state=state, cycle=self.cycle, detail=detail)

    def _sleep(self, seconds: float) -> None:
        """Wait, but stay responsive to signals and to the control channel."""
        deadline = time.monotonic() + max(0.0, seconds)
        self.wake_event.clear()
        # What was asked for while the cycle ran is not left for the next one.
        if self._handle_commands() or self._requested_all or self._requested_urls:
            return
        while not self.stop_event.is_set():
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                return
            self._beat("sleeping")
            if self.wake_event.wait(min(CONTROL_POLL_INTERVAL, remaining)):
                return
            if self._handle_commands():
                return

    def _handle_commands(self) -> bool:
        """Apply pending control commands. Returns True if the sleep should end."""
        wake = False
        for command in self.control.poll():
            if command.name == SYNC_NOW:
                log.info("sync requested via control channel")
                if command.urls:
                    self._requested_urls.update(command.urls)
                else:
                    self._requested_all = True
                wake = True
            elif command.name == RELOAD:
                log.info("settings reload requested")
                self._requested_all = True
                wake = True
            elif command.name == CANCEL:
                log.info("cancel requested")
                self.cancel_event.set()
        return wake


def _first_existing(*candidates: Path) -> Path | None:
    for candidate in candidates:
        if is_regular_file(candidate):
            return candidate
    return None


@dataclass(frozen=True, slots=True)
class _Move:
    """One published playlist file and the name it gets"""

    name: str
    old: Path
    target: Path
    staged: Path


class _NameInUseError(Exception):
    """The name is that of another playlist's file, which could not be moved"""

    def __str__(self) -> str:
        return f"the file of “{self.args[0]}” still has it"


def _takes_a_name(path: Path) -> bool:
    """Whether a new file cannot have this name. One that cannot be looked up does take it."""
    try:
        return is_regular_file(path)
    except OSError:
        return True


def _is_one_of(path: Path, others: Iterable[Path]) -> bool:
    """Also true for two spellings of one file, where the case does not count."""

    def same(other: Path) -> bool:
        try:
            return path == other or path.samefile(other)
        except OSError:
            return False

    return any(same(other) for other in others)


_ERROR_LINE = re.compile(r"\[(ERROR|CRITICAL) |Error: ")

UNUSABLE_GAMDL = (
    "The installed gamdl cannot be used with this version. Turn on Update gamdl automatically "
    "in Settings, or rebuild the downloader image."
)

#: The code of an answer, never a number that happens to be in a name or an id.
_STATUS_RE = re.compile(
    r"(?:status code:?|http(?: error)?|(?:client|server) error '?)\s*(\d{3})\b", re.I
)

NO_TOOL = "N_m3u8DL-RE failed. In Settings, set Download engine to yt-dlp."
NO_KEY = "Apple refused some tracks in this audio quality. In Settings, set Quality to AAC."
_COOKIES = "The Apple Music cookies are missing or expired. Upload a fresh cookies.txt."
_BY_STATUS = {
    "401": "Apple rejected the sign-in (401). The cookies have probably expired.",
    "403": "Apple refused the request (403). Upload fresh cookies, and check the account can play this playlist.",
    "404": "Apple could not find that playlist. Check that its link still opens in Apple Music.",
    "429": "Apple is limiting requests (429). Wait an hour, then check this playlist again.",
}
DISK_FULL = "The disk is full. Free some space, then check this playlist again."
NAME_IN_USE = (
    "The playlist file could not get its new name, because the file of “{}” still has it. "
    "That playlist shows what is wrong."
)
NOT_ALLOWED = (
    "The downloader is not allowed to write to the music or playlist folder. "
    "Check the folder's permissions and the folders set in Settings."
)
_KNOWN_FAILURES = (
    (r"no space left on device|\berrno 28\b", DISK_FULL),
    (r"media-user-token|netscape format|cookies?\S* does not exist|cookies\.txt", _COOKIES),
    (
        r"no active apple music subscription",
        "This Apple Music account does not have an active subscription.",
    ),
    (r"url is not valid or supported", _BY_STATUS["404"]),
    (r"n_m3u8dl-re", NO_TOOL),
    (r"permission denied|\berrno 13\b|read-only file system", NOT_ALLOWED),
    (
        r"\bConnect(?:Error|Timeout)\b|\b(?:Read|Write|Pool)(?:Error|Timeout)\b|\bRemoteProtocolError\b",
        "Apple Music could not be reached. Check the internet connection of the machine.",
    ),
)
_SERVER_ERROR = (
    "Apple Music answered with a server error. This playlist is tried again at its next check."
)
#: Said when the run was ended by a limit in gamdl_runner.py.
_ENDED = {
    "idle": (
        "The download stood still for 15 minutes and was stopped. "
        "This playlist is tried again at its next check."
    ),
    "limit": (
        "The download took longer than 6 hours and was stopped. It goes on at the next check."
    ),
}
_KILLED = (
    "The system ended the download, usually because the memory was full. "
    "Set Playlists at a time to 1 in Settings, or give the container more memory."
)
_STOPPED = "The download stopped with an error. The activity log has the details."


def _known_reason(texts: Iterable[str], settings: Settings, *, tracks: bool = False) -> str:
    """What a person can do about the first of ``texts`` that is known, or nothing."""
    for text in texts:
        if re.search(r"license exchange", text, re.I) and settings.song_codec != "aac-legacy":
            return NO_KEY
        # The last code is that of the last thing that went wrong.
        for code in reversed(_STATUS_RE.findall(text)):
            # Not found is said of the playlist's own link only.
            if code in _BY_STATUS and not (tracks and code == "404"):
                return _BY_STATUS[code]
            if code.startswith("5"):
                return _SERVER_ERROR
        for pattern, message in _KNOWN_FAILURES:
            if re.search(pattern, text, re.I):
                return message
    return ""


def _how_it_ended(report: RunReport, result: GamdlResult) -> str:
    """The end of a failed run for the log, in gamdl's own words where it has some"""
    if result.ended_for == "idle":
        return "there was no output for 15 minutes"
    if result.ended_for == "limit":
        return "it took longer than 6 hours"
    if result.returncode < 0:
        return f"gamdl was ended by signal {-result.returncode}"
    said = [*report.other, *report.errors][-1:]
    # It also ends with code 0 when it could not read the playlist.
    how = f"ended with code {result.returncode}" if result.returncode else "gave up"
    return " | ".join([f"gamdl {how}", *said])


def _explain(report: RunReport, settings: Settings, result: GamdlResult) -> str:
    """Why gamdl gave up on a playlist, in one sentence a user can act on."""
    # What went wrong with a track before that did not end the run.
    if result.ended_for in _ENDED:
        return _ENDED[result.ended_for]
    if result.returncode == -signal.SIGKILL:
        return _KILLED
    # The last error is the one that ended the run. What gamdl or a tool said
    # outside its log is looked at only when the log names no reason.
    return (
        _known_reason(reversed(report.errors), settings)
        or _known_reason(reversed(report.track_errors), settings, tracks=True)
        or _known_reason(reversed(report.other), settings)
        # The tool's own wording is written for its developers; it stays in the log.
        or _STOPPED
    )


def _tracks_failed(report: RunReport, settings: Settings, count: int) -> str:
    """How many tracks failed, and why the last of them did."""
    of = max(len(report.started), count)
    reason = _known_reason(reversed(report.track_errors), settings, tracks=True)
    return (
        f"{count} of {of} {'track' if of == 1 else 'tracks'} failed. "
        f"{reason or 'The activity log says why.'}"
    )


def _explain_exception(exc: Exception) -> str:
    """One sentence for a failure of the downloader itself, not of gamdl."""
    code = exc.errno if isinstance(exc, OSError) else None
    if isinstance(exc, PermissionError) or code == errno.EROFS:
        return NOT_ALLOWED
    if isinstance(exc, _NameInUseError):
        return NAME_IN_USE.format(exc.args[0])
    if isinstance(exc, FileNotFoundError):
        return "A folder the downloader needs does not exist. Check the folders set in Settings."
    if code in (errno.ENOSPC, errno.EDQUOT):
        return DISK_FULL
    return "The download stopped with an unexpected error. The activity log has the details."
