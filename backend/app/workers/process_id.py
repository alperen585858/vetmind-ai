"""Names this process, and tells whether another process of this host is gone.

Imports nothing of the app, so the slot counter and the heartbeat can both use it.
"""

from __future__ import annotations

import os
import socket
import sys
import uuid

_HOST = socket.gethostname()[:40]
_START = uuid.uuid4().hex[:8]
INSTANCE_ID = f"{_HOST}:{os.getpid()}:{_START}"


def _windows_pid_exists(pid: int) -> bool:
    """``os.kill(pid, 0)`` only asks on POSIX; on Windows signal 0 is Ctrl+C, sent to the process."""
    if sys.platform != "win32":
        raise RuntimeError("Windows only")
    import ctypes

    synchronize, invalid_parameter, wait_timeout = 0x00100000, 87, 0x102
    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel32.OpenProcess.restype = ctypes.c_void_p
    kernel32.WaitForSingleObject.argtypes = [ctypes.c_void_p, ctypes.c_ulong]
    kernel32.CloseHandle.argtypes = [ctypes.c_void_p]
    handle = kernel32.OpenProcess(synchronize, False, pid)
    if not handle:
        return ctypes.get_last_error() != invalid_parameter  # any other error: it exists, not ours to open
    try:
        # A finished process keeps its pid while somebody holds a handle to it.
        return kernel32.WaitForSingleObject(handle, 0) == wait_timeout
    finally:
        kernel32.CloseHandle(handle)


def this_process() -> str:
    """``INSTANCE_ID``, but right in a forked child too (an RQ worker forks one per job)."""
    return f"{_HOST}:{os.getpid()}:{_START}"


def pid_exists(pid: int) -> bool:
    if sys.platform == "win32":
        return _windows_pid_exists(pid)
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except OSError:
        return True  # exists, owned by another user
    return True


def host_of(instance_id: str) -> str:
    return instance_id.rsplit(":", 2)[0]


def process_exited(instance_id: str | None, *, me: str) -> bool:
    """True when ``instance_id`` ran on this host and its process no longer exists.

    Asked of the operating system, not of a beat: a live process whose beat stalls is not exited,
    and after a quick restart the killed process is gone before its last beat goes stale. A
    restarted container gives the new process the old pid: an id with our pid that is not ours
    is that earlier process (so replicas need host names of their own). Another host's process, an unreadable id or ``me``: False.
    """
    parts = (instance_id or "").rsplit(":", 2)
    if len(parts) != 3 or instance_id == me or parts[0] != _HOST:
        return False
    try:
        pid = int(parts[1])
    except ValueError:
        return False
    return pid > 0 and (pid == os.getpid() or not pid_exists(pid))
