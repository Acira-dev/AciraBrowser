// SPDX-License-Identifier: AGPL-3.0-only
// The replay's playback speed the person chose, remembered per browser profile (R101 W-REC, founder W4): a replay opens at the speed that profile last used, 1x the first time. It is a
// per-person convenience kept in this panel's own storage (never in the ledger, never sent anywhere); a private window or blocked storage simply opens at 1x again.
import { DEFAULT_SPEED, PLAYBACK_SPEEDS } from './plan'

const key = (profileId: string | undefined): string => `acira.replaySpeed.${profileId || 'default'}`
const offered = (n: number): boolean => (PLAYBACK_SPEEDS as readonly number[]).includes(n)

/** The speed this profile last chose; 1x when it never chose one or the stored value is not an offered speed. */
export function readSpeed(profileId: string | undefined): number {
  try {
    const n = Number(globalThis.localStorage?.getItem(key(profileId)))
    return offered(n) ? n : DEFAULT_SPEED
  } catch {
    return DEFAULT_SPEED
  }
}

export function writeSpeed(profileId: string | undefined, speed: number): void {
  if (!offered(speed)) return
  try { globalThis.localStorage?.setItem(key(profileId), String(speed)) } catch { /* private window: the choice holds until the replay closes */ }
}

/** The speed one step slower or faster than `speed` (undefined at the end of the range). */
export function stepSpeed(speed: number, up: boolean): number | undefined {
  const i = (PLAYBACK_SPEEDS as readonly number[]).indexOf(speed)
  return (PLAYBACK_SPEEDS as readonly number[])[i + (up ? 1 : -1)]
}
