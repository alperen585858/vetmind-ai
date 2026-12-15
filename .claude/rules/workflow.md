---
paths:
  - "scripts/quality/**"
  - ".claude/**"
  - ".githooks/**"
  - ".github/workflows/**"
---
# Gates, hooks, skills and rules
- What exists and why: `docs/engineering/SYSTEM.md`. Past mistakes: `docs/engineering/LESSONS.md`.
- A gate that gets weaker needs its own commit with `Gate-change: <why>`, and the owner.
- Replay a new gate on merged history before adopting it. Test a hook as a process, with the input the app really sends; it counts as working only after one live run.
- Tests must not depend on the environment: CI sets variables such as `GITHUB_HEAD_REF` and checks out a detached commit.
- Node built-ins only. What loads in every session is paid for in every session: prefer a scoped rule, a skill or a script to a line in `CLAUDE.md`.
