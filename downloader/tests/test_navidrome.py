"""The Navidrome rescan hook: optional, quiet, and never fatal."""

from __future__ import annotations

import hashlib
import io
import json
import urllib.error
from pathlib import Path
from urllib.parse import parse_qs, urlparse

from gamdl_sync import navidrome

ENV = {
    "NAVIDROME_URL": "http://navidrome:4533/",
    "NAVIDROME_USER": "me",
    "NAVIDROME_PASSWORD": "pw",
}


class _Reply(io.BytesIO):
    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False


def test_unconfigured_does_nothing():
    called = []
    assert navidrome.configured({}) is False
    assert navidrome.trigger_scan({}, opener=lambda *a, **k: called.append(a)) is False
    assert called == []


def test_scan_uses_token_auth_and_never_sends_the_password():
    seen = {}

    def opener(url, timeout):
        seen["url"] = url
        return _Reply(json.dumps({"subsonic-response": {"status": "ok"}}).encode())

    assert navidrome.trigger_scan(ENV, opener=opener) is True
    parsed = urlparse(seen["url"])
    query = parse_qs(parsed.query)
    assert parsed.path == "/rest/startScan"
    assert "pw" not in seen["url"]
    assert query["t"][0] == hashlib.md5(("pw" + query["s"][0]).encode()).hexdigest()


def test_failures_are_reported_as_false_not_raised():
    def down(url, timeout):
        raise urllib.error.URLError("refused")

    def refused(url, timeout):
        body = {
            "subsonic-response": {
                "status": "failed",
                "error": {"message": "Wrong username or password"},
            }
        }
        return _Reply(json.dumps(body).encode())

    assert navidrome.trigger_scan(ENV, opener=down) is False
    assert navidrome.trigger_scan(ENV, opener=refused) is False
    assert navidrome.trigger_scan({**ENV, "NAVIDROME_PASSWORD": ""}, opener=down) is False
    assert navidrome.trigger_scan({**ENV, "NAVIDROME_URL": "file:///etc"}, opener=down) is False


def test_signature_changes_when_a_playlist_file_does(tmp_path: Path):
    empty = navidrome.library_signature(tmp_path)
    (tmp_path / "Rock.m3u8").write_text("#EXTM3U\n", encoding="utf-8")
    one = navidrome.library_signature(tmp_path)
    (tmp_path / "Rock.m3u8").write_text("#EXTM3U\na.m4a\n", encoding="utf-8")
    assert empty != one != navidrome.library_signature(tmp_path)
    assert navidrome.library_signature(tmp_path / "missing") == ()
