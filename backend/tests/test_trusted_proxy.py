"""docker/trusted-proxy.sh: whose X-Forwarded-For the web server believes (#532)."""

from __future__ import annotations

import os
import shutil
import subprocess
from pathlib import Path

import pytest

SCRIPT = Path(__file__).resolve().parents[2] / "docker" / "trusted-proxy.sh"


def _shell() -> str:
    """On Windows ``sh`` comes with Git and is often not on the PATH."""
    if found := shutil.which("sh"):
        return found
    beside_git = [folder / "bin" / "sh.exe" for folder in Path(shutil.which("git") or "").resolve().parents]
    return next((str(shell) for shell in beside_git if shell.is_file()), "sh")


def _run(tmp_path: Path, proxy: str | None, routes: str = "") -> tuple[int, str | None]:
    conf = tmp_path / "proxy.conf"
    conf.write_text("set_real_ip_from 192.0.2.99;\n", encoding="utf-8")  # left by an earlier start
    env = {**os.environ, "TRUSTED_PROXY_CONF": conf.as_posix()}
    env.pop("VETMIND_TRUSTED_PROXY", None)
    fake_ip = tmp_path / "bin" / "ip"
    fake_ip.parent.mkdir()
    fake_ip.write_text(f"#!/bin/sh\nprintf '{routes}'\n", encoding="utf-8", newline="\n")
    fake_ip.chmod(0o755)
    env["PATH"] = f"{fake_ip.parent}{os.pathsep}{env['PATH']}"
    if proxy is not None:
        env["VETMIND_TRUSTED_PROXY"] = proxy
    done = subprocess.run([_shell(), SCRIPT.as_posix()], env=env, capture_output=True, timeout=30, check=False)
    return done.returncode, conf.read_text(encoding="utf-8") if conf.exists() else None


@pytest.mark.parametrize("proxy", [None, ""])
def test_nobody_is_trusted_by_default(tmp_path: Path, proxy: str | None) -> None:
    assert _run(tmp_path, proxy) == (0, None)


def test_the_named_proxy_is_trusted(tmp_path: Path) -> None:
    code, conf = _run(tmp_path, "10.0.0.5")
    assert code == 0
    assert conf == "set_real_ip_from 10.0.0.5;\nreal_ip_header X-Forwarded-For;\n"


def test_gateway_means_the_docker_host(tmp_path: Path) -> None:
    routes = "default via 172.20.0.1 dev eth0\\n172.20.0.0/16 dev eth0 scope link\\n"
    code, conf = _run(tmp_path, "gateway", routes)
    assert code == 0
    assert conf == "set_real_ip_from 172.20.0.1;\nreal_ip_header X-Forwarded-For;\n"


def test_gateway_without_a_route_stops_the_start(tmp_path: Path) -> None:
    code, conf = _run(tmp_path, "gateway")
    assert code != 0
    assert conf is None


@pytest.mark.parametrize("proxy", ["0.0.0.0", "0.0.0.0/0", "10.0.0.0/8", "proxy.local", "10.0.0.5;", "10.0.0.5\nx"])
def test_anything_wider_or_unreadable_stops_the_start(tmp_path: Path, proxy: str) -> None:
    code, conf = _run(tmp_path, proxy)
    assert code != 0
    assert conf is None
