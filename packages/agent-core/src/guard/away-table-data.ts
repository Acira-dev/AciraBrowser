// SPDX-License-Identifier: AGPL-3.0-only
// GUARD U9: what a cut (release) build and the published export carry INSTEAD of guard/away-table-data.ts (scripts/guard-cut.mjs CUT_SWAPS): no away table. The table is the server's: it arrives only inside
// the signed offline grant, so a device that has no valid grant has no table, and a device with no table refuses every changing step while the server is away.
import type { AwayTable } from './away-table'

export const AWAY_TABLE_MARK = ''
export const AWAY_RISKY_CLASSES: readonly string[] = Object.freeze([])
export const AWAY_SIGNS: AwayTable['signs'] = []
export const AWAY_TABLE_V1: AwayTable | null = null
export const AWAY_TABLE_DEV: AwayTable | null = null
