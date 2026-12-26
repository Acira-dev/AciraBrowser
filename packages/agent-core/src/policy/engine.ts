// SPDX-License-Identifier: AGPL-3.0-only
// GUARD CUT (CUT2A): what a cut bundle carries INSTEAD of policy/engine.ts (scripts/guard-cut.mjs CUT_SWAPS): the same engine (policy/engine-core.ts, which engine.ts re-exports), whose
// decisions are the swapped strict policy/step-decide.ts. Device code imports engine-core directly; this stand-in only answers an importer not yet moved, so the original is never read.
export * from './engine-core'
