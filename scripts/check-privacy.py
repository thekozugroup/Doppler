"""Check Git, Compose and Docker boundaries with synthetic data only."""

import json
import os
import re
import shutil
import subprocess
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
PRIVATE = (
    ".env",
    ".env.production",
    ".env.local",
    "test.env",
    ".npmrc",
    "apple-auth.json",
    "cookies.txt",
    "AuthKey_example.p8",
    ".session-key",
    "runtime/auth.sock",
    "credentials.json",
    "downloads/song.m4a",
    "trial/config/settings.json",
    "trial/downloads/cover.jpg",
    "webui/downloads/song.m4a",
    "library/Artist/track.m4a",
    "library/Artist/track.lrc",
    "downloader/gamdl_sync/.env.py",
    "webui/app/.env.local.ts",
    "webui/lib/secrets/private.ts",
    "config/bridge/ai.json",
    "config/mcp.json",
    "config/playlist-status.json",
    "config/apple-auth.json.lock",
    "config/apple-auth.json",
    "config/.gamdl/apple-auth.json",
    "config/.gamdl/auth.yml",
    "config/.gamdl/media-v5.sqlite3",
    "config/.download-account.json",
    "config/playlists.txt",
    "config/settings.json",
    "config/logs/downloader.log",
    "compose.override.yaml",
)


def check_git() -> None:
    names = [
        *PRIVATE,
        "webui/.env.staging",
        "webui/.npmrc",
        "webui/public/apple-auth.json",
    ]
    ignored = subprocess.check_output(
        ["git", "check-ignore", "--no-index", *names], cwd=ROOT, text=True
    ).splitlines()
    assert set(ignored) == set(names), f"Git could track {set(names) - set(ignored)}"
    tracked = subprocess.check_output(
        ["git", "ls-files", "-ci", "--exclude-standard"], cwd=ROOT, text=True
    )
    assert not tracked, (
        "Ignored files are tracked. Check git ls-files -ci --exclude-standard locally."
    )


def check_example(file: Path) -> None:
    """Catch local deployment data in the public template, even low-entropy secrets."""
    # All other settings, including newly added credentials, must be blank.
    defaults = {
        "MUSIC_HOST_PATH": "./downloads",
        "BIND_HOST": "127.0.0.1",
        "WEBUI_PORT": "3000",
        "WEBUI_BASE_URL": "http://localhost:3000",
        "FREQUENCY": "3600",
        "OUTPUT_LOCATION": "/data/music",
        "PLAYLIST_M3U_DIR": "/data/music/playlists",
        "SAFE_FILENAMES": "false",
        "AUTO_UPDATE": "true",
        "AUTO_UPDATE_INTERVAL": "86400",
        "AUTO_UPDATE_GAMDL": "true",
        "TZ": "UTC",
        "LOG_LEVEL": "INFO",
    }
    seen = set()
    for line in file.read_text(encoding="utf-8-sig").splitlines():
        if not line.strip() or line.lstrip().startswith("#"):
            continue
        assignment = re.fullmatch(r"([A-Z][A-Z0-9_]*)=(.*)", line)
        if not assignment or assignment[1] in seen:
            raise ValueError("Use one KEY=value line per setting in .env.example.")
        key, value = assignment.groups()
        seen.add(key)
        if value != defaults.get(key, ""):
            raise ValueError(
                "Restore public defaults in .env.example. Use .env for private values."
            )


def check_template_guard(tmp: Path) -> None:
    """Alternate Compose syntax must not bypass the public defaults check."""
    sample = tmp / "test.env"
    for line in (
        "WEBUI_PASSWORD: sample",
        "export\tGOOGLE_CLIENT_SECRET=sample",
        "\ufeffMCP_AUTH_TOKEN=sample",
        "OUTPUT_LOCATION=/sample",
        "PLAYLIST_M3U_DIR=/sample",
        "NEW_OPTION=sample",
        "WEBUI_PASSWORD=\nWEBUI_PASSWORD=",
    ):
        sample.write_text(line, encoding="utf-8")
        try:
            check_example(sample)
        except ValueError:
            continue
        raise AssertionError("The public template check missed an unsafe assignment.")


