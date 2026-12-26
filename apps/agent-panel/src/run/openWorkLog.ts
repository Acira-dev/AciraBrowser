// SPDX-License-Identifier: AGPL-3.0-only
// "Everything it did" (the page's sheet in the box) unfolds the steps of that task in the chat, where they are (WorkLog.tsx listens).
export const OPEN_WORK_LOG = 'acira:open-work-log'
let wanted: string | undefined
/** `details`: and its Details with it (the "…" menu under the answer). */
export const openWorkLog = (runId: string, details = false): void => { wanted = details ? runId : undefined; window.dispatchEvent(new CustomEvent(OPEN_WORK_LOG, { detail: { runId, details } })) }
/** Whether the details were asked for with it (asked once, by what has just been unfolded). */
export const wantsDetails = (runId: string): boolean => { const yes = wanted === runId; if (yes) wanted = undefined; return yes }
