---
paths:
  - "src/**/*.{ts,tsx,css}"
---
# Frontend
- `features/A` does not import from `features/B`, and `shared/` does not import from `features/`. Share through `src/shared/`, or wire in `src/app/` and `App.tsx`; another feature's card on a page comes through `usePageParts()` (filled in `src/app/pageParts.tsx`). `scripts/quality/architecture-baseline.json` is empty: keep it so.
- Screen texts go through `t('key')` from `useLocale()`, with the key in both `src/i18n/tr.json` and `src/i18n/en.json`. Find a key with `npm run -s where -- "text on screen"`; the files are 150 KB each. Only the sections in `src/i18n/coreSections.json` ship in the entry bundle; code the entry loads (shell, sign-in, error texts) may use only those, which `src/i18n/coreSections.test.ts` checks.
- The owner chose the 3D icons and pastel cards. Plain words, few elements. Ask before restyling. Tokens: `docs/FRONTEND_DESIGN_TOKENS.md`. More than one small fix: the `visual-design` skill. It comes before the kit's `design-interface`, which may only measure and compare: the owner's yes to a proposal before the build and demo data only, never a real case or the owner's database, hold there too. In an `/improve` run without that yes, `block` the task with `--needs`.
- A failed request is not "nothing here": say it could not load, keep what was shown, offer a retry. Server errors carry a `code`, translated by `src/shared/lib/apiErrors.ts`.
- AI output is marked as AI output.
- Put logic in a pure function with a test next to it. Copy: `src/features/cases/lib/serverCaseList.ts` (`toCaseListFilters`).
- A new page: `routes.tsx` of its feature, `e2e/app-map.json`, README §11.
