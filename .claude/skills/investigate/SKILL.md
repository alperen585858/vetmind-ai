---
name: investigate
description: Answers one question about this codebase in a separate context and returns only the conclusion with file:line evidence. Use when the answer needs reading more than about five files or a large log - how something works across layers, why a failure happens, what a change would affect. Not for finding one thing (npm run where) and not for changing code.
argument-hint: "[one precise question, with what is already known]"
context: fork
agent: Explore
background: false
---
Answer this question about the VetMind repository (React in `src/`, FastAPI in `backend/app/`):

$ARGUMENTS

You see none of the earlier conversation. If the question cannot be answered without it, say what is missing instead of guessing.

1. Start with `node scripts/quality/where.mjs "<term>"`: it lists the endpoint, setting, page, screen text, definition and document section for a term. Open only the line ranges it names, then follow the callers that matter.
2. The code decides when a document disagrees; say so. `docs/arsiv/` is history.
3. Search with `git grep`, read with the Read tool or `sed -n 1,80p file`. The guard refuses everything that writes, and `.env`, `backend/data/`, `backend/eval/vrm/` and `backups/`, which can hold secrets or real patient data: do not look for a way around it.
4. Change nothing.

Return at most 40 lines:
- **Answer**: the conclusion first.
- **Evidence**: `file:line` and what it shows, only for claims the answer rests on.
- **Not checked**: what you did not open or could not confirm.
