from gamdl_sync.doctor import _soonest_expiry


def _line(expiry: str) -> str:
    return "\t".join([".apple.com", "TRUE", "/", "TRUE", expiry, "name", "value"])


def test_soonest_expiry_skips_session_cookies_and_dates_not_in_seconds() -> None:
    odd = ["0", "nan", "inf", "1930000000000", "13376000000000000", "soon"]
    assert _soonest_expiry("\n".join(map(_line, odd))) is None
    assert _soonest_expiry("\n".join(map(_line, [*odd, "2000000000", "1900000000"]))) == 1.9e9
