// SPDX-License-Identifier: AGPL-3.0-only
// Registry renderer for the `grant.requested` event: the shell draws it at the event's position in the chat and pins
// it above the composer while pending. It reads the run (is it still pending, what happened since), the chat's model
// (provider disclosure) and, from the trusted IPC `grants.list`, the full emails and home account for this request.
// A request whose target is a placeholder (`new-account:`) is the add-account card; everything else is the consent card.
import type { RunEvent } from '@contracts'
import { useEffect, useState } from 'react'
import type { EventRendererProps } from '../../app/registry'
import { ipc } from '../../ipc/client'
import { selectedProvider, useApp } from '../../state/app'
import { runsStore } from '../../state/runs'
import { useStore } from '../../state/store'
import { AddAccountCard } from './AddAccountCard'
import { ConsentCard } from './ConsentCard'
import { addAccountState, consentStatus, isAddAccountRequest, isRepeatOfRefusal, type GrantList, type PendingGrantView } from './model'

export function ConsentEvent({ event, chatId, runId, pinned }: EventRendererProps<'grant.requested'>) {
  const request = event.request
  const pending = useStore(runsStore, s => s.runs[runId]?.pendingGrant?.request.requestId === request.requestId)
  const later = useStore(runsStore, s => {
    const run = s.runs[runId]
    return run ? run.timeline : undefined
  })
  const provider = useApp(s => selectedProvider(s, chatId))
  const [view, setView] = useState<PendingGrantView | undefined>()

  useEffect(() => {
    let alive = true
    if (!pending) return
    void ipc()
      .invoke<GrantList | undefined>('grants.list')
      .then(list => {
        if (alive && list) setView(list.pending?.find(p => p.request.requestId === request.requestId))
      })
      .catch(() => undefined)
    return () => {
      alive = false
    }
  }, [pending, request.requestId])

  const laterEvents: RunEvent[] = (later ?? [])
    .filter(item => item.kind === 'event' && item.seq > event.seq)
    .map(item => (item as { event: RunEvent }).event)

  if (isAddAccountRequest(request)) {
    const state = addAccountState(request, pending, laterEvents)
    // The card needs the offer (full email, suggested name, existing profiles) from the trusted listing; until it arrives
    // show nothing actionable rather than a card with a blank email.
    if (state === 'pending' && !view?.addAccount) return null
    return view?.addAccount ? (
      <AddAccountCard request={request} offer={view.addAccount} home={view.home} state={state} autoFocus={!!pinned} />
    ) : (
      <AddAccountRecord request={request} state={state} />
    )
  }

  const status = consentStatus(request, pending, laterEvents)
  // APQ-10: the same account asked for again in this run after the person refused it
  const runEvents: RunEvent[] = (later ?? []).filter(item => item.kind === 'event').map(item => (item as { event: RunEvent }).event)
  const repeatDenied = isRepeatOfRefusal(request, runEvents)
  // A card that is not pinned and not pending is only a record.
  return (
    <ConsentCard
      request={request}
      home={view?.home}
      homeEmail={view?.homeEmail}
      targetEmail={view?.targetEmail}
      requestedBy={view?.requestedBy}
      provider={provider ? { kind: provider.kind, model: provider.model, label: provider.label, local: provider.local } : undefined}
      status={status}
      autoFocus={!!pinned}
      createdAt={view?.createdAt}
      repeatDenied={repeatDenied}
    />
  )
}

/** Record line for an add-account card whose offer is no longer listed (answered, or reloaded history). */
function AddAccountRecord({ request, state }: { request: PendingGrantView['request']; state: ReturnType<typeof addAccountState> }) {
  return (
    <AddAccountCard request={request} offer={{ email: request.target.emailMasked ?? '', suggestedName: '', candidates: [] }} state={state === 'pending' ? 'closed' : state} autoFocus={false} />
  )
}
