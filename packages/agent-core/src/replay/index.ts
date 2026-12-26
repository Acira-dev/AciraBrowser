// SPDX-License-Identifier: AGPL-3.0-only
// Flight-recorder replay: capture (recorder.ts) and the pure, inert playback plan (plan.ts).

import type { Principal, Store } from '../contracts'
import { buildReplayPlan, type EndReader, type ReplayPlan, type ReplayPrincipal } from './plan'
import { type FrameRow, listWhere } from './recorder'

export { boxStillThere, boxToImage, FlightRecorder, FRAME_RETENTION_MS, listWhere, pointToImage, rectsAgree } from './recorder'
export { hostInList, isSensitiveHost, isSensitiveUrl, normalizeExcludedSites, protectedLabelFor, recordingAllowedFor, recordingProtectionFor } from './sensitive-sites'
export { createProtectedReplay, isSealedFrame, ProtectedReplay, PROTECTED_MAGIC, PROTECTED_UNLOCK_MS } from './protected'
export type { ExportOpener, FrameProtection, FrameSealer, ProtectedReplayDeps, UnlockResult, VerifyResult } from './protected'
export type { CaptureMeta, CaptureUrls, FrameKind, FrameRequest, FrameRow, RecorderDeps, RecorderRun } from './recorder'
export { buildReplayPlan, frameAt, stateAt } from './plan'
export type { BuildPlanInput, ReplayFrameRef, ReplayMarker, ReplayMarkerKind, ReplayPlan, ReplaySeverity, ReplayState, ReplayStep } from './plan'

/**
 * Builds the replay of one run from what the ledger and the recorder stored (IPC `replay.get`).
 * Works for a finished run opened from history: nothing here touches a tab, the dispatcher or IPC.
 */
export function buildReplay(store: Store, runId: string, readEnd?: EndReader): ReplayPlan {
  const events = store.events(runId)
  const frames = listWhere<FrameRow>(store, 'frames', { runId })
  const run = store.repo<{ id: string; startedAt?: number; chatId?: string; principal?: Principal }>('runs').get(runId)
  const principal = safePrincipal(run?.principal)
  return buildReplayPlan({ runId, chatId: run?.chatId, events, frames, ...(principal ? { principal } : {}), ...(run?.startedAt ? { startAt: run.startedAt } : {}), ...(readEnd ? { readEnd } : {}) })
}

/** The stored principal as the replay shows it: no pairing id, the external client name cut and stripped of control characters. */
function safePrincipal(p: Principal | undefined): ReplayPrincipal | undefined {
  if (!p) return undefined
  if (p.kind === 'mcp') return { kind: 'mcp', client: String(p.client ?? '').replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff]/g, '').trim().slice(0, 60) || 'External agent' }
  if (p.kind === 'schedule') return { kind: 'schedule', scheduleId: String(p.scheduleId ?? '').slice(0, 80) }
  return { kind: 'agent' }
}
