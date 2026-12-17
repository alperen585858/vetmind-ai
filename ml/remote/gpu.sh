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

HOST="${VM_GPU_HOST:-vetmind-gpu}"
LOCAL_RUNS="${VM_RUNS_DIR:-$HOME/vetmind-runs}"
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
  local sha tar tmp
  sha="$(git rev-parse --verify "${1:-HEAD}^{commit}")" || die "unknown commit ${1:-HEAD}"
  if [[ "$sha" == "$(git rev-parse HEAD)" ]] && [[ -n "$(git status --porcelain -- ml)" ]]; then
    echo "note: uncommitted changes under ml/ are NOT included; training uses commit ${sha:0:10}" >&2
  fi
  # Runs inside $(...), where set -e is off: every step returns on failure.
  tmp="$(mktemp -d)" || return 1
  tar="$tmp/$sha.tar"
  git archive --format=tar -o "$tar" "$sha" ml || { rm -rf "$tmp"; return 1; }
  scp -q "$tar" "$HOST:$REMOTE_ROOT/src/$sha.tar" || { rm -rf "$tmp"; return 1; }
  rm -rf "$tmp"
  remote snapshot "$sha" >&2 || return 1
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
    push_tool; sha="$(snapshot "$commit")" || die "snapshot upload failed"; remote env "$envname" "$sha" "$req" ;;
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
    args=("$@")
    # A resumed run must load last.pt; without --resume the trainer would restart and overwrite it.
    if [[ "$mode" == resume && " ${args[*]} " != *" --resume "* ]]; then args+=(--resume); fi
    push_tool; sha="$(snapshot "$commit")" || die "snapshot upload failed"
    b64="$(printf '%s' "${args[*]}" | base64 | tr -d '\n')"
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
    if remote status "$name" | grep -q ": running"; then
      echo "note: $name is still running; checkpoints may change while copying" >&2
    fi
    if [[ $# -eq 0 ]]; then
      scp -q -r "$HOST:$REMOTE_ROOT/runs/$name/*" "$dest/"
      rm -f "$dest"/*.tmp
    else
      for f in "$@"; do
        [[ "$f" =~ ^[A-Za-z0-9._-]+$ ]] || die "bad file name: $f"
        scp -q "$HOST:$REMOTE_ROOT/runs/$name/$f" "$dest/"
      done
    fi
    chmod 644 "$dest"/* 2>/dev/null || true  # Windows ACLs arrive as odd modes
    ls -l "$dest"
    # Integrity: every fetched checkpoint must hash the same here as on the workstation.
    bad=0; ok=0
    while read -r want file; do
      [[ -f "$dest/$file" ]] || continue
      got="$(shasum -a 256 "$dest/$file" | cut -d' ' -f1)"
      if [[ "$got" == "$want" ]]; then echo "sha256 ok  $file  $got"; ok=$((ok + 1)); else echo "sha256 MISMATCH  $file" >&2; bad=1; fi
    done < <(remote hash "$name" | tr -d '\r')
    [[ $bad -eq 0 ]] || die "fetched files differ from the workstation; fetch again"
    if [[ $ok -eq 0 ]] && compgen -G "$dest/*.pt" > /dev/null; then
      die "could not get checkpoint hashes from the workstation; nothing was verified"
    fi ;;
  *) sed -n '2,10p' "$0" ;;
esac
