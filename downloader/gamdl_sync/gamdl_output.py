"""Read gamdl 5's plain CLI output. Never forward remote text to the activity log.

A skipped item can be a file on disk or a track Apple does not offer. The
summary counts both. Completion lines and the staged playlist distinguish them.
Only the playlist carries positions. Parallel completion order is arbitrary.
"""

from __future__ import annotations

import re
from collections import deque
from dataclasses import dataclass

_FINISHED = re.compile(
    r"Finished: (\d{1,9}) downloaded, (\d{1,9}) overwritten, (\d{1,9}) skipped, "
    r"(\d{1,9}) failed, (\d{1,9}) finalization failures \((\d{1,9}) discovered\)"
)
_ERRORS = re.compile(r"Errors \((\d{1,9})\):")
_SKIP = re.compile(r"↷ .+: skipped \(.*\)$")
_NEEDS_LOGIN = re.compile(
    r"requires an interactive terminal|authentication failed|\bHTTP 401\b|"
    r"session (?:has )?expired|sign[- ]in (?:again )?required",
    re.I,
)


@dataclass(frozen=True)
class Summary:
    downloaded: int
    overwritten: int
    skipped: int
    failed: int
    finalization_failed: int
    discovered: int

    @property
    def complete(self) -> bool:
        return (
            self.discovered > 0
            and self.downloaded + self.overwritten + self.skipped == self.discovered
            and not (self.failed or self.finalization_failed)
        )


def read_summary(line: str) -> Summary | None:
    match = _FINISHED.fullmatch(line)
    return Summary(*map(int, match.groups())) if match else None


class RunReport:
    """Retain bounded diagnostics for classification, never credentials in logs."""

    def __init__(self) -> None:
        self.summary: Summary | None = None
        self.unavailable = 0
        self.empty = False
        self.error_count = 0
        self.errors: deque[str] = deque(maxlen=50)
        self.track_errors: deque[str] = deque(maxlen=50)
        self.needs_login = False
        self.invalid = False
        self._partial = ""

    @property
    def complete(self) -> bool:
        return bool(
            self.summary
            and self.summary.complete
            and not (
                self.empty or self.invalid or self.error_count or self.errors or self.track_errors
            )
        )

    @property
    def discovered(self) -> int:
        return self.summary.discovered if self.summary else 0

    def feed(self, line: str) -> list[str]:
        """Return only a verified numeric summary for logging."""
        line = line.strip()
        if not line:
            return []
        if self._partial:
            line = self._partial + " " + line
            self._partial = ""
        if line.startswith("Finished:"):
            if self.summary:
                self.invalid = True
            summary = read_summary(line)
            if summary:
                self.summary = summary
                return [line]
            if len(line) < 180 and not line.endswith(")"):
                self._partial = line
            else:
                self.invalid = True
        elif line == "No supported media found at this URL.":
            self.empty = True
        elif _SKIP.fullmatch(line) and " → " not in line:
            self.unavailable += 1
        elif match := _ERRORS.fullmatch(line):
            self.error_count += int(match[1])
        elif line.startswith("✗ ") or line.startswith("Error: "):
            # Strip the title. Only infrastructure failures have a source or
            # session label. Never infer song positions from this list.
            label, _, detail = line.removeprefix("✗ ").partition(": ")
            # Titles can contain ": " or "HTTP 401". Only the diagnostic
            # after the final separator can invalidate the Apple sign-in.
            diagnostic = detail.rsplit(": ", 1)[-1][:512]
            detail = detail[:512]
            if label in ("Session", "Source", "Error"):
                self.errors.append(detail)
            else:
                self.track_errors.append(detail)
            if _NEEDS_LOGIN.search(diagnostic):
                self.needs_login = True
        return []

    def close(self) -> None:
        if self._partial:
            self.invalid = True
            self._partial = ""
