"""Read multipart uploads with per-request limits (DICOM study, clinical documents)."""

from __future__ import annotations

from fastapi import HTTPException, UploadFile

from app.http_errors import api_error

_TOO_LARGE = 413  # Content Too Large (constant name differs across Starlette versions)


def _too_large(code: str, message: str, **params: object) -> HTTPException:
    return HTTPException(status_code=_TOO_LARGE, detail=api_error(code, message, **params))


def check_file_count(files: list[UploadFile], max_files: int) -> None:
    if len(files) > max_files:
        raise _too_large("upload_too_many_files", f"Too many files (max {max_files}).", max_files=max_files)


async def read_uploads(
    files: list[UploadFile],
    *,
    max_files: int,
    max_file_bytes: int,
    max_total_bytes: int | None = None,
    default_name: str,
) -> list[tuple[str, bytes]]:
    """``[(filename, bytes)]``; 413 as soon as a file, the count or the total is over its limit.

    Each file is read at most one byte past ``max_file_bytes``: an oversized file is never
    loaded whole.
    """
    check_file_count(files, max_files)
    out: list[tuple[str, bytes]] = []
    total = 0
    for number, upload in enumerate(files, start=1):
        data = await upload.read(max_file_bytes + 1)
        if len(data) > max_file_bytes:
            # The file's position, not its name: names can carry the patient's name.
            raise _too_large(
                "upload_file_too_large", f"File {number} exceeds {max_file_bytes // (1024 * 1024)} MB.", limit_mb=max_file_bytes // (1024 * 1024)
            )
        total += len(data)
        if max_total_bytes is not None and total > max_total_bytes:
            raise _too_large(
                "upload_total_too_large",
                f"Total upload exceeds {max_total_bytes // (1024 * 1024)} MB.",
                limit_mb=max_total_bytes // (1024 * 1024),
            )
        out.append((upload.filename or default_name, data))
    return out
