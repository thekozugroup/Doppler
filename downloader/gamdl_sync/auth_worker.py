"""One short-lived sign-in in the selected gamdl environment.

The daemon starts this script with an inherited Unix socket. The credentials
never pass through command arguments, environment variables, files or logs.
This process imports the same API and uses the same callbacks as gamdl auth.
"""

from __future__ import annotations

import asyncio
import inspect
import json
import logging
import re
import resource
import socket
import sys
from pathlib import Path
from typing import Any


def check_api(api: Any) -> None:
    """Verify the public callbacks without opening an account or a connection."""
    for method in (api.from_apple_auth, api.logout_apple_auth):
        if not inspect.iscoroutinefunction(method):
            raise TypeError
    inspect.signature(api.from_apple_auth).bind(
        Path("unused"), get_credentials=None, get_2fa_code=None, sign_in_again=True
    )
    inspect.signature(api.logout_apple_auth).bind(Path("unused"))


async def exchange(api: Any, channel: socket.socket, session: Path, *, logout: bool) -> None:
    if logout:
        await api.logout_apple_auth(session)
        return
    requested = False
    verified = False

    async def credentials() -> tuple[str, str]:
        nonlocal requested
        if requested:
            raise ValueError
        requested = True
        frame = stream.readline(8193)
        if not frame.endswith(b"\n"):
            raise ValueError
        values = json.loads(frame)
        if (
            not isinstance(values, list)
            or len(values) != 2
            or not all(isinstance(value, str) and value for value in values)
            or not values[0].strip()
            or any(re.search(r"[\x00\r\n]", value) for value in values)
        ):
            raise ValueError
        return values[0].strip(), values[1]

    async def code() -> str:
        nonlocal verified
        if not requested or verified:
            raise ValueError
        verified = True
        channel.sendall(b"2")
        value = stream.readline(8)
        if not re.fullmatch(rb"[0-9]{6}\n", value):
            raise ValueError
        return value[:-1].decode("ascii")

    channel.settimeout(120)
    with channel.makefile("rb") as stream:
        async with await api.from_apple_auth(
            session, get_credentials=credentials, get_2fa_code=code, sign_in_again=True
        ):
            if not requested:
                raise ValueError


def main() -> int:
    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    logging.disable(logging.CRITICAL)
    try:
        from gamdl.api import AppleMusicApi

        check_api(AppleMusicApi)
        if sys.argv[1:] == ["--check"]:
            return 0
        if len(sys.argv) != 4 or sys.argv[3] not in ("auth", "logout"):
            return 1
        with socket.socket(fileno=int(sys.argv[1])) as channel:
            asyncio.run(
                exchange(AppleMusicApi, channel, Path(sys.argv[2]), logout=sys.argv[3] == "logout")
            )
    except Exception:
        # Exceptions from a provider may contain identifiers or credentials.
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
