"""Command-line entry point: ``python -m gamdl_sync``."""

from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path

from . import __version__
from .account import authenticate
from .config import load_settings
from .control import SYNC_NOW, ControlChannel
from .daemon import Daemon, Paths
from .gamdl_runner import GAMDL_REQUIREMENT, probe_capabilities
from .logging_setup import setup_logging
from .state import ConfigReadError
from .web_login import serve


def become_daemon_user() -> None:
    """Run as PUID:PGID, as the entrypoint starts the daemon.

    ``docker compose exec`` starts a command as root. As root every folder looks
    writable, and a file it leaves in the config folder can be out of the
    daemon's reach.
    """
    uid, gid = os.environ.get("PUID", ""), os.environ.get("PGID", "")
    if not (uid or gid) or os.getuid() != 0:
        return
    try:
        user, group = int(uid or 1000), int(gid or 1000)
        if user < 0 or group < 0:
            raise ValueError("IDs cannot be negative")
        os.setgroups([group])
        os.setgid(group)
        os.setuid(user)
    except (ValueError, OSError, OverflowError) as exc:
        print(f"could not run as PUID {uid or 1000}, PGID {gid or 1000}: {exc}", file=sys.stderr)
        raise SystemExit(1) from exc
    # Root's home is not readable by this user.
    os.environ["HOME"] = "/"


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        prog="doppler",
        description="Keep Apple Music playlists mirrored to a local library.",
    )
    parser.add_argument(
        "--config-dir",
        default=os.environ.get("CONFIG_DIR", "/config"),
        help="directory holding settings and state",
    )
    parser.add_argument("--log-level", default=None, help="DEBUG, INFO, WARNING or ERROR")
    parser.add_argument("--version", action="version", version=f"Doppler {__version__}")

    sub = parser.add_subparsers(dest="command")
    sub.add_parser("run", help="run the sync daemon (default)")
    sub.add_parser("auth", help="sign in to Apple Music for downloads")
    sub.add_parser("logout", help="remove the local Apple Music download session")
    sub.add_parser("sync-now", help="ask a running daemon to start a cycle immediately")
    sub.add_parser("show-config", help="print the effective configuration and exit")
    sub.add_parser(
        "doctor", help="check the environment and report anything that would break a sync"
    )

    sub.add_parser(
        "check-gamdl", help="fail unless the installed gamdl has every option a download needs"
    )

    args = parser.parse_args(argv)
    paths = Paths(config_dir=Path(args.config_dir))
    if args.command not in (None, "run"):
        become_daemon_user()

    if args.command in ("auth", "logout"):
        return authenticate(paths.config_dir, logout=args.command == "logout")

    if args.command == "check-gamdl":
        # For the image build and the workflows: a gamdl that runs is not enough.
        caps = probe_capabilities()
        if not caps.usable:
            print(f"{caps.problem}. This project needs {GAMDL_REQUIREMENT}.", file=sys.stderr)
            return 1
        print(f"gamdl {caps.version} has every option a download needs")
        return 0

    if args.command == "sync-now":
        ControlChannel(paths.control).emit(SYNC_NOW)
        print("requested an immediate sync")
        return 0

    if args.command == "show-config":
        try:
            settings = load_settings(paths.settings)
        except ConfigReadError as exc:
            print(exc, file=sys.stderr)
            return 1
        print(json.dumps(settings.to_json(), indent=2, ensure_ascii=False))
        return 0

    setup_logging(paths.logs, level=args.log_level)

    if args.command == "doctor":
        from .doctor import run_doctor

        return run_doctor(paths)

    with serve(paths.config_dir):
        return Daemon(paths).run()


if __name__ == "__main__":
    sys.exit(main())
