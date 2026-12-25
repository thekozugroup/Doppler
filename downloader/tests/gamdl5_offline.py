"""Exercise the installed CLI without a real account, network or media.

Run as a standalone script inside the downloader image with --network none.
Only --record writes snapshots. Never use a real configuration directory.
"""

from __future__ import annotations

import asyncio
import io
import os
import secrets
import struct
import sys
import tempfile
import threading
from contextlib import redirect_stderr
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock, patch

from gamdl_sync import account, auth_worker, daemon
from gamdl_sync.config import Settings
from gamdl_sync.gamdl_runner import GamdlCapabilities, GamdlResult, build_args
from gamdl_sync.media_index import index_library

URL = "https://embed.music.apple.com/us/playlist/example/pl.u-Example123?i=42#top"
PRIVATE_URL = "https://music.apple.com/library/playlist/p.Example123?l=en#top"
FILES = [f"Artist/Album/{n:02} Song {n}.m4a" for n in range(1, 6)]
SCENARIOS = {
    "ok": 0,
    "parallel": 0,
    "indexed": 0,
    "legacy": 0,
    "private": 0,
    "private_unindexed": 0,
    "unindexed": 0,
    "not_offered": 0,
    "empty": 1,
    "not_signed_in": 1,
    "401": 1,
    "404": 1,
    "429": 1,
    "offline": 1,
    "no_subscription": 1,
    "refused_all": 1,
    "refused_after_two": 1,
    "offline_after_two": 1,
    "source": 1,
    "finalization": 1,
    "expired": 1,
    "busy": 1,
}


def deny_network(event, _args):
    if event in {"socket.connect", "socket.getaddrinfo", "socket.sendto"}:
        raise AssertionError("Network access in offline test")


def exercise_auth(config: Path) -> None:
    """Exercise the installed Click commands and masked callbacks without Apple."""
    from click.testing import CliRunner
    from gamdl.api import AppleMusicApi
    from gamdl.cli import session
    from gamdl.cli.main import main

    auth_worker.check_api(AppleMusicApi)
    private = config / ".gamdl"
    snapshot = private / "apple-auth.json"
    prompts = []
    responses = [secrets.token_hex(12) for _ in range(3)]
    cancelled = False

    async def ask(label, *, password):
        prompts.append((label, password))
        if cancelled and password:
            raise KeyboardInterrupt
        return responses[len(prompts) - 1]

    async def connect(path, *, get_credentials, get_2fa_code, sign_in_again, **_):
        assert Path(path) == snapshot and sign_in_again
        snapshot.write_text('{"device":true}')
        assert await get_credentials() == tuple(responses[:2])
        assert await get_2fa_code() == responses[2]
        return AsyncMock()

    async def logout(path):
        assert Path(path) == snapshot and snapshot.is_file()
        return True

    def invoke(args, *, env, check):
        assert args[0] == "gamdl" and not check
        result = CliRunner().invoke(main, args[1:], prog_name="gamdl", catch_exceptions=False)
        for response in responses:
            assert response not in result.output and response not in args
            assert response not in env.values()
        return SimpleNamespace(returncode=result.exit_code)

    with (
        redirect_stderr(io.StringIO()) as errors,
        patch.object(sys.stdin, "isatty", return_value=True),
        patch.object(sys.stdout, "isatty", return_value=True),
        patch.object(account, "subprocess", SimpleNamespace(run=invoke)),
        patch.object(AppleMusicApi, "from_apple_auth", connect),
        patch.object(AppleMusicApi, "logout_apple_auth", logout),
        patch.object(session, "ask_text", ask),
    ):
        assert account.authenticate(config) == 0
        assert account.status(config) == "signed-in"
        assert prompts == [
            ("Apple Account email:", False),
            ("Password:", True),
            ("Two-factor authentication code:", True),
        ]
        assert str(snapshot) in (private / "auth.yml").read_text()
        assert account.authenticate(config, logout=True) == 0
        assert snapshot.exists() and account.status(config) == "required"
        prompts.clear()
        cancelled = True
        assert account.authenticate(config) == 1
        assert len(prompts) == 2 and account.status(config) == "required"
        assert all(response not in errors.getvalue() for response in responses)

    assert private.stat().st_mode & 0o777 == 0o700
    for path in config.rglob("*"):
        if path.is_file():
            assert path.stat().st_mode & 0o777 == 0o600
            assert all(value.encode() not in path.read_bytes() for value in responses)
    print("auth, logout and cancellation passed")


