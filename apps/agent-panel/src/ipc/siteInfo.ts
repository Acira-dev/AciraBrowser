// SPDX-License-Identifier: AGPL-3.0-only
// S2: what main says about one site (rules.explain): how its pages are recorded. The sensitive-site list lives in exactly one place
// (packages/agent-core/src/policy/sensitive-sites.ts); the panel never imports core code, it asks main over IPC and caches the answer.
// RP-2 (17 Nov 2026): a sensitive site (or one on the person's list) is recorded as PROTECTED snapshots that open only after the person verifies at this PC;
// it is 'skipped' only on a PC where nothing can be protected (no OS key protection).
import { useEffect, useState } from 'react'
import { ipc } from './client'

interface ExplainRecording {
  ok?: boolean
  recording?: { skipped?: boolean; protected?: boolean; why?: 'sensitive' | 'your_list' }
}

export type RecordingMode = 'normal' | 'protected' | 'skipped'

const cache = new Map<string, RecordingMode>()

/** Test hook: forget cached answers. */
export function resetSiteInfoCacheForTests(): void {
  cache.clear()
}

/** How main records pages of `host`: as usual, as protected snapshots, or not at all. `listKey` re-asks when the person's list changes. */
export function useRecordingMode(host: string | undefined, listKey = ''): RecordingMode {
  const key = host ? `${host.toLowerCase()}|${listKey}` : ''
  const [mode, setMode] = useState<RecordingMode>(() => (key ? cache.get(key) ?? 'normal' : 'normal'))
  useEffect(() => {
    if (!key || !host) {
      setMode('normal')
      return
    }
    const known = cache.get(key)
    if (known !== undefined) {
      setMode(known)
      return
    }
    let live = true
    void (async () => {
      try {
        const r = await ipc().invoke<ExplainRecording>('rules.explain', { origin: `https://${host.toLowerCase()}`, only: 'recording' }) // SRV1: the recording mode only (no question to Acira's guard)
        const value: RecordingMode = r?.ok !== true ? 'normal' : r.recording?.skipped === true ? 'skipped' : r.recording?.protected === true ? 'protected' : 'normal'
        cache.set(key, value)
        if (live) setMode(value)
      } catch {
        /* unknown: shown as recording (the recorder itself still protects or skips the site) */
      }
    })()
    return () => {
      live = false
    }
  }, [key, host])
  return mode
}

/** True when main says pages of `host` are not recorded at all (only on a PC where protected snapshots are unavailable). */
export function useRecordingSkipped(host: string | undefined, listKey = ''): boolean {
  return useRecordingMode(host, listKey) === 'skipped'
}
