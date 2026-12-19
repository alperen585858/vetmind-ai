# Sources

Reviewed on 2026-12-18. To update: read the diff upstream, copy the same files again, change the commit here.

| Folder | From | Commit | Licence |
|---|---|---|---|
| `impeccable/` | github.com/pbakaus/impeccable, skill references, version 4.13.16 | `e27f603ee6259fd7a7bc1429b9006a1bb3f16bca` | Apache-2.0 |
| `ui-ux-pro-max/` | github.com/nextlevelbuilder/ui-ux-pro-max-skill, version 2.15.0 | `babcba7506f82f64221d38b2899698dcd046bced` | MIT |
| `playwright` in `.mcp.json` | the MCP server inside the installed `@playwright/test`, same tool as github.com/microsoft/playwright-mcp | no extra package | Apache-2.0 |

## Left out on purpose
- **impeccable, launcher and engine:** downloads a program into the home folder and runs it; parts of it contact the maker's server, with an opt-out.
- **impeccable, hooks:** run after every edit and at the end of every turn, beside VetMind's own hooks, and need that engine.
- **impeccable, other guides:** for new visual worlds, marketing pages and native apps, or not usable without the engine. Its critique demands two agents per run.
- **UI/UX Pro Max, search scripts and data:** offline and harmless, but mostly styles, palettes and fonts. VetMind has an identity; the rule list holds the part about use and accessibility.
- **UI/UX Pro Max, other six skills:** brand, banners, slides, design systems. Its sample project settings allow whole tools without asking.
- **`@playwright/mcp` package:** a second, pre-release Playwright next to the one in use.
