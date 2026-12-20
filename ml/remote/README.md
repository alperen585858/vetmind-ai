# Training on the remote GPU workstation

`gpu.sh` (on the Mac) drives `vmtrain.ps1` (on the Windows GPU workstation) over SSH.
Hardware: Quadro P5000 16 GB (Pascal: fp16 autocast works, no bf16, no tensor cores).

## One-time setup

- SSH key in `C:\ProgramData\ssh\administrators_authorized_keys` on the workstation.
- An SSH alias on the Mac (`~/.ssh/config`), or set `VM_GPU_HOST=user@host`:

  ```text
  Host vetmind-gpu
    HostName <tailscale ip>
    User Administrator
    ServerAliveInterval 30
  ```

## Where things live (workstation)

Everything is under `C:\vetmind-train`, outside the auto-synced `C:\Projects\vetmind-ai`:

| Folder | Content |
|---|---|
| `src\<commit>\` | `ml/` exactly as in that commit (`git archive`); uncommitted work is never sent |
| `envs\<name>\` | venv with `--system-site-packages`: uses the installed CUDA torch, torch pinned by `constraints.txt` |
| `data\` | datasets (`{data}` in training arguments) |
| `runs\<name>\` | `run.json`, `history.log`, `train.log`, `gpu-*.csv` (every 15 s), checkpoints, `exitcode.txt` (`{run}`) |

Downloaded runs go to `~/vetmind-runs/<name>/` on the Mac (`VM_RUNS_DIR`).

## Commands

```bash
ml/remote/gpu.sh check                       # python, torch, GPU, disk, envs, runs
ml/remote/gpu.sh env spine                   # venv + ml/training/spine_seg/requirements.txt
ml/remote/gpu.sh run NAME [--commit C] [--env spine] [--resume] -- -m ml.training.spine_seg.train --data {data}/spider_prepared --run-dir {run}
ml/remote/gpu.sh status [NAME]               # running/finished/failed, last epoch, last log line, last GPU sample
ml/remote/gpu.sh logs NAME [N]               # tail train.log
ml/remote/gpu.sh gpu                         # nvidia-smi now
ml/remote/gpu.sh files NAME                  # checkpoints and sizes
ml/remote/gpu.sh stop NAME                   # kill the run (then continue with --resume)
ml/remote/gpu.sh fetch NAME [best.pt ...]    # copy the run (or some files) to the Mac; checkpoints are sha256-checked against the workstation
```

- Training arguments are simple tokens (no spaces, quotes or `& | > ^`): they are pasted into a cmd line.
- `run NAME --resume` reuses the run folder and adds `--resume` to the training arguments, so the
  trainer continues from `last.pt` instead of starting over.
- The job is started with `Win32_Process.Create`, outside the SSH session: closing the laptop or losing
  the connection does not stop it. A workstation reboot does (`status` then says `died`); continue with
  `--resume` on the same run name — it must use the same commit.
- `--commit` defaults to `HEAD`. The commit only has to exist on the Mac; it need not be pushed.
- Rules from [ml/README.md](../README.md) still apply: no clinical data on the workstation without
  authorization, checkpoints stay `clinically_approved=false`, promotion follows `docs/MODEL_PROMOTION.md`.

## What fits this GPU

- **Spine MRI segmentation** (`ml/training/spine_seg`, public SPIDER data): yes — the intended job.
- **X-ray classifier** (`ml/training/train_xray_classifier.py`): trains on synthetic pixels only today; needs
  a real image loader and an authorized labelled export first.
- **VLM fine-tuning:** not realistic on 16 GB Pascal, and no code for it here.

## Private LLM server (llama.cpp)

Report generation (Qwen3 8B Q4_K_M, non-thinking, 8192-token context) and RAG embeddings (bge-m3)
run on the workstation with llama.cpp's `llama-server`, reachable only over Tailscale.

- **Why llama.cpp:** current Ollama needs NVIDIA driver 570+ for Pascal (compute capability 6.1); the
  workstation has 556.39 and the driver is not upgraded. The llama.cpp CUDA 12.4 build runs on it.
- **Pinned and checked:** build `b13413` and both models are sha256-verified (`gpu.sh` constants). bge-m3 is
  the exact GGUF Ollama serves, so its vectors match the ones the retrieval floors were tuned on.
- **Two servers, two startup tasks (SYSTEM):** `chat` on port 8080 (alias `qwen3-8b`, `--reasoning-budget 0`)
  and `embed` on port 8081 (alias `bge-m3`). Each binds only to the Tailscale address; the firewall rule
  admits only 100.64.0.0/10. No API key: access is the tailnet.

```bash
ml/remote/gpu.sh llm install      # llama.cpp zips via the Mac (GitHub is slow there), models on the workstation
ml/remote/gpu.sh llm downloads    # model download progress / sha256 result
ml/remote/gpu.sh llm configure    # write configs, register startup tasks + firewall rules
ml/remote/gpu.sh llm start        # or: start chat | start embed
ml/remote/gpu.sh llm status       # task, process, /health, GPU memory
ml/remote/gpu.sh llm log chat 40
ml/remote/gpu.sh llm stop         # frees the GPU until `start` or the next boot
```

VetMind uses them as **preferred** servers (`backend/.env`, `<ip>` = the workstation's Tailscale address).
The existing provider (`VETMIND_LLM_PROVIDER`, e.g. Gemini) and embeddings (`VETMIND_RAG_EMBEDDING`) stay as
fallbacks: until both servers pass their checks, and whenever one fails, those answer instead.

```text
VETMIND_LLM_PREFERRED_ENDPOINT=http://<ip>:8080/v1
VETMIND_LLM_PREFERRED_MODEL_ID=qwen3-8b
VETMIND_LLM_PREFERRED_CONTEXT_TOKENS=8192
VETMIND_RAG_EMBEDDING_PREFERRED_URL=http://<ip>:8081/v1
VETMIND_TRUSTED_MODEL_ORIGINS=http://<ip>:8080,http://<ip>:8081
```

- **LLM check** (`backend/app/llm/preferred.py`): trusted origin, `/health` ok, and a JSON-schema answer with
  no thinking. Rechecked every 60 s (`VETMIND_PREFERRED_RECHECK_S`); a timeout or connection error during a
  report switches that report to the fallback at once. `generation.model_id` shows which model wrote a draft.
- **Embedding check** (`backend/app/rag/preferred.py`): trusted origin, `/health` ok, and the server's vectors for
  four reference texts match Ollama's bge-m3 (cosine >= 0.999, `backend/app/rag/data/bge_m3_reference.json`).
  The persisted index keeps the fallback embeddings; retrieval uses an in-memory bge-m3 copy built in the
  background. Any embedding error answers from the fallback, and so does a bge-m3 search that finds nothing
  (its floors are stricter); an empty answer does not mark the server down.
- `/health` shows `preferred_models` (in use or not).

Not Ollama, so the privacy check (`backend/app/security/model_endpoint.py`) sends case text only to an origin
listed in `VETMIND_TRUSTED_MODEL_ORIGINS`. The other providers (Gemini, Anthropic, OpenAI, Ollama) stay
available: switching back is a change of these settings.
