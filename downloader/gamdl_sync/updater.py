"""Install gamdl 5.x in isolation. Activation and rollback are local link swaps."""

from __future__ import annotations

import json
import logging
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
import venv
from dataclasses import dataclass, field
from pathlib import Path

from .gamdl_runner import GAMDL_REQUIREMENT, gamdl_env, probe_capabilities
from .state import PRIVATE_FILE_MODE, atomic_write_json, read_json

log = logging.getLogger(__name__)

__all__ = ["UpdateOutcome", "Updater"]


@dataclass
class UpdateOutcome:
    gamdl_before: str = ""
    gamdl_after: str = ""
    gamdl_rolled_back: bool = False
    errors: list[str] = field(default_factory=list)

    @property
    def gamdl_changed(self) -> bool:
        return bool(self.gamdl_after) and self.gamdl_after != self.gamdl_before


class Updater:
    """The daemon holds the account lock through each check and switch."""

    def __init__(
        self,
        *,
        state_path: Path | str,
        interval: int = 86400,
        root: Path = Path("/opt/gamdl-updates"),
    ) -> None:
        self.state_path = Path(state_path)
        self.interval = interval
        self.root = root.resolve()
        self.active = self.root / "gamdl"

    def due(self, installed: str = "") -> bool:
        data = read_json(self.state_path, {})
        try:
            ran = float(data.get("lastRun", 0))
            left = str(data.get("gamdlVersion") or "")
        except (ValueError, TypeError, AttributeError, OverflowError):
            return True
        # A new container starts at the image's version, even with a recent check.
        if installed and left and installed != left:
            return True
        return not 0 <= time.time() - ran < self.interval

    def run(self) -> UpdateOutcome:
        current = probe_capabilities()
        outcome = UpdateOutcome(current.version, current.version)
        if not self.active.is_symlink() or not os.access(self.root, os.W_OK):
            outcome.errors.append(
                "Cannot stage gamdl updates. Check PUID and PGID or rebuild the downloader."
            )
        else:
            try:
                latest = self._latest()
                if latest != current.version or not current.usable:
                    self._install(latest, outcome)
            except (OSError, ValueError, subprocess.SubprocessError, RecursionError):
                # A pip response can include private mirrors, credentials or signed URLs.
                outcome.errors.append(
                    "Could not check or install gamdl. Check the connection and disk space."
                )

        try:
            atomic_write_json(
                self.state_path,
                {
                    "lastRun": time.time(),
                    "gamdlVersion": outcome.gamdl_after,
                    "rolledBack": outcome.gamdl_rolled_back,
                    "errors": outcome.errors,
                },
                mode=PRIVATE_FILE_MODE,
            )
        except OSError:
            outcome.errors.append("Could not save the update status.")
        if outcome.gamdl_changed:
            log.info("gamdl updated from %s to %s", outcome.gamdl_before, outcome.gamdl_after)
        for error in outcome.errors:
            log.warning("update: %s", error)
        return outcome

    def _pip(self, *args: str, target: Path | None = None) -> str:
        return subprocess.run(
            [
                sys.executable,
                "-m",
                "pip",
                "--disable-pip-version-check",
                "--no-cache-dir",
                "--no-input",
                "--quiet",
                *(["--python", str(target)] if target else []),
                *args,
            ],
            env=gamdl_env(),
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            text=True,
            timeout=240,
            check=True,
        ).stdout

    def _latest(self) -> str:
        # Use pip's own wheel, Python-version and yanked-release selection.
        report = json.loads(
            self._pip(
                "install",
                "--dry-run",
                "--ignore-installed",
                "--no-deps",
                "--report",
                "-",
                GAMDL_REQUIREMENT,
            )
        )
        try:
            metadata = report["install"][0]["metadata"]
            version = metadata["version"]
            if metadata["name"].lower() == "gamdl" and re.fullmatch(r"5(?:\.[0-9]+)+", version):
                return version
        except (KeyError, IndexError, AttributeError, TypeError):
            pass
        raise ValueError("Unexpected pip report")

    def _activate(self, executable: Path, stage: Path) -> None:
        link = stage / "next"
        link.symlink_to(executable)
        link.replace(self.active)

    def _install(self, version: str, outcome: UpdateOutcome) -> None:
        previous = self.active.readlink()
        stage = Path(tempfile.mkdtemp(dir=self.root, prefix="release-"))
        accepted = False
        try:
            # Keep the daemon, all installed dependencies and the last known
            # good CLI intact even if pip stops halfway or the network fails.
            venv.EnvBuilder(symlinks=True, with_pip=False).create(stage)
            self._pip("install", GAMDL_REQUIREMENT, f"gamdl=={version}", target=stage)
            self._pip("check", target=stage)
            executable = stage / "bin" / "gamdl"
            candidate = probe_capabilities(str(executable))
            if candidate.usable and candidate.version == version and self._supports_login(stage):
                # Reserve the rollback link before switching, even if the disk
                # fills or the last verification fails with an exception.
                backup = stage / "previous"
                backup.symlink_to(previous)
                self._activate(executable, stage)
                try:
                    active = probe_capabilities()
                    if active.usable and active.version == version:
                        outcome.gamdl_after = version
                        accepted = True
                        return
                finally:
                    if not accepted:
                        backup.replace(self.active)

            outcome.errors.append(f"gamdl {version} failed its checks.")
            restored = probe_capabilities()
            outcome.gamdl_after = restored.version
            outcome.gamdl_rolled_back = restored.usable and restored.version == outcome.gamdl_before
            if not outcome.gamdl_rolled_back:
                outcome.errors.append("gamdl rollback failed. Rebuild the downloader.")
        finally:
            # Remove failed and superseded installations under this dedicated
            # directory only. The bundled version is outside and always remains.
            if accepted:
                (stage / "previous").unlink(missing_ok=True)
            active = self.active.resolve()
            for release in self.root.glob("release-*") if accepted else (stage,):
                if release not in active.parents and not release.is_symlink():
                    shutil.rmtree(release, ignore_errors=True)

    @staticmethod
    def _supports_login(stage: Path) -> bool:
        """Check the staged SDK in its own interpreter before activating it."""
        worker = Path(__file__).with_name("auth_worker.py")
        try:
            result = subprocess.run(
                [str(stage / "bin" / "python"), "-I", "-B", str(worker), "--check"],
                env=gamdl_env(),
                stdin=subprocess.DEVNULL,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                check=False,
                timeout=30,
            )
            return result.returncode == 0
        except (OSError, subprocess.SubprocessError):
            return False
