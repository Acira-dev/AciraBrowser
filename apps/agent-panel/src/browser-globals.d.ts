// SPDX-License-Identifier: AGPL-3.0-only
// The browser's chrome preload (`window.acira`) is typed in src/runtime/client.ts. The panel never has it, but
// browser modules the panel imports through @browser (ui/platform.ts, i18n, via the line-icon player) read it defensively.
// The panel's program includes that declaration (types only: src/runtime/types.ts leads to src/ui/themePacks.ts, which names
// the client's type), so none is declared here: a second one with another type fails the check (TS2717).

/** CUT4: true in the cut (release) form of the panel (vite.config.ts `define`): no copy of Acira's default rows ships. */
declare const __ACIRA_GUARD_CUT__: boolean
