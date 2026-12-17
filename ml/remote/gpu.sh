#!/usr/bin/env bash
# Drive training on the Windows GPU workstation over SSH. See ml/remote/README.md.
#
#   ml/remote/gpu.sh check
#   ml/remote/gpu.sh env   [ENV] [--commit C] [--req PATH]
#   ml/remote/gpu.sh run   NAME [--commit C] [--env ENV] [--resume] [--gpu-mem GB] [--stop-llm] -- PYTHON ARGS...
#   ml/remote/gpu.sh status [NAME] | logs NAME [N] | gpu | stop NAME | files NAME
#   ml/remote/gpu.sh fetch NAME [FILE...]
#   ml/remote/gpu.sh llm install | configure | start [ROLE] | stop [ROLE] | status | log ROLE [N] | downloads
#
# In PYTHON ARGS, {run} is the run folder and {data} the dataset folder on the workstation.
set -euo pipefail

HOST="${VM_GPU_HOST:-vetmind-gpu}"
LOCAL_RUNS="${VM_RUNS_DIR:-$HOME/vetmind-runs}"
TOOL="$(cd "$(dirname "$0")" && pwd)/vmtrain.ps1"
REMOTE_ROOT="C:/vetmind-train"
DEFAULT_ENV="spine"
DEFAULT_REQ="ml/training/spine_seg/requirements.txt"

# Private LLM server: pinned llama.cpp build (CUDA 12.4 runs on driver 556.39 / Pascal) and model.
LLAMA_BUILD="b13413"
LLAMA_ZIP="llama-b13413-bin-win-cuda-12.4-x64.zip"
LLAMA_SHA="31dca40637e4044d86a6ca00e62fc5d989127b78d3ec3d00bf9e017fb7ddc74d"
CUDART_ZIP="cudart-llama-bin-win-cuda-12.4-x64.zip"
CUDART_SHA="8c79a9b226de4b3cacfd1f83d24f962d0773be79f1e7b75c6af4ded7e32ae1d6"
LLM_MODEL="Qwen3-8B-Q4_K_M.gguf"
LLM_MODEL_URL="https://huggingface.co/Qwen/Qwen3-8B-GGUF/resolve/main/Qwen3-8B-Q4_K_M.gguf"
LLM_MODEL_SHA="d98cdcbd03e17ce47681435b5150e34c1417f50b5c0019dd560e4882c5745785"
LLM_CTX=8192
LLM_PORT=8080
LLM_ALIAS="qwen3-8b"
# bge-m3 for RAG: the exact GGUF Ollama serves (registry blob = its sha256), so vectors match the
# ones the retrieval floors were tuned on.
EMBED_MODEL="bge-m3-ollama-f16.gguf"
EMBED_SHA="daec91ffb5dd0c27411bd71f29932917c49cf529a641d0168496c3a501e3062c"
EMBED_URL="https://registry.ollama.ai/v2/library/bge-m3/blobs/sha256:$EMBED_SHA"
EMBED_CTX=8192
EMBED_PORT=8081

die() { echo "gpu.sh: $*" >&2; exit 1; }
remote() { ssh "$HOST" "powershell -NoProfile -ExecutionPolicy Bypass -File $REMOTE_ROOT/bin/vmtrain.ps1 $*"; }
llm() { ssh "$HOST" "powershell -NoProfile -ExecutionPolicy Bypass -File $REMOTE_ROOT/bin/vmllm.ps1 $*"; }
push_tool() {
  ssh "$HOST" "powershell -NoProfile -Command \"[void](New-Item -ItemType Directory -Force $REMOTE_ROOT/bin,$REMOTE_ROOT/src)\""
  scp -q "$TOOL" "$(dirname "$TOOL")/vmllm.ps1" "$HOST:$REMOTE_ROOT/bin/"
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
    name="$1"; shift; commit=HEAD; envname="$DEFAULT_ENV"; mode=new; gpumem=6; llmpolicy=keep
    while [[ $# -gt 0 ]]; do
      case "$1" in
        --commit) commit="$2"; shift 2 ;;
        --env) envname="$2"; shift 2 ;;
        --resume) mode=resume; shift ;;
        --gpu-mem) gpumem="$2"; shift 2 ;;
        --stop-llm) llmpolicy=stop-llm; shift ;;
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
    remote start "$name" "$sha" "$envname" "$b64" "$mode" "$gpumem" "$llmpolicy" ;;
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
  llm)
    sub="${1:-status}"; shift || true
    case "$sub" in
      install)
        # GitHub is slow from the workstation: fetch the llama.cpp zips here, verify, copy over Tailscale.
        push_tool; llm downloads > /dev/null  # creates the llm folders
        cache="${XDG_CACHE_HOME:-$HOME/.cache}/vetmind-llm"; mkdir -p "$cache"
        for pair in "$LLAMA_ZIP:$LLAMA_SHA" "$CUDART_ZIP:$CUDART_SHA"; do
          zip="${pair%%:*}"; want="${pair##*:}"
          if [[ ! -f "$cache/$zip" ]] || [[ "$(shasum -a 256 "$cache/$zip" | cut -d' ' -f1)" != "$want" ]]; then
            curl -fL --retry 5 -o "$cache/$zip" "https://github.com/ggml-org/llama.cpp/releases/download/$LLAMA_BUILD/$zip"
          fi
          [[ "$(shasum -a 256 "$cache/$zip" | cut -d' ' -f1)" == "$want" ]] || die "sha256 mismatch: $zip"
          scp -q "$cache/$zip" "$HOST:$REMOTE_ROOT/llm/downloads/$zip"
        done
        llm install-bin "$LLAMA_BUILD" "$LLAMA_ZIP" "$LLAMA_SHA" "$CUDART_ZIP" "$CUDART_SHA"
        llm download "$LLM_MODEL_URL" "$LLM_MODEL_SHA" "$LLM_MODEL"
        llm download "$EMBED_URL" "$EMBED_SHA" "$EMBED_MODEL" ;;
      configure)
        push_tool
        llm configure chat "$LLAMA_BUILD" "$LLM_MODEL" "$LLM_CTX" "$LLM_PORT" "$LLM_ALIAS"
        llm configure embed "$LLAMA_BUILD" "$EMBED_MODEL" "$EMBED_CTX" "$EMBED_PORT" bge-m3 ;;
      start|stop|status|log|downloads) llm "$sub" "$@" ;;
      *) die "llm install | configure | start [chat|embed] | stop [chat|embed] | status | log chat|embed [N] | downloads" ;;
    esac ;;
  *) sed -n '2,11p' "$0" ;;
esac
