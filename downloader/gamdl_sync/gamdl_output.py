"""Reading what gamdl prints.

gamdl ends with exit code 0 whatever happened to a playlist, so its output is the
only account of a run. What matters in it, as gamdl 3.9.1 prints it:

* ``[INFO ] [Track 3/- ] Downloading "Title"`` starts a track. A playlist has no
  total, so a dash stands in its place.
* ``[ERROR ] [Track 3/- ] Error downloading "Title"`` is a track that failed. The
  exception is printed *before* that line, as a traceback.
* The same line for a track that was never started is the playlist itself: gamdl
  could not read it, and calls it track 1, "Unknown Title".
* ``[WARNING ] [Track 3/- ] Skipping "Title": reason`` is a track that was left
  out: it is on disk already, Apple does not offer it, or a tool is missing.
* ``CRITICAL``, or an error on a ``URL`` line, ends the run.

The recorded outputs in ``tests/gamdl_output`` are the reference.
"""

from __future__ import annotations

import re
from collections import deque

__all__ = ["RunReport"]

_LEVEL_RE = re.compile(r"^\[(\w+)\s+[\d:]+\]\s*(?:\[(URL|Track)\s+(\d+)\s*/[^\]]*\]\s*)?")
_FAILED_RE = re.compile(r'^Error downloading "(.*)"$')
_SKIPPED_RE = re.compile(r'^Skipping "(.*?)": (?=Media |Requested |Required |Decryption )(.*)$')
_NOT_OFFERED = ("Media is not streamable", "Requested format is not", "Decryption is not")
_NO_TOOL = "Required dependency not found"
#: The title or link gamdl puts first. A song can be called "Cookies & Cream".
_SUBJECT_RE = re.compile(r'\b(Error (?:downloading|processing)) ".*?"(?=:|$)', re.I)
_NO_ERRORS = "Finished with 0 error(s)"
_TRACEBACK = "Traceback (most recent call last):"
#: How much of an exception is kept. One can hold a whole answer of Apple's.
_CAUSE_LENGTH = 300


class RunReport:
    """What happened to a playlist and its tracks, from gamdl's lines."""

    def __init__(self) -> None:
        #: Tracks gamdl started on, by their place in the playlist.
        self.started: set[int] = set()
        #: Tracks that failed: place and title.
        self.failed: dict[int, str] = {}
        #: Tracks Apple does not offer.
        self.not_offered: set[int] = set()
        #: Tracks left out because a tool is not installed: place and title.
        self.no_tool: dict[int, str] = {}
        #: Whether gamdl stopped working on the playlist itself.
        self.gave_up = False
        #: What was said about the playlist, about its tracks, and outside the log.
        self.errors: deque[str] = deque(maxlen=50)
        self.track_errors: deque[str] = deque(maxlen=50)
        self.other: deque[str] = deque(maxlen=50)
        self._causes: list[str] | None = None
        self._indented = False

    def feed(self, line: str) -> list[str]:
        """Take in one line. Returns what belongs in the activity log for it."""
        said = _LEVEL_RE.match(line)
        if not said:
            if line == _TRACEBACK:
                self._causes = self._causes or []
                self._indented = False
                return []
            if self._causes is None:
                if line.strip():
                    self.other.append(line)
                return [line]
            # The exception is the line after the indented ones. The rest of a
            # traceback is about gamdl's code and says nothing to a person.
            indented = line.startswith(" ")
            if self._indented and line.strip() and not indented:
                self._causes.append(line.strip()[:_CAUSE_LENGTH])
            self._indented = indented
            return []

        causes, self._causes = self._causes or [], None
        level, scope, number = said[1], said[2], int(said[3] or 0)
        text = line[said.end() :]
        if level == "CRITICAL" or (level == "ERROR" and scope != "Track"):
            self.gave_up = True
            self._note(self.errors, text, causes)
        elif level == "ERROR":
            failed = _FAILED_RE.match(text)
            if number in self.started:
                self.failed[number] = failed[1] if failed else ""
                self._note(self.track_errors, text, causes)
            else:
                self.gave_up = True
                self._note(self.errors, text, causes)
        elif scope == "Track" and text.startswith("Downloading "):
            self.started.add(number)
        elif scope == "Track" and level == "WARNING" and (skipped := _SKIPPED_RE.match(text)):
            if skipped[2].startswith(_NOT_OFFERED):
                self.not_offered.add(number)
            elif skipped[2].startswith(_NO_TOOL):
                self.no_tool[number] = skipped[1]
        elif text == _NO_ERRORS:
            # Every good run ends with it. It would be found by a search for "error".
            return []
        # On one line, so whoever searches the log finds the track with its reason.
        return [" | ".join([line, *causes[-1:]])]

    def close(self) -> list[str]:
        """Take in the end of the output. A traceback at the end ended gamdl."""
        causes, self._causes = self._causes or [], None
        self.errors.extend(causes)
        return causes[-1:]

    @staticmethod
    def _note(where: deque[str], text: str, causes: list[str]) -> None:
        # Together, so the last thing noted is the last thing that went wrong.
        where.append(" | ".join([_SUBJECT_RE.sub(r"\1", text), *causes]))