def check_build_context(tmp: Path, directory: str, source: str) -> None:
    # COPY the filtered context of a disposable checkout. Do not send the
    # developer's actual .env or config to Docker, even if a rule is broken.
    context = tmp / "context"
    context.mkdir(parents=True)
    shutil.copyfile(ROOT / directory / ".dockerignore", context / ".dockerignore")
    for name in (
        *PRIVATE,
        "public/credentials.json",
        "app/.env",
        "app/.env.local.ts",
        "lib/secrets/private.ts",
        "lib/credentials.json.ts",
        "lib/apple-auth.json",
        source,
    ):
        path = context / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text("sample", encoding="utf-8")
    result = tmp / "result"
    subprocess.run(
        [
            "docker",
            "build",
            "-f",
            "-",
            "--output",
            f"type=local,dest={result}",
            str(context),
        ],
        input="FROM scratch\nCOPY . /\n",
        text=True,
        check=True,
    )
    copied = {str(p.relative_to(result)) for p in result.rglob("*") if p.is_file()}
    assert copied == {source}, f"Unexpected build context for {directory}: {copied}"


def check_compose(tmp: Path) -> None:
    shutil.copyfile(ROOT / "compose.yaml", tmp / "compose.yaml")
    allowed = {
        "GOOGLE_CLIENT_SECRET": {"webui", "playlist-sync"},
        "NAVIDROME_PASSWORD": {"gamdl-downloader"},
        "WEBUI_AUTH_TOKEN": {"webui"},
        "MCP_AUTH_TOKEN": {"webui"},
        "WEBUI_PASSWORD": {"webui"},
        "UNRELATED_SECRET": set(),
    }
    (tmp / ".env").write_text(
        "".join(f"{key}=sample-{key}\n" for key in allowed), encoding="utf-8"
    )
    # Never print resolved configuration, even on failure.
    config = subprocess.check_output(
        ["docker", "compose", "-f", "compose.yaml", "config", "--format", "json"],
        cwd=tmp,
        env={
            k: v
            for k, v in os.environ.items()
            if k in {"HOME", "PATH", "DOCKER_HOST", "DOCKER_CONFIG"}
        },
    )
    services = json.loads(config)["services"]
    for key, expected in allowed.items():
        recipients = {
            name
            for name, service in services.items()
            if f"sample-{key}" in json.dumps(service)
        }
        assert recipients == expected, f"Unexpected services for {key}: {recipients}"
    assert services["webui"]["ports"][0]["host_ip"] == "127.0.0.1"
    login_volumes = {
        name: (item["source"], item.get("read_only", False))
        for name, service in services.items()
        for item in service["volumes"]
        if item["target"] == "/run/doppler" or item.get("source") == "doppler-login"
    }
    assert login_volumes == {
        "webui": ("doppler-login", True),
        "gamdl-downloader": ("doppler-login", False),
    }
    assert services["gamdl-downloader"]["environment"]["DOPPLER_WEB_LOGIN"] == "1"
    for name in ("webui", "playlist-sync"):
        assert any(
            item.startswith("/config/.gamdl:ro,") for item in services[name]["tmpfs"]
        )
    assert b"docker.sock" not in config

    # A one-playlist trial must stay separate even when host variables are set.
    for name in ("scripts/trial.sh", "docs/compose.trial.yaml", ".env.example"):
        (tmp / name).parent.mkdir(exist_ok=True)
        shutil.copyfile(ROOT / name, tmp / name)
    trial = subprocess.check_output(
        ["sh", "scripts/trial.sh", "config", "--format", "json"],
        cwd=tmp,
        env={
            **{k: os.environ[k] for k in ("HOME", "PATH")},
            **{key: f"sample-{key}" for key in allowed},
            "MUSIC_HOST_PATH": "/sample-production",
            "COMPOSE_PROJECT_NAME": "gamdl",
            "BIND_HOST": "0.0.0.0",
        },
    )
    assert b"sample-" not in trial
    model = json.loads(trial)
    assert model["name"] == "doppler-trial"
    assert model["services"]["webui"]["environment"]["DOPPLER_TRIAL"] == "1"
    assert model["services"]["gamdl-downloader"]["environment"]["DOPPLER_TRIAL"] == "1"
    assert model["services"]["webui"]["ports"][0]["host_ip"] == "127.0.0.1"
    for service in model["services"].values():
        assert service["image"].startswith("doppler-trial-")
        assert service["container_name"].startswith("doppler-trial-")
        assert "DOPPLER_WEB_LOGIN" not in service["environment"]
        for mount in service["volumes"]:
            assert mount["target"] != "/run/doppler"
            assert mount.get("source") != "doppler-login"
            if mount["type"] == "bind":
                assert Path(mount["source"]).is_relative_to(tmp / "trial")


if __name__ == "__main__":
    check_git()
    check_example(ROOT / ".env.example")
    with tempfile.TemporaryDirectory() as directory:
        tmp = Path(directory)
        check_template_guard(tmp)
        check_compose(tmp)
        for folder, source in (
            (".", "downloader/pyproject.toml"),
            ("webui", "app/page.tsx"),
        ):
            check_build_context(tmp / folder, folder, source)
    print("Private file and environment checks passed.")
