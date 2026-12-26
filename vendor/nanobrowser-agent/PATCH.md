# Patch to the vendored Nanobrowser agent files

Patched: `src/agent/guards.ts`, `src/agent/completion.ts`, `src/agent/header.ts`. Not patched (byte for byte upstream): `LICENSE`, `src/agent/__tests__/completion.test.ts`, `src/agent/__tests__/request.test.ts`. `PROVENANCE.json` holds both SHA256 values (upstream and patched) of every file.

`PATCH.json` is the exact record (every changed line with its original text). `packages/agent-core/test/vendor/nanobrowser-agent.test.ts` undoes the patch from `PATCH.json` and checks that the SHA256 of each result equals the upstream file, so the list below cannot drift from the files.

Size: 21 changed or added lines in 216 upstream lines: 3 files x (4 header lines + 3 import lines).

| File | Line (upstream numbering) | Change | Reason |
|---|---|---|---|
| guards.ts, completion.ts, header.ts | top (4 lines each, the 4th blank) | provenance comment: project, repository, commit, original path, license | notice (Apache-2.0 section 4) |
| guards.ts | 3 | `'@src/browser-control'` becomes `'../../acira-shim/browser-control'` | Their `@src` alias (their whole product) is not ours; the shim holds the cut types |
| guards.ts | 4, 5 | `'@src/store/types'` becomes `'../../acira-shim/store-types'` | their store module is a conversation database; the shim holds the 4 declarations needed |
| completion.ts | 4 | `'@src/browser-control'` becomes `'../../acira-shim/browser-control'` | as above |
| completion.ts | 5 | `'@src/store/types'` becomes `'../../acira-shim/store-types'` | as above |
| completion.ts | 6 | `'./tools'` becomes `'../../acira-shim/tools'` | their tool table is 300 lines of their own tools; the shim holds `PAGE_ACTIONS` |
| header.ts | 3, 4 | `'@src/browser-control'` becomes `'../../acira-shim/browser-control'` | as above |
| header.ts | 5 | `'@src/store/types'` becomes `'../../acira-shim/store-types'` | as above |

The audit expected about 5 patch lines (import paths); it is 9 import lines because the three files have three imports each, plus the 12 header lines.

## The shim (Acira's own, not upstream)

`acira-shim/` holds three small files: `browser-control.ts` (the `Result` family of types cut to the fields these three files read, plus `quote` without their marker-defusing step), `store-types.ts` (`GuardState`, `EMPTY_GUARDS`, `DebtItem`, `PermissionMode`, copied as they are), `tools.ts` (`PAGE_ACTIONS`, copied as it is). The alternative, vendoring their `browser-control` and `store` modules, drags in about 6,000 lines of their own browser layer and an IndexedDB store.

## Not run: what the original tests need

`completion.test.ts` has 25 tests; 11 rows + 1 more (what creates and clears debt) are pure and run unmodified (see the test file). The other 13 drive Nanobrowser's own `AgentLoop` (their conversation store, their scripted model, their fake layer) and cannot run against our loop; their cases are re-expressed against our run in `test/runtime/nb-completion-flow.test.ts`. `request.test.ts`: only the first `it` of "the page header" covers `header.ts` and runs; the other 12 tests are about their prompt and loop.
