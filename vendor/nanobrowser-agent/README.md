# Nanobrowser agent guards, verification debt and page header (vendored)

Source: https://github.com/nanobrowser/nanobrowser, commit `6c4c0802a3967cb25e82f1249fcd68e79614c75f`, license Apache-2.0 (see `LICENSE`). Acira's own agent code is AGPL-3.0-only; the two are compatible.

What is here, in Nanobrowser's own folder layout:

- `src/agent/guards.ts` (87 lines): the loop guards: repeat window 6 / limit 3, no-effect nudge 2 / stop 3 per target, error stop 5, and the call signature.
- `src/agent/completion.ts` (73 lines): verification debt: what opens it (`createsDebt`), what clears it (`clearsDebt`), the refusal sentence, the "not verified, the tab closed" line.
- `src/agent/header.ts` (55 lines): the browser-state block shown to the model after the last message.
- `src/agent/__tests__/completion.test.ts` and `request.test.ts`: the two original test files that cover them, byte for byte. Only the tests that do not need Nanobrowser's own `AgentLoop` can run; they run from `packages/agent-core/test/vendor/nanobrowser-agent.test.ts` (see `PATCH.md`, last section).
- `acira-shim/`: Acira's three small files that stand in for the modules these files import (cut types, `PAGE_ACTIONS`, `GuardState`).
- `PROVENANCE.json`: URL, commit, SHA256 of every file; `PATCH.json` / `PATCH.md`: the patch (21 lines).

How Acira uses it: `packages/agent-core/src/runtime/step-verdicts.ts` maps Acira's own step record to the `Result` shape these files read; `runtime/loop-guards.ts` and `runtime/evidence.ts` call `Guards.record`, `createsDebt` and `clearsDebt` through it. The files are pure: no browser, no model, no network. Do not reformat or "tidy" them: a new upstream version replaces them wholesale and the patch is re-applied from `PATCH.json`.
