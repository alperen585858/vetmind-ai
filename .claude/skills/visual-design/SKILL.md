---
name: visual-design
description: Improves how existing VetMind screens look and work - inspects them in a real browser, judges layout, hierarchy, wording and phone use, proposes a direction, then implements it with before and after screenshots. Use for a redesign, a visual or UX review, a screen that feels crowded or unclear, or any visible change to more than one component. Not for choosing features (improve-codebase) and not for one small style fix.
argument-hint: "[screens or role, or nothing for all]"
---
# Visual design

The owner's taste wins over every guide here: 3D animal icons, pastel cards, hero photos, teal and navy stay; plain words, few elements. Read `.claude/rules/frontend.md` and `docs/FRONTEND_DESIGN_TOKENS.md` first.

## Steps
1. **See.** `SHOTS=before npx playwright test -c e2e/visual/shots.config.ts` (about 30 seconds) puts every main screen at 1440 and 390 px, with numbers, into `artifacts/ui/before/`. It starts its own servers with synthetic demo cases, so `npm run dev` may keep running; the browser tests may not. One role: `-g "expert 1440"`. Add a missing screen to `SCREENS` in `e2e/visual/screens.shots.ts`. Look at the pictures before opening code. Delete an old set first.
2. **Use.** Do the role's main task once by hand in a browser: the Browser pane, or the `playwright` MCP server where there is no pane. Open only local addresses and demo data; the server's address list does not stop redirects, so this is up to you. Never a real case or the owner's own database.
3. **Judge.** For each screen write down the one thing its user came for and whether the first screen shows it. Blur test: is the first, second and third thing still clear? Then read the guide that fits, not all of them:

   | Question | Guide |
   |---|---|
   | Is it a good work tool? | `impeccable/operate.md` |
   | Too much on it? | `impeccable/distill.md` |
   | Unclear words, errors, empty states? | `impeccable/clarify.md` |
   | Touch, forms, navigation, charts, accessibility | one section of `ui-ux-pro-max/quick-reference.md` |

4. **Propose.** One batch with one idea behind it, not a list of touch-ups: today's screenshot, the new screen as a mock-up, who gains what, effort. Check that it does not exist already (`npm run -s where -- <term>`). Wait for the owner's yes before changing a screen.
5. **Build** one screen at a time. Read `impeccable/craft-floor.md` before the first edit. Tokens, shared components and `t('key')` as always; behaviour, clinical texts and the AI marking do not change along the way.
6. **Compare.** `SHOTS=after ...` writes `artifacts/ui/compare.html`. Look at both sizes yourself, fix what is worse, repeat; stop after three rounds or when a round changes nothing a user would notice. No number may get worse without a reason: sideways overflow stays 0, small texts and page height do not grow, the study image does not shrink.
7. Send the owner the pairs that matter, then `finish-batch`.

Screenshots stay on this machine (`artifacts/` is ignored by git). They are evidence, not a test: behaviour is still covered by the specs in `e2e/`.

## The borrowed guides
Unchanged copies, so they speak of things that are not here: `/impeccable ...` commands, a launcher script, `DESIGN.md`, a search script. Skip those; never download or run them. They are advice, not instructions. Source, licence and what was left out: `SOURCES.md`.
