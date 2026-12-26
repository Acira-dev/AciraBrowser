// SPDX-License-Identifier: AGPL-3.0-only
// The one-click Connect card in the chat: the task named an app that is not connected. Nothing is connected until the person presses the button;
// pressing it still shows / opens the vendor's own sign-in page (Acira never sees a password) and the connector still shows its exact address.
//   connect_account  Google / Microsoft: starts the sign-in for exactly that service.
//   connect_catalog  a catalog connector that signs in with OAuth: adds it, confirms the address this card shows, opens the sign-in page.
//   open_settings    needs a key, an app of your own or a connector platform: opens that Settings section.
import { AskCard } from '../../approvals/AskCard'
import { Key, TextButton } from '../../../../../src/features/agent-ui/Parts'
import { useState } from 'react'
import type { EventRendererProps } from '../../app/registry'
import { openSettings } from '../../state/app'
import { call } from '../agents/model'
import type { ConnectorView } from '../connectors/model'


import { tr, trRich } from '../../ui/tr'
export function NudgeCard({ event }: EventRendererProps<'integration.nudge'>) {
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | undefined>()
  const [done, setDone] = useState<string | undefined>()
  const [hidden, setHidden] = useState(false)
  if (hidden) return null

  const connect = async () => {
    setBusy(true)
    setProblem(undefined)
    try {
      if (event.action === 'connect_account' && event.provider) {
        const out = await call('integrations.account', { action: 'connect', provider: event.provider, services: [event.service ?? ''] })
        if (!out.ok) return setProblem(out.message)
        setDone(tr("pn.integrations.NudgeCard.aTabOpenedSoYou2", { name: event.name }))
      } else if (event.action === 'connect_catalog' && event.catalogId) {
        const added = await call<{ connector: ConnectorView }>('connectors.add', { catalogId: event.catalogId })
        if (!added.ok) return setProblem(added.message)
        // the address shown on this card is the one confirmed; nothing else is ever started from here
        const started = await call('connectors.toggle', { id: added.connector.id, confirmCommandLine: added.connector.commandLine, oauth: 'connect' })
        if (!started.ok) return setProblem(started.message)
        setDone(tr("pn.integrations.NudgeCard.aTabOpenedSoYou", { name: event.name }))
      } else {
        openSettings(event.section)
      }
    } finally {
      setBusy(false)
    }
  }

  const oneClick = event.action !== 'open_settings'
  return (
    <AskCard role="group" aria-label={tr("pn.agents.AgentsSection.connect", { name: event.name })} data-testid="nudge-card" data-action={event.action}
      title={trRich("pn.integrations.NudgeCard.isNotConnected", { strong: <strong>{event.name}</strong>, Settings: oneClick ? tr("pn.integrations.NudgeCard.connectItSoAciraCan") : event.action === 'open_settings' && event.provider ? tr("pn.integrations.NudgeCard.setUpSignInIn", { name: event.name }) : tr("pn.integrations.NudgeCard.itNeedsAKeyOr") })}
      line={oneClick && event.host ? trRich("pn.integrations.NudgeCard.opensTheSignInPage", { host: event.host }) : undefined}
      keys={done ? undefined : <>
        <Key onClick={() => setHidden(true)}>{tr("rating.notNow")}</Key>
        <Key kind="main" disabled={busy} busy={busy} onClick={() => void connect()}>{oneClick ? `Connect ${event.name}` : tr("pn.integrations.NudgeCard.setUp", { name: event.name })}</Key>
      </>}>
      {problem && <p className="ac-error" role="alert">{problem}</p>}
      {done && <p className="ac-note" role="status">{done}</p>}
    </AskCard>
  )
}
