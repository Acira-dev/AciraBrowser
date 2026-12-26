// SPDX-License-Identifier: AGPL-3.0-only
// 22 Dec 2026 (the drawing: what it found, in pictures, under the work line): the pictures of the pages a live task works on, as the page chip already takes them (PageSheet.tsx useWorkPage, masked, small).
// Shared so the work line shows the same pictures: nothing more is captured for them. Per run, the last three pages it worked on (one picture each, the newest last), in memory only.
import { useSyncExternalStore } from 'react'

export interface WorkPicture { tabId: string; image: string }
const EMPTY: WorkPicture[] = []
const pictures = new Map<string, WorkPicture[]>()
const listeners = new Set<() => void>()
export const WORK_PICTURES_MAX = 3
export function setWorkPicture(runId: string, image: string | null, tabId = ''): void {
  const was = pictures.get(runId) ?? EMPTY
  if (!image) { if (!pictures.has(runId)) return; pictures.delete(runId) }
  else {
    const same = was.find(p => p.tabId === tabId)
    if (same && same.image === image && was[was.length - 1] === same) return
    pictures.set(runId, [...was.filter(p => p.tabId !== tabId), { tabId, image }].slice(-WORK_PICTURES_MAX))
  }
  for (const l of [...listeners]) l()
}
export const useWorkPictures = (runId: string): WorkPicture[] => useSyncExternalStore(l => { listeners.add(l); return () => { listeners.delete(l) } }, () => pictures.get(runId) ?? EMPTY)
/** The picture a run took of this page while it worked, if it did. */
export const workPictureOf = (runId: string, tabId?: string): string | null => pictures.get(runId)?.find(p => p.tabId === tabId)?.image ?? null
/** The newest picture of a run (the page it works on now). */
export const useWorkPicture = (runId: string): string | undefined => useWorkPictures(runId).at(-1)?.image
