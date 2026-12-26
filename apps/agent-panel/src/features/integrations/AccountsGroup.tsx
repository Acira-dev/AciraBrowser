// SPDX-License-Identifier: AGPL-3.0-only
// Integrations > Google and Microsoft 365 accounts. Sign in once on the vendor's own page, pick which services to connect (only those scopes are asked),
// and the agent gets tools for them. Anything that changes something (send mail, create an event, add rows) asks first; reads ask until you trust
// reads from that account (a visible rule you can turn off). Disconnect revokes Acira's access at the vendor.
import { useEffect, useState } from 'react'
import { call } from '../agents/model'
import type { AccountView } from './model'
import { Note, Problem, useAct } from './shared'

import { tr, trRich } from '../../ui/tr'
const POLL_MS = 1500

export function AccountsGroup({ accounts, onChanged }: { accounts: AccountView[]; onChanged(): void | Promise<void> }) {
  return (
    <div className="ap-int__cards" data-testid="accounts-group">
      {accounts.map((a) => (
        <AccountCard key={a.provider} a={a} onChanged={onChanged} />
      ))}
    </div>
  )
}

function AccountCard({ a, onChanged }: { a: AccountView; onChanged(): void | Promise<void> }) {
  const { busy, problem, note, act, fail, say } = useAct()
  const [picked, setPicked] = useState<string[]>(() => (a.services.some((s) => s.enabled) ? a.services.filter((s) => s.enabled).map((s) => s.id) : a.services.slice(0, 1).map((s) => s.id)))
  const [advanced, setAdvanced] = useState(false)
  const [own, setOwn] = useState({ clientId: '', clientSecret: '' })
  const authorizing = a.state === 'authorizing'

  useEffect(() => {
    if (!authorizing) return
    const t = setInterval(() => void onChanged(), POLL_MS)
    return () => clearInterval(t)
  }, [authorizing, onChanged])

  const connect = () =>
    act(async () => {
      const out = await call('integrations.account', {
        action: 'connect',
        provider: a.provider,
        services: picked,
        ...(advanced && own.clientId.trim() ? { ownClient: { clientId: own.clientId.trim(), ...(own.clientSecret.trim() ? { clientSecret: own.clientSecret.trim() } : {}) } } : {}),
      })
      if (!out.ok) return fail(out.message)
      setOwn({ clientId: '', clientSecret: '' })
      say(tr("pn.connectors.ConnectorsSection.aTabOpenedSoYou", { name: a.name }))
      await onChanged()
    })

  const disconnect = () =>
    act(async () => {
      const out = await call<{ revoked?: string }>('integrations.account', { action: 'disconnect', provider: a.provider })
      if (!out.ok) return fail(out.message)
      say(out.revoked === 'revoked' ? tr("pn.integrations.AccountsGroup.isDisconnectedAndAciraS", { name: a.name }) : tr("pn.integrations.AccountsGroup.isDisconnectedHereRemoveAcira", { name: a.name }))
      await onChanged()
    })

  const trust = (on: boolean) =>
    act(async () => {
      const out = await call('integrations.account', { action: 'trust', provider: a.provider, trust: on })
      if (!out.ok) return fail(out.message)
      await onChanged()
    })

  const writes = a.tools.filter((t) => t.effect === 'write')
  return (
    <section className="ap-int__card" aria-label={a.name} data-state={a.state}>
      <div className="ap-int__head">
        <div className="ap-int__who">
          <strong>{a.name}</strong>
          <span className="ap-int__small ap-muted">{a.connected ? (a.email ? tr("pn.integrations.AccountsGroup.signedInAs", { email: a.email }) : tr("signin.signedIn")) : authorizing ? tr("pn.integrations.AccountsGroup.waitingForTheSignIn") : a.state === 'needs_reauth' ? tr("pn.integrations.AccountsGroup.signInEnded") : tr("pn.integrations.AccountsGroup.notConnected")}</span>
        </div>
        {a.connected && <span className="ap-pill" data-decision="allow">{tr("tor.phase.connected")}</span>}
      </div>
      <Problem text={problem ?? a.error} />
      <Note text={note} />
      {a.state === 'needs_reauth' && <p className="ap-int__problem" role="alert">{trRich("pn.connectors.ConnectorsSection.yourSignInToEnded", { name: a.name })}</p>}
      {a.secretsInMemoryOnly && <p className="ap-int__small ap-muted">{tr("pn.integrations.AccountsGroup.noSecureStorageHereThis")}</p>}

      <fieldset className="ap-int__modes">
        <legend className="ap-int__small ap-muted">{tr("pn.integrations.AccountsGroup.servicesToConnect")}</legend>
        {a.services.map((s) => (
          <label key={s.id} className="ap-check">
            <input
              type="checkbox"
              checked={picked.includes(s.id)}
              disabled={busy || authorizing}
              aria-label={s.name}
              onChange={(e) => setPicked(e.target.checked ? [...picked, s.id] : picked.filter((x) => x !== s.id))}
            />
            <span>
              {s.name}
              {s.enabled && <span className="ap-muted"> {tr("pn.integrations.AccountsGroup.connected")}</span>}
              {s.note && <span className="ap-muted"> · {s.note}</span>}
            </span>
          </label>
        ))}
      </fieldset>

      {!a.configured && !advanced && (
        <p className="ap-int__small ap-muted">
          {trRich("pn.integrations.AccountsGroup.signInIsNotAvailable", { name: a.name })}</p>
      )}
      {(advanced || !a.configured) && (
        <details className="ap-int__own" open={advanced || undefined} data-testid={`own-client-${a.provider}`}>
        <summary>{tr("pn.integrations.AccountsGroup.advancedUseMyOwnApp")}</summary>
        <div className="ap-int__fields">
          <p className="ap-int__small ap-muted">{trRich("pn.integrations.AccountsGroup.createAnOauthClientFor", { where: a.ownClientHelp.where, redirect: a.ownClientHelp.redirect })}</p>
          <label className="ap-field">
            <span>{tr("pn.integrations.AccountsGroup.yourOauthClientId")}</span>
            <input autoComplete="off" spellCheck={false} value={own.clientId} onChange={(e) => setOwn({ ...own, clientId: e.target.value })} />
          </label>
          {a.provider === 'google' && (
            <label className="ap-field">
              <span>{tr("pn.integrations.AccountsGroup.clientSecretGoogleDesktopClients")}</span>
              <input type="password" autoComplete="off" value={own.clientSecret} onChange={(e) => setOwn({ ...own, clientSecret: e.target.value })} />
            </label>
          )}
        </div>
        </details>
      )}

      <div className="ap-row">
        {authorizing ? (
          <button type="button" className="ap-btn acira-button acira-button-quiet ap-btn--sm" onClick={() => void act(async () => { await call('integrations.account', { action: 'cancel', provider: a.provider }); await onChanged() })}>{tr("pn.connectors.ConnectorsSection.cancelSignIn")}</button>
        ) : (
          <button
            type="button"
            className="ap-btn acira-button acira-button-secondary ap-btn--sm ap-btn--primary"
            disabled={busy || picked.length === 0 || (!a.configured && !own.clientId.trim())}
            onClick={() => void connect()}
          >
            {a.connected ? tr("pn.integrations.AccountsGroup.signInAgainAddServices") : a.state === 'needs_reauth' ? tr("pn.chat.ChatError.signInAgain") : `Connect ${a.name}`}
          </button>
        )}
        {a.configured && !advanced && !a.connected && (
          <button type="button" className="ap-btn acira-button acira-button-quiet ap-btn--sm" onClick={() => setAdvanced(true)}>{tr("pn.integrations.AccountsGroup.useMyOwnOauthClient")}</button>
        )}
        {(a.connected || a.state === 'needs_reauth') && <button type="button" className="ap-btn acira-button acira-button-quiet acira-button-danger ap-btn--sm ap-btn--stop" disabled={busy} onClick={() => void disconnect()}>{tr("vpn.control.disconnect")}</button>}
      </div>

      {a.connected && (
        <>
          <label className="ap-check">
            <input type="checkbox" checked={a.trustReads} disabled={busy} aria-label={tr("pn.integrations.AccountsGroup.trustReadsFrom", { name: a.name })} onChange={(e) => void trust(e.target.checked)} />
            <span>
              {trRich("pn.integrations.AccountsGroup.letTheAgentReadWithout", { span: <span className="ap-muted"> {tr("pn.integrations.AccountsGroup.searchingAndReadingMailFiles")}</span> })}</span>
          </label>
          <details className="ap-int__tools">
            <summary>{trRich("pn.integrations.AccountsGroup.toolsAlwaysAskFirst", { count: a.tools.length, count2: writes.length })}</summary>
            <ul>
              {a.tools.map((t) => (
                <li key={t.name}>
                  <code>{t.name}</code> <span className="ap-muted">{t.title}</span>{' '}
                  <span className="ap-pill" data-decision={t.effect === 'read' && a.trustReads ? 'allow' : 'ask'}>{t.effect === 'read' ? (a.trustReads ? tr("pn.integrations.AccountsGroup.runsFreely") : tr("pn.integrations.AccountsGroup.asksUntilTrusted")) : t.notifies ? tr("pn.integrations.AccountsGroup.asksFirstReachesOtherPeople") : tr("pn.integrations.AccountsGroup.asksFirst")}</span>
                </li>
              ))}
            </ul>
          </details>
        </>
      )}
    </section>
  )
}
