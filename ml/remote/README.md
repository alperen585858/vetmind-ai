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
