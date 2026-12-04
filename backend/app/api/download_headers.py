"""ASCII-safe download headers with UTF-8 filename preservation."""

import re
from urllib.parse import quote


def attachment_header(filename: str) -> str:
    # Strip both platform path separators and HTTP control characters.
    name = re.split(r"[/\\]", filename)[-1]
    name = re.sub(r"[\x00-\x1f\x7f]", "", name).strip()
    if name in ("", ".", ".."):
        name = "download.dcm"
    fallback = re.sub(r'[^A-Za-z0-9._ -]', '_', name)
    return f'attachment; filename="{fallback}"; filename*=UTF-8\'\'{quote(name, safe="")}'
