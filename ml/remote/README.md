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

## Vision models on this card

`backend/scripts/vlm_bench.py` sends drawn slices (no patient data) through the slice-reading step itself and
measures time, card memory, tokens and whether the answer parses. Measured on the workstation on 2026-12-23:
Ollama 0.40.25, context 16384, 6 slices of 1024 px per request, thinking off, 2 batches after the loading one.
The 99 s is from a first run the day before.

| Model | 6 slices | First batch, with loading | Card memory | Tokens in | Readable |
|---|---:|---:|---:|---:|---:|
| `qwen3.5:9b` | 58 s | 79 s | 7.3 GB | ~8,100 | 3/3 |
| `gemma4:12b` | 30 s | 49 s | 9.6 GB | ~3,600 | 3/3 |
| `gemma4:26b` | 33 s | 57 s (99 s right after the download) | 16.3 GB, card full | ~3,600 | 3/3 |
| `ministral-3:14b` | not measured | - | - | - | starts only with the setting below |

- **Not measured: which one reads better.** That needs labelled cases (`backend/scripts/reference_eval.py`).
  The Gemma models get fewer than half the tokens per slice, so they may see less detail.
- `ministral-3:14b` needs `GGML_CUDA_DISABLE_FUSION=1` on this card (#523). Without it Ollama 0.40.23 to
  0.40.25 stops with "CUDA error: too many resources requested for launch": a merged RMSNorm kernel needs more
  registers than a Pascal card has. `OLLAMA_FLASH_ATTENTION=0` does not help and it is not a lack of memory.
  Fixed in llama.cpp (ggml-org/llama.cpp#34667, 2026-12-20); drop the setting once an Ollama release has it.
- `gemma4:26b` fills the card. With the `embed` server running it still worked (12 slices in 103 s); the `chat`
  server was not tried next to it.
- Set `OLLAMA_CONTEXT_LENGTH=16384`. Ollama picks 4096 on small cards, less than one Qwen request.
- Changing the model is a setting: one entry in `VETMIND_VLM_MODELS` (root README). The backend accepts an
  Ollama on another machine only when its address is in `VETMIND_TRUSTED_MODEL_ORIGINS`, and any Ollama
  gets images only when it runs with `OLLAMA_NO_CLOUD=1`.

Ollama is unpacked in `C:\vetmind-train\llm\ollama` with the four models in `ollama-models`. It is not
installed. The startup task `VetMind Ollama vision` starts it with the machine and 10 s after a crash, as LOCAL SERVICE
and not as SYSTEM: every account of the machine may write to the folder with `ollama.exe`.
The script there is a copy of `ml/remote/ollama-serve.ps1` in `C:\Program Files\VetMind`, where only administrators
can change it. When it changes, copy it to the home folder and run `install` from there, then `stop` and `start`
with the installed one (all as administrator, `status` excepted):

```powershell
powershell -ExecutionPolicy RemoteSigned -File "C:\Program Files\VetMind\ollama-serve.ps1" status
```

| Command | Does |
|---|---|
| `install` | copies the script to `C:\Program Files\VetMind` and registers the startup task |
| `start` | starts the server now |
| `stop` | ends the server and the loaded models, which frees the card; stays off until `start` or the next boot |
| `status` | task, process, address, models in memory, card |
| `uninstall` | stops it and removes the task |

While it is off, an analysis goes on with the other models and the case names the one that could not be reached.

It listens on the Tailscale address only, port 11434. It has no password: everybody on the tailnet can use it,
so no real case is sent to it. To measure again, run the script from the repository on the workstation, with
`VETMIND_TRUSTED_MODEL_ORIGINS=http://<ip>:11434` and a Python that has `httpx`, `numpy`, `pillow`,
`pydantic`, `pydicom` and `pyyaml`:

```powershell
python backend\scripts\vlm_bench.py --base-url http://<ip>:11434/v1 --models qwen3.5:9b,gemma4:12b --json result.json
```

### Several analyses at the same time

`VETMIND_MAX_CONCURRENT_ANALYZE` (default 2) says how many run at once; the rest wait in line. Measured on
2026-12-25 with `backend/scripts/bench_concurrent_analyses.py`: 4 analyses asked for at the same moment, 6 drawn
images each, models already loaded, nothing else running. One laptop card (RTX 5060, 8 GB) held `qwen3.5:9b` for
images and text and `bge-m3` for the search; `gemma4:26b` read the same images on the workstation.

| Limit | All 4 done | One analysis takes | The last one waits | Laptop card | Errors |
|---:|---:|---:|---:|---:|---:|
| 1 | 479 s | 114-125 s | 357 s | 6.2 GB | 0 |
| 2 | 370 s | 138-218 s | 219 s | 7.0 GB | 0 |
| 4 | 352 s | 119-349 s | 0 s | 7.0 GB | 0 |

- **2 stays the default:** it saves 23 % of the time. 4 saves 5 % more, and most analyses then take far longer:
  the models answer one after the other, so the wait only moves into the analysis.
- **No memory error** with all three models in use. Ollama keeps the part that does not fit in main memory: 17 % of
  `qwen3.5:9b` at limits 2 and 4, none at limit 1.
- One run per limit, so a few percent may be chance. Bigger studies send more requests and take longer.

## Private LLM server (llama.cpp)

Report generation (Qwen3 8B Q4_K_M, non-thinking, 8192-token context) and RAG embeddings (bge-m3)
run on the workstation with llama.cpp's `llama-server`, reachable only over Tailscale.

- **Why llama.cpp:** it was chosen when the workstation had driver 556.39, too old for current Ollama
  (570+ for Pascal). The driver is now 582.67 and Ollama 0.40.25 runs too (see "Vision models on this card").
- **Pinned and checked:** build `b13413` and both models are sha256-verified (`gpu.sh` constants). bge-m3 is
  the exact GGUF Ollama serves, so its vectors match the ones the retrieval floors were tuned on.
- **Before anybody gets an account without administrator rights:** `gpu.sh` runs its scripts as administrator from
  `C:\vetmind-train`, where every account may write. Take that right away first. On 2026-12-25 both accounts of the
  machine were administrators.
- **Two servers, two startup tasks (LOCAL SERVICE):** `chat` on port 8080 (alias `qwen3-8b`, `--reasoning-budget 0`)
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
