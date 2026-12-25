"""The public contract of the captured 5.0 output, plus synthetic edge cases."""

from pathlib import Path

import pytest

from gamdl_sync.gamdl_output import RunReport
from gamdl_sync.gamdl_runner import gamdl_env

OUTPUT = Path(__file__).parent / "gamdl_output"
FINISH = "Finished: 0 downloaded, 0 overwritten, 4 skipped, 0 failed, 0 finalization failures (4 discovered)"


def parse(text):
    report = RunReport()
    for line in text.splitlines():
        report.feed(line)
    report.close()
    return report


@pytest.mark.parametrize("name", sorted(p.stem for p in OUTPUT.glob("*.txt")))
def test_cli_output(name):
    report = parse((OUTPUT / f"{name}.txt").read_text())
    assert report.complete == (
        name
        in {
            "ok",
            "legacy",
            "indexed",
            "unindexed",
            "private",
            "private_unindexed",
            "parallel",
            "not_offered",
        }
    )
    assert report.needs_login == (name in {"401", "expired", "not_signed_in"})
    assert report.unavailable == (2 if name == "not_offered" else 0)
    if name in {"legacy", "indexed", "unindexed", "private", "private_unindexed"}:
        assert report.summary.skipped == report.discovered == 4
    elif name == "source":
        assert report.discovered == 2 and report.errors
    elif name == "finalization":
        assert report.summary.finalization_failed == 5 and report.track_errors
    elif name == "refused_after_two":
        assert report.summary.failed == 3 and len(report.track_errors) == 3
    elif name == "empty":
        assert report.empty


def test_rich_wrapped_summary_and_malformed_lines():
    assert parse(FINISH.replace(", 0 failed", ",\n0 failed")).complete
    for text in (
        "",
        FINISH[:-2],
        FINISH + "\n" + FINISH,
        FINISH + "\nErrors (2):",
        FINISH.replace("4 skipped", "3 skipped"),
        FINISH.replace("0 failed", "2 failed"),
    ):
        assert not parse(text).complete


def test_process_environment_is_scoped(monkeypatch):
    for name in (
        "GAMDL_RIP_OVERWRITE",
        "GOOGLE_CLIENT_SECRET",
        "NAVIDROME_PASSWORD",
        "WEBUI_AUTH_TOKEN",
        "PYTHONPATH",
    ):
        monkeypatch.setenv(name, "private-value")
    assert "private-value" not in gamdl_env().values()
    assert "private-value" not in gamdl_env(interactive=True).values()


def test_a_title_cannot_expire_the_session():
    assert not parse("✗ Track: HTTP 401: Apple Music request failed (HTTP 403)").needs_login
    assert parse("✗ Track: Song: Apple Music request failed (HTTP 401)").needs_login
