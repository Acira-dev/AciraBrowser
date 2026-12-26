// SPDX-License-Identifier: AGPL-3.0-only
// The internal switch of the windowed outline: OFF by default, no UI. When ON, the model-facing snapshot of a tab is the outline of the vendored page-perception code
// (viewport window with a position header, every omission stated, layout signals) instead of the full accessibility-tree outline of cdp/snapshot/render.ts.
//
// Turn it on for a run with the environment variable ACIRA_WINDOWED_SNAPSHOT: `1` / `near` (the viewport plus one viewport height above and below), `viewport` (the viewport only)
// or `page` (the whole page, no window; the character cut still applies). A test can set it in code with setWindowedSnapshot().

export type WindowedMode = 'near' | 'viewport' | 'page'

let override: WindowedMode | 'off' | undefined

/** The mode in force, or undefined when the switch is off (the default: nothing changes). */
export function windowedSnapshotMode(): WindowedMode | undefined {
  if (override !== undefined) return override === 'off' ? undefined : override
  const v = (process.env.ACIRA_WINDOWED_SNAPSHOT ?? '').trim().toLowerCase()
  if (v === '1' || v === 'true' || v === 'on' || v === 'near') return 'near'
  if (v === 'viewport' || v === 'page') return v
  return undefined
}

/** Sets the switch from code (tests, a host setting); `undefined` goes back to the environment. */
export function setWindowedSnapshot(mode: WindowedMode | 'off' | undefined): void {
  override = mode
}
