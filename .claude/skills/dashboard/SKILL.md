---
name: dashboard
description: Opens the local page that shows this project's engineering state - sessions, tasks, opportunities, skills, memory, experiments, self-improvement, permissions.
argument-hint: "[nothing, or: stop]"
disable-model-invocation: true
---
Asked for: $ARGUMENTS

Run `node .ai-kit/dashboard.mjs open`; when they asked to stop it, `node .ai-kit/dashboard.mjs stop`. It finds the project, starts the one small server of this computer if none runs, and opens the browser. Tell the owner in one sentence what it answered. If it failed, say why in its own words, then what `node .ai-kit/kit.mjs` finds.

Nothing else: do not read the page, do not open it a second time, and do not fetch from its address. Its key is for the owner's browser. To know something yourself, ask the script that knows it.