def exercise(case: str, root: Path, record: bool) -> None:
    # The unit test job intentionally does not install gamdl.
    from click.testing import CliRunner
    from gamdl.api import (
        AppleStoreError,
        GamdlApiResponseError,
        GamdlAuthenticationError,
        GamdlTransportError,
    )
    from gamdl.cli.commands import runner
    from gamdl.cli.main import main
    from gamdl.download import Tags
    from gamdl.download.playlist import PlaylistWriter
    from gamdl.media.enums import SelectionKind
    from gamdl.media.models import MediaSource
    from gamdl.media.url import AppleMusicUrlInfo

    music = root / "music"
    music.mkdir(exist_ok=True)
    playlist = music / "playlists" / "Sample.m3u8"
    private = case in ("private", "private_unindexed")
    url = PRIVATE_URL if private else URL
    playlist_id = "p.Example123" if private else "pl.u-Example123"
    repeated = private or case in ("parallel", "indexed", "unindexed", "legacy")
    order = [1, 2, 3, 2] if repeated else [1, 2, 3, 4, 5]
    before = {}
    if case in ("indexed", "unindexed"):
        before = {path: path.stat().st_mtime_ns for path in music.rglob("*.m4a")}
        assert len(before) == 3
        playlist.unlink()  # Each pass must write all its entries from scratch.
    if case == "legacy" or private:
        # Minimal MP4 metadata only. No audio, video or credentials. The old
        # paths for catalog songs deliberately disagree with the templates.
        # Private library IDs differ from catalog tags. Keep the old paths.
        def atom(tag, data):
            return struct.pack(">I4s", len(data) + 8, tag) + data

        for n in range(1, 4):
            item = atom(b"cnID", atom(b"data", struct.pack(">III", 21, 0, n)))
            header = atom(b"mvhd", bytes(12) + struct.pack(">I", 1000) + bytes(84))
            tags = atom(b"udta", atom(b"meta", bytes(4) + atom(b"ilst", item)))
            path = music / (FILES[n - 1] if private else f"legacy-{n}.m4a")
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(
                atom(b"ftyp", b"M4A " + bytes(4) + b"M4A isom") + atom(b"moov", header + tags)
            )
            before[path] = path.stat().st_mtime_ns
        assert index_library(root, music, threading.Event())
    api = SimpleNamespace(active_subscription=True, storefront="us")
    collection = SimpleNamespace(
        get_metadata=AsyncMock(
            return_value=SimpleNamespace(title="Sample", artist="Example", id=playlist_id)
        )
    )
    first_blocked = asyncio.Event()
    prepared = []

    async def authenticate(*_args, **_kwargs):
        if case == "401":
            raise GamdlApiResponseError("", status_code=401)
        if case == "expired":
            raise GamdlAuthenticationError("")
        if case == "busy":
            raise AppleStoreError("Another process is using this Apple Account device.")
        if case == "no_subscription":
            raise AppleStoreError("No active Apple Music subscription")
        return api

    async def resolve(_self, _url):
        if case == "empty":
            return
        if case in {"404", "429"}:
            raise GamdlApiResponseError("", status_code=int(case))
        if case == "offline":
            raise GamdlTransportError("")
        for i, num in enumerate(order):
            if case == "source" and i == 2:
                raise GamdlTransportError("")
            song = runner.Song(
                f"i.{num}" if private else str(num),
                api=api,
                is_library=private,
                metadata={"attributes": {"name": f"Song {num}"}},
            )
            song.source = MediaSource(
                SelectionKind.PLAYLIST_TRACKS.value, playlist_id, i, collection
            )
            song.is_uploaded = AsyncMock(return_value=False)
            song.get_stream = AsyncMock(
                return_value=SimpleNamespace(codec=runner.SongCodec("aac-web"))
            )
            yield song

    async def tags(_self, media, **_kwargs):
        n = int(media.id.removeprefix("i."))
        if case == "not_offered" and n in {2, 4}:
            raise runner.MediaNotStreamableError("")
        if case == "refused_all" or (case == "refused_after_two" and n > 2):
            raise GamdlApiResponseError("", status_code=403)
        if case == "offline_after_two" and n > 2:
            raise GamdlTransportError("")
        return Tags(
            title=f"Song {n}",
            album="Album",
            artist="Artist",
            album_artist="Artist",
            track_number=n,
            disc_number=1,
            disc_total=1,
        )

    async def prepare(_self, media, directory, **kwargs):
        if before:
            raise AssertionError("Tried to download an existing file")
        if case == "parallel" and media.id == "1":
            await asyncio.wait_for(first_blocked.wait(), timeout=5)
        prepared.append(media.id)
        if media.id == "2":
            first_blocked.set()
        path = directory / "fixture"
        path.write_text("placeholder " + media.id)
        return SimpleNamespace(
            path=path,
            methods=(),
            cover_bytes=None,
            resolved_tags=kwargs["resolved_tags"],
            codec=runner.SongCodec("aac-web"),
        )

    settings = Settings(
        output_location=str(music),
        temp_path=str(root / "tmp"),
        playlist_m3u_dir=str(playlist.parent),
        download_lyrics=False,
        concurrency=2,
    )
    args = build_args(
        settings,
        url,
        config_dir=root,
        playlist_folder_template="playlists",
        playlist_file_template="Sample",
        caps=GamdlCapabilities.permissive(),
    )
    parsed = AppleMusicUrlInfo.parse(args[-1])
    assert parsed.kind == "playlist" and parsed.media_id == playlist_id
    assert parsed.is_library == private and parsed.sub_id is None
    assert "?" not in args[-1] and "#" not in args[-1]
    # Keep the real CLI, mapping of settings, concurrency, path checks, media
    # index, publication, playlist writer, error formatter and return codes.
    with (
        patch.object(
            runner,
            "_authenticate",
            runner._authenticate if case == "not_signed_in" else authenticate,
        ),
        patch.object(runner, "warn_content_restrictions", Mock()),
        patch.object(runner, "create_drm", AsyncMock(return_value=None)),
        patch.object(runner, "warn_high_resolution_security", AsyncMock()),
        patch.object(runner.MediaResolver, "from_url", resolve),
        patch.object(runner.TagResolver, "get_tags", tags),
        patch.object(runner.Downloader, "_prepare_file", prepare),
        patch.object(
            PlaylistWriter,
            "add",
            Mock(side_effect=PermissionError()) if case == "finalization" else PlaylistWriter.add,
        ),
    ):
        if repeated:
            # Drive the full daemon staging and publication path. Only the
            # subprocess boundary changes so the stubs stay in effect.
            def invoke(argv, *, on_line, **_kwargs):
                nonlocal result
                if case in {"unindexed", "private_unindexed"}:
                    argv.insert(-1, "--no-database")
                result = CliRunner().invoke(main, argv, prog_name="gamdl", catch_exceptions=False)
                for line in result.output.splitlines():
                    on_line(line)
                return GamdlResult(result.exit_code, [])

            agent = daemon.Daemon(daemon.Paths(root))
            with patch.object(daemon, "run_gamdl", invoke):
                outcome = agent.sync_one(settings, url, "Sample")
            assert outcome.status == "complete" and outcome.available == 4, (case, outcome)
            assert "#PLAYLIST:Sample" in playlist.read_text()
            assert playlist.stat().st_mode & 0o777 == 0o644
        else:
            result = CliRunner().invoke(main, args, prog_name="gamdl", catch_exceptions=False)
    output = result.output.replace(str(root), "/sample")
    assert result.exit_code == SCENARIOS[case], (case, result.exit_code, output)
    if repeated:
        entries = [
            line for line in playlist.read_text().splitlines() if line and not line.startswith("#")
        ]
        files = [f"legacy-{n}.m4a" for n in range(1, 4)] if case == "legacy" else FILES
        assert entries == ["../" + files[i - 1] for i in order], (case, entries)
        if before:
            assert "4 skipped" in output
            assert all(path.stat().st_mtime_ns == stamp for path, stamp in before.items())
        else:
            assert prepared[0] == "2"
            assert (root / ".gamdl" / "media-v5.sqlite3").is_file()
    if case == "not_signed_in":
        assert "requires an interactive terminal" in output
    if record:
        (Path(__file__).parent / "gamdl_output" / f"{case}.txt").write_text(
            output, encoding="utf-8"
        )
    print(case, "passed")


if __name__ == "__main__":
    sys.addaudithook(deny_network)
    with tempfile.TemporaryDirectory() as directory:
        root = Path(directory)
        executable_path = os.environ["PATH"]
        os.environ.clear()
        os.environ.update(
            PATH=executable_path, HOME=directory, NO_COLOR="1", TERM="dumb", COLUMNS="1024"
        )
        exercise_auth(root / "account")
        for case in SCENARIOS:
            folder = root / ("parallel" if case in {"indexed", "unindexed"} else case)
            folder.mkdir(exist_ok=True)
            exercise(case, folder, sys.argv[1:] == ["--record"])
