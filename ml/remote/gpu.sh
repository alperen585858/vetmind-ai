#!/usr/bin/env bash
# Drive training on the Windows GPU workstation over SSH. See ml/remote/README.md.
#
#   ml/remote/gpu.sh check
#   ml/remote/gpu.sh env   [ENV] [--commit C] [--req PATH]
#   ml/remote/gpu.sh run   NAME [--commit C] [--env ENV] [--resume] -- PYTHON ARGS...
#   ml/remote/gpu.sh status [NAME] | logs NAME [N] | gpu | stop NAME | files NAME
#   ml/remote/gpu.sh fetch NAME [FILE...]
#
# In PYTHON ARGS, {run} is the run folder and {data} the dataset folder on the workstation.
set -euo pipefail

HOST="${VETMIND_GPU_HOST:-vetmind-gpu}"
LOCAL_RUNS="${VETMIND_RUNS_DIR:-$HOME/vetmind-runs}"
TOOL="$(cd "$(dirname "$0")" && pwd)/vmtrain.ps1"
REMOTE_ROOT="C:/vetmind-train"
DEFAULT_ENV="spine"
DEFAULT_REQ="ml/training/spine_seg/requirements.txt"

die() { echo "gpu.sh: $*" >&2; exit 1; }
remote() { ssh "$HOST" "powershell -NoProfile -ExecutionPolicy Bypass -File $REMOTE_ROOT/bin/vmtrain.ps1 $*"; }
push_tool() {
  ssh "$HOST" "powershell -NoProfile -Command \"[void](New-Item -ItemType Directory -Force $REMOTE_ROOT/bin,$REMOTE_ROOT/src)\""
  scp -q "$TOOL" "$HOST:$REMOTE_ROOT/bin/vmtrain.ps1"
}

# Upload ml/ exactly as it is in COMMIT (never the working tree). Prints the full sha.
snapshot() {
  local sha tar
  sha="$(git rev-parse --verify "${1:-HEAD}^{commit}")" || die "unknown commit ${1:-HEAD}"
  if [[ "$sha" == "$(git rev-parse HEAD)" ]] && [[ -n "$(git status --porcelain -- ml)" ]]; then
    echo "note: uncommitted changes under ml/ are NOT included; training uses commit ${sha:0:10}" >&2
  fi
  tar="$(mktemp -t vmsnap).tar"
  git archive --format=tar -o "$tar" "$sha" ml
  scp -q "$tar" "$HOST:$REMOTE_ROOT/src/$sha.tar"
  rm -f "$tar"
  remote snapshot "$sha" >&2
  echo "$sha"
}

cmd="${1:-help}"; shift || true
case "$cmd" in
  check)
    push_tool; remote check ;;
  env)
    envname="$DEFAULT_ENV"; commit=HEAD; req="$DEFAULT_REQ"
    [[ $# -gt 0 && "$1" != --* ]] && { envname="$1"; shift; }
    while [[ $# -gt 0 ]]; do
      case "$1" in
        --commit) commit="$2"; shift 2 ;;
        --req) req="$2"; shift 2 ;;
        *) die "unknown option $1" ;;
      esac
    done
    push_tool; sha="$(snapshot "$commit")"; remote env "$envname" "$sha" "$req" ;;
  run)
    [[ $# -gt 0 ]] || die "run NAME [--commit C] [--env ENV] [--resume] -- ARGS"
    name="$1"; shift; commit=HEAD; envname="$DEFAULT_ENV"; mode=new
    while [[ $# -gt 0 ]]; do
      case "$1" in
        --commit) commit="$2"; shift 2 ;;
        --env) envname="$2"; shift 2 ;;
        --resume) mode=resume; shift ;;
        --) shift; break ;;
        *) die "unknown option $1 (put training arguments after --)" ;;
      esac
    done
    [[ $# -gt 0 ]] || die "no training arguments after --"
    push_tool; sha="$(snapshot "$commit")"
    b64="$(printf '%s' "$*" | base64 | tr -d '\n')"
    remote start "$name" "$sha" "$envname" "$b64" "$mode" ;;
  status) remote status "$@" ;;
  logs) [[ $# -gt 0 ]] || die "logs NAME [N]"; remote logs "$@" ;;
  gpu) remote gpu ;;
  stop) [[ $# -gt 0 ]] || die "stop NAME"; remote stop "$1" ;;
  files) [[ $# -gt 0 ]] || die "files NAME"; remote files "$1" ;;
  fetch)
    [[ $# -gt 0 ]] || die "fetch NAME [FILE...]"
    name="$1"; shift
    [[ "$name" =~ ^[A-Za-z0-9._-]+$ ]] || die "bad run name"
    dest="$LOCAL_RUNS/$name"; mkdir -p "$dest"
    if [[ $# -eq 0 ]]; then
      scp -q -r "$HOST:$REMOTE_ROOT/runs/$name/*" "$dest/"
    else
      for f in "$@"; do scp -q "$HOST:$REMOTE_ROOT/runs/$name/$f" "$dest/"; done
    fi
    chmod 644 "$dest"/* 2>/dev/null || true  # Windows ACLs arrive as odd modes
    (cd "$dest" && ls -l && shasum -a 256 ./*.pt 2>/dev/null || true) ;;
  *) sed -n '2,10p' "$0" ;;
esac
