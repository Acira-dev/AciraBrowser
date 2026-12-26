// SPDX-License-Identifier: AGPL-3.0-only
// GUARD CUT (CUT2A): what a cut bundle carries INSTEAD of policy/evaluator.ts (scripts/guard-cut.mjs CUT_SWAPS): the same device collectors (policy/eval-collect.ts, which evaluator.ts
// re-exports). Device code imports eval-collect directly; this stand-in only answers an importer not yet moved (quarantine/triggers.ts reads `trialResolvableAsk`), so the original is never
// read by a cut build.
export * from './eval-collect'
