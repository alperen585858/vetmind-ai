"""What is needed to reproduce a training run: seed, code version, input and output hashes,
package versions. Paths are kept out (they name a person's machine)."""

from __future__ import annotations

import hashlib
import platform
import subprocess
from importlib import metadata
from pathlib import Path


def file_sha256(path: Path) -> str | None:
    if not path.is_file():
        return None
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def _git(repo: Path, *args: str) -> str | None:
    try:
        out = subprocess.run(
            ["git", "-C", str(repo), *args], check=False, capture_output=True, text=True, timeout=10
        )
    except (OSError, subprocess.SubprocessError):
        return None
    return out.stdout.strip() if out.returncode == 0 else None


def _version(dist: str) -> str | None:
    try:
        return metadata.version(dist)
    except metadata.PackageNotFoundError:
        return None


def reproducibility_block(
    *, seed: int, split_salt: str | None, inputs: list[Path], checkpoint: Path, repo: Path
) -> dict:
    status = _git(repo, "status", "--porcelain")
    return {
        "seed": seed,
        "split_salt": split_salt,
        "git_commit": _git(repo, "rev-parse", "HEAD"),
        "git_dirty": bool(status) if status is not None else None,
        "inputs": [{"name": p.name, "sha256": file_sha256(p)} for p in inputs],
        "checkpoint_sha256": file_sha256(checkpoint),
        "python": platform.python_version(),
        "packages": {d: _version(d) for d in ("torch", "numpy", "pydicom", "monai")},
    }
