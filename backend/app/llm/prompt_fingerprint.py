"""Content fingerprint of a prompt module.

A prompt's name (``vetmind-report-v5``) is chosen by hand and was kept while its text changed
many times. The fingerprint changes with every edit of the module that builds the prompt, so a
stored draft or model run says exactly which prompt text produced it.
"""

from __future__ import annotations

import hashlib
import inspect
from types import ModuleType


def module_fingerprint(module: ModuleType, *, length: int = 12) -> str:
    """First ``length`` hex chars of the SHA-256 of the module's source code."""
    try:
        source = inspect.getsource(module)
    except (OSError, TypeError):
        # No source on disk (e.g. a compiled-only install): fall back to its string constants.
        source = "\n".join(
            f"{name}={value}" for name, value in sorted(vars(module).items()) if isinstance(value, str)
        )
    return hashlib.sha256(source.encode("utf-8")).hexdigest()[:length]
