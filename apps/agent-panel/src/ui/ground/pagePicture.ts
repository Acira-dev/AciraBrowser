// SPDX-License-Identifier: AGPL-3.0-only
// The page's small picture, as main hands it over (desktop/agent/page-colour.cjs: in memory only, never a private or Tor page). It is shown where it is a picture (the start's card); the panel's ground is the window's frame (PaneCover.tsx).
import { useSyncExternalStore } from 'react'

let picture: string | null = null
const listeners = new Set<() => void>()
/** A JPEG of at most 160 px, or none. Anything else is dropped. */
export function setPagePicture(value: unknown): void {
  const next = typeof value === 'string' && /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(value) && value.length <= 60000 ? value : null
  if (next === picture) return
  picture = next
  for (const l of [...listeners]) l()
}
export const usePagePicture = (): string | null => useSyncExternalStore(l => { listeners.add(l); return () => { listeners.delete(l) } }, () => picture)
