"""Privacy boundaries for log output and log rotation."""

import logging
import os

import pytest

from gamdl_sync.logging_setup import _PrivateLog, _SanitizingFormatter


def record(message):
    return logging.LogRecord("sync", logging.INFO, "", 0, "%s", (message,), None)


@pytest.mark.parametrize(
    "line",
    [
        "Authorization: Basic private-example",
        "Bearer private-example",
        "Apple Account password: with spaces private-example",
        "media-user-token=private-example",
        "verification code: private-example",
        "Two-factor authentication code: private-example",
        '{"developerToken":"private-example"}',
        '{"musicUserToken":"private-example"}',
        "private-example@example.test",
        "https://files.example.test/private-example?query=123",
        "WEBUI_PASSWORD=private-example",
        "traceline\\n password=private-example",
        "pass\x1b[31mword=private-example",
        '{"client_secret":"private-example"}',
    ],
)
def test_screen_and_disk_never_receive_credentials(line):
    assert _SanitizingFormatter().format(record(line)) == "[private details removed]"


def test_rotation_preserves_permissions_and_readable_status(tmp_path):
    path = tmp_path / "downloader.log"
    path.write_text("")
    path.chmod(0o644)
    handler = _PrivateLog(path, maxBytes=65, backupCount=1)
    handler.setFormatter(_SanitizingFormatter())
    try:
        handler.emit(record("Sign in to Apple Music again in Settings to resume downloads."))
        handler.emit(record("Apple Account password: private-example"))
    finally:
        handler.close()
    assert "Sign in to Apple Music" in (tmp_path / "downloader.log.1").read_text()
    assert path.read_text() == "[private details removed]\n"
    assert all(file.stat().st_mode & 0o777 == 0o600 for file in tmp_path.iterdir())


@pytest.mark.parametrize("link", [os.link, os.symlink])
def test_redirected_log_is_not_opened(tmp_path, link):
    private = tmp_path / "private"
    private.write_text("unchanged")
    path = tmp_path / "downloader.log"
    link(private, path)
    with pytest.raises(OSError):
        _PrivateLog(path)
    assert private.read_text() == "unchanged"
