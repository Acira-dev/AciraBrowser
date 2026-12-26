// SPDX-License-Identifier: AGPL-3.0-only
// Settings > Model, under a local provider (Ollama / LM Studio): "Memory: 16k tokens" and what to do when it is too small.
//  - Ollama, when providers.test says tooSmall: main's plain warning and a "Prepare model" button (a copy with 16k memory; it adds an
//    entry to the person's Ollama, so it only ever runs when this button is pressed). The step reads "Preparing <model> for Acira
//    (larger memory)..." with a spinner (up to a minute, no progress events), then "previous -> model, memory 16k tokens" or the reason.
//  - LM Studio, when tooSmall: main's warning as plain text, how to raise Context Length, and "Check again". Nothing is created.
import { useCallback, useEffect, useState } from 'react'
import { ipc } from '../../ipc/client'
import type { LocalContext, ProviderInfo, ProviderTestResult } from '../../ipc/types'
import { loadProviders } from '../../state/app'
import { AgentLights } from '@/ui/Lights'
import {
  adviceFor, doneText, failedText, memoryLine, normalizeContext, prepareModel, prepareWarning, PREPARE_DISCLOSURE, preparingText, raiseWarning, RAISE_HOW,
  type PrepareOutcome,
} from './localContext'

import { tr, trRich } from '../../ui/tr'
type Prep = { name: 'idle' } | { name: 'preparing' } | { name: 'done'; outcome: Extract<PrepareOutcome, { kind: 'done' }> } | { name: 'failed'; message: string }

export function LocalMemory({ p }: { p: ProviderInfo }) {
  const [ctx, setCtx] = useState<LocalContext | undefined>()
  const [probing, setProbing] = useState(true)
  const [prep, setPrep] = useState<Prep>({ name: 'idle' })

  const probe = useCallback(async () => {
    setProbing(true)
    try {
      const res = await ipc().invoke<ProviderTestResult | undefined>('providers.test', { kind: p.kind, model: p.model, baseUrl: p.baseUrl, providerId: p.id })
      setCtx(normalizeContext(res?.context))
    } catch {
      setCtx(undefined)
    } finally {
      setProbing(false)
    }
  }, [p.id, p.kind, p.model, p.baseUrl])
  useEffect(() => { void probe() }, [probe])

  // What the server serves now; the remembered window (providers.list) when the probe could not say.
  const served = ctx?.served ?? p.contextWindow
  const advice = adviceFor(p.kind, ctx)

  const prepare = async () => {
    setPrep({ name: 'preparing' })
    const out = await prepareModel(p.id)
    if (out.kind === 'failed') return setPrep({ name: 'failed', message: out.message })
    // Main already switched this provider to the prepared copy: reload the list (the row, its model and window update).
    setCtx({ served: out.numCtx, tooSmall: false })
    setPrep({ name: 'done', outcome: out })
    await loadProviders()
  }

  if (probing && served === undefined) return null
  if (served === undefined && prep.name === 'idle') return null

  return (
    <div className="ap-memory" data-testid="local-memory" data-advice={advice}>
      {/* a healthy window is not worth a line of its own: the row stays as tall as every other row; only a window that is too small says so (U3-08) */}
      {served !== undefined && (advice === 'prepare' || advice === 'raise') && <p className="ap-memory__line"><strong>{memoryLine(served)}</strong></p>}

      {advice === 'prepare' && prep.name !== 'done' && ctx && (
        <div className="ap-banner ap-banner--amber" role="note" data-testid="memory-warning">
          <p>{prepareWarning(p.model, ctx)}</p>
          {prep.name === 'preparing' ? (
            <p role="status" className="ap-memory__busy" data-testid="memory-preparing">{trRich("pn.model.LocalMemory.thisCanTakeUpTo", { agentLights: <AgentLights state="preparing" size={13} label={tr("pn.model.LocalMemory.preparing")} />, model: preparingText(p.model) })}</p>
          ) : (
            <>
              <p className="ap-muted">{PREPARE_DISCLOSURE}</p>
              {prep.name === 'failed' && <p className="ap-form__error" role="alert">{failedText(p.model, prep.message)}</p>}
              <div className="ap-row"><button type="button" className="ap-btn acira-button acira-button-secondary ap-btn--primary" onClick={() => void prepare()}>{prep.name === 'failed' ? tr("error.tryAgain") : tr("pn.model.LocalMemory.prepareModel")}</button></div>
            </>
          )}
        </div>
      )}

      {prep.name === 'done' && <p className="ap-muted" role="status" data-testid="memory-done">{doneText(prep.outcome)}</p>}

      {advice === 'raise' && ctx && (
        <div className="ap-banner ap-banner--amber" role="note" data-testid="memory-warning">
          <p>{raiseWarning(p.model, ctx)}</p>
          <p className="ap-muted">{RAISE_HOW}</p>
          <div className="ap-row"><button type="button" className="ap-btn acira-button acira-button-secondary" disabled={probing} onClick={() => void probe()}>{probing ? 'Checking...' : tr("setup.default.checkAgain")}</button></div>
        </div>
      )}
    </div>
  )
}
