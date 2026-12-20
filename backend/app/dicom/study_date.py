"""Calendar validation for raw DICOM StudyDate (DA). Keep the source tag intact."""

from datetime import date


def parse_study_date(raw: str | None) -> date | None:
    """Accept only an actual YYYYMMDD date, never roll invalid days into another month."""
    if raw is None or len(raw) != 8 or not raw.isascii() or not raw.isdigit():
        return None
    try:
        return date(int(raw[:4]), int(raw[4:6]), int(raw[6:]))
    except ValueError:
        return None
