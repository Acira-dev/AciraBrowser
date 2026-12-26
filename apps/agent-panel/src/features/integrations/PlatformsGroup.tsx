// SPDX-License-Identifier: AGPL-3.0-only
// Integrations > "Connect many apps at once": Klavis, Pipedream, Composio, Zapier. Two ways in for each: Acira's own connection (you only need to be
// signed in to Acira) or your own key. Connecting an app opens the vendor's own sign-in page in a tab on YOUR click; the connector it makes still shows
// its exact address and waits for your OK, and every call it makes still asks first. Keys are typed once and never shown again.
import { useCallback, useEffect, useMemo, useState } from 'react'
import { openSettings } from '../../state/app'
import { call } from '../agents/model'
import { MANAGED_REASON, type DailyLimitView, type PlatformApp, type PlatformView } from './model'
import { ConnectorConfirm, Note, Problem, useAct } from './shared'

import { tr, trRich } from '../../ui/tr'
const POLL_MS = 3000

export function PlatformsGroup({ platforms, onChanged, limit, limitedUntil }: { platforms: PlatformView[]; onChanged(): void | Promise<void>; limit?: DailyLimitView; limitedUntil?: number }) {
  // While Acira's daily allowance for connected apps is used up: nothing here polls or retries by itself before it resets (`limitedUntil`, epoch ms)
  const blocked = (): boolean => limitedUntil !== undefined && Date.now() < limitedUntil
  return (
    <div className="ap-int__cards" data-testid="platforms-group">
      {limit && blocked() && (
        <div className="ap-int__card" data-testid="daily-limit">
          <Problem text={limit.message} upgrade={limit.upgrade} />
          <p className="ap-int__small ap-muted">{tr("pn.integrations.PlatformsGroup.appsConnectedWithYourOwn")}</p>
        </div>
      )}
      {platforms.map((p) => (
        <PlatformCard key={p.id} p={p} onChanged={onChanged} blocked={blocked} />
      ))}
    </div>
  )
}

function PlatformCard({ p, onChanged, blocked }: { p: PlatformView; onChanged(): void | Promise<void>; blocked(): boolean }) {
  const { busy, problem, upgrade, note, act, fail, say } = useAct()
  const [mode, setMode] = useState<'managed' | 'own_key'>(p.managed.available ? 'managed' : 'own_key')
  const [fields, setFields] = useState<Record<string, string>>({})
  const [env, setEnv] = useState<'production' | 'development'>('production')

  const connect = () =>
    act(async () => {
      const out = await call('integrations.platform', {
        action: 'connect',
        platform: p.id,
        mode,
        ...(mode === 'own_key'
          ? p.id === 'pipedream'
            ? { clientId: fields.clientId ?? '', clientSecret: fields.clientSecret ?? '', projectId: fields.projectId ?? '', environment: env }
            : { apiKey: fields.apiKey ?? '' }
          : {}),
      })
      if (!out.ok) return fail(out)
      setFields({})
      say(p.id === 'composio' ? tr("pn.integrations.PlatformsGroup.connectedReviewTheAddressBelow") : tr("pn.integrations.PlatformsGroup.isConnectedPickAppsBelow", { name: p.name }))
      await onChanged()
    })

  const disconnect = () =>
    act(async () => {
      const out = await call('integrations.platform', { action: 'disconnect', platform: p.id })
      if (!out.ok) return fail(out)
      say(`${p.name} is disconnected and its connectors were removed.`)
      await onChanged()
    })

  return (
    <section className="ap-int__card" aria-label={p.name} data-connected={p.connected ? '' : undefined}>
      <div className="ap-int__head">
        <div className="ap-int__who">
          <strong>{p.name}</strong>
          <span className="ap-int__small ap-muted">{p.scale}</span>
        </div>
        {p.connected && <span className="ap-pill" data-decision="allow">{p.mode === 'managed' ? tr("pn.integrations.PlatformsGroup.connectedThroughAcira") : tr("pn.integrations.PlatformsGroup.connectedWithYourKey")}</span>}
      </div>
      <p className="ap-int__small">{p.tagline}</p>
      {p.note && <p className="ap-int__small ap-muted">{p.note}</p>}
      <Problem text={problem} upgrade={upgrade} />
      <Note text={note} />

      {p.id === 'zapier' ? (
        <div className="ap-row">
          <button type="button" className="ap-btn acira-button acira-button-quiet ap-btn--sm" onClick={() => openSettings('connectors')}>{tr("pn.integrations.PlatformsGroup.addZapierInConnectors")}</button>
        </div>
      ) : !p.connected ? (
        <div className="ap-int__form">
          {p.id !== 'composio' && (
            <fieldset className="ap-int__modes">
              <legend className="ap-int__small ap-muted">{tr("pn.integrations.PlatformsGroup.howDoYouWantTo")}</legend>
              {/* an option that cannot work in this build is not offered four times with the same excuse (UX pass FC, U3-36); "sign in first" is something the person can act on, so it stays */}
              {(p.managed.available || p.managed.reason === 'sign_in') && <label className="ap-check">
                <input type="radio" name={`mode-${p.id}`} checked={mode === 'managed'} disabled={!p.managed.available} onChange={() => setMode('managed')} />
                <span>
                  {trRich("pn.integrations.PlatformsGroup.useAciraSConnection", { span: !p.managed.available && p.managed.reason && <span className="ap-muted"> · {MANAGED_REASON[p.managed.reason]}</span> })}</span>
              </label>}
              <label className="ap-check">
                <input type="radio" name={`mode-${p.id}`} checked={mode === 'own_key'} onChange={() => setMode('own_key')} />
                <span>{trRich("pn.integrations.PlatformsGroup.useMyOwn", { key: p.id === 'pipedream' ? tr("pn.integrations.PlatformsGroup.pipedreamClient") : 'key' })}</span>
              </label>
            </fieldset>
          )}
          {mode === 'own_key' && (
            <div className="ap-int__fields">
              {p.ownKey.fields.map((f) => (
                <label key={f.key} className="ap-field">
                  <span>{f.label}</span>
                  <input
                    type={f.secret ? 'password' : 'text'}
                    autoComplete="off"
                    spellCheck={false}
                    placeholder={f.placeholder}
                    value={fields[f.key] ?? ''}
                    onChange={(e) => setFields({ ...fields, [f.key]: e.target.value })}
                  />
                </label>
              ))}
              {p.id === 'pipedream' && (
                <label className="ap-field">
                  <span>{tr("pn.integrations.PlatformsGroup.environment")}</span>
                  <select value={env} onChange={(e) => setEnv(e.target.value as 'production' | 'development')}>
                    <option value="production">production</option>
                    <option value="development">development</option>
                  </select>
                </label>
              )}
              <p className="ap-int__small ap-muted">{trRich("pn.integrations.PlatformsGroup.keptEncryptedOnThisComputer", { name: p.name })}</p>
            </div>
          )}
          <div className="ap-row">
            <button type="button" className="ap-btn acira-button acira-button-secondary ap-btn--sm ap-btn--primary" disabled={busy || (mode === 'managed' && !p.managed.available)} onClick={() => void connect()}>
              {trRich("pn.agents.AgentsSection.connect", { name: p.name })}</button>
            <a className="ap-int__small" href={p.helpUrl} target="_blank" rel="noreferrer noopener">{trRich("pn.integrations.PlatformsGroup.about", { name: p.name })}</a>
          </div>
        </div>
      ) : (
        <>
          {p.secretsInMemoryOnly && <p className="ap-int__small ap-muted">{tr("pn.integrations.PlatformsGroup.noSecureStorageHereYour")}</p>}
          {p.id === 'klavis' && <KlavisApps p={p} onChanged={onChanged} blocked={blocked} />}
          {p.id === 'pipedream' && <PipedreamApps p={p} onChanged={onChanged} blocked={blocked} />}
          <ConnectorConfirm connectors={p.connectors} onChanged={onChanged} />
          <div className="ap-row">
            <button type="button" className="ap-btn acira-button acira-button-quiet acira-button-danger ap-btn--sm ap-btn--stop" disabled={busy} onClick={() => void disconnect()}>{trRich("pn.integrations.ChannelsGroup.disconnect", { name: p.name })}</button>
          </div>
        </>
      )}
    </section>
  )
}

// ---- Klavis ---------------------------------------------------------------------------------------------------------

function KlavisApps({ p, onChanged, blocked }: { p: PlatformView; onChanged(): void | Promise<void>; blocked(): boolean }) {
  const { busy, problem, upgrade, note, act, fail, say } = useAct()
  const [picked, setPicked] = useState<string[]>([])
  const [filter, setFilter] = useState('')
  const [links, setLinks] = useState<Array<{ app: string; kind: 'oauth' | 'api_key'; ready: boolean }>>([])
  const [keys, setKeys] = useState<Record<string, string>>({})
  const waiting = p.apps.some((a) => a.waiting)

  const check = useCallback(async () => {
    const out = await call('integrations.platform', { action: 'klavisStatus' })
    // a daily limit that began mid-poll: re-read the overview once (it then shows the limit and the polling below stops); no retry
    if (out.ok || out.code === 'broker_daily_limit') await onChanged()
  }, [onChanged])

  useEffect(() => {
    if (!waiting) return
    // no automatic call to Acira's service before its daily allowance resets (own-key platforms are not affected)
    const t = setInterval(() => {
      if (p.mode === 'managed' && blocked()) return
      void check()
    }, POLL_MS)
    return () => clearInterval(t)
  }, [waiting, check])

  const shown = useMemo(() => p.apps.filter((a) => !filter || a.name.toLowerCase().includes(filter.toLowerCase())), [p.apps, filter])

  const connectPicked = () =>
    act(async () => {
      const out = await call<{ links: Array<{ app: string; kind: 'oauth' | 'api_key'; ready: boolean }> }>('integrations.platform', { action: 'klavisApps', apps: picked })
      if (!out.ok) return fail(out)
      setLinks(out.links)
      setPicked([])
      say(tr("pn.integrations.PlatformsGroup.nowOpenEachSignIn"))
      await onChanged()
    })

  return (
    <div className="ap-int__apps">
      <Problem text={problem} upgrade={upgrade} />
      <Note text={note} />
      <input className="ap-input" type="search" aria-label={tr("pn.integrations.PlatformsGroup.filterApps")} placeholder={tr("pn.integrations.PlatformsGroup.filterApps")} value={filter} onChange={(e) => setFilter(e.target.value)} />
      <ul className="ap-int__grid" aria-label={tr("pn.integrations.PlatformsGroup.apps")}>
        {shown.map((a) => (
          <AppTile
            key={a.key}
            a={a}
            picked={picked.includes(a.key)}
            busy={busy}
            onPick={(on) => setPicked(on ? [...picked, a.key] : picked.filter((x) => x !== a.key))}
            onRemove={() =>
              void act(async () => {
                const out = await call('integrations.platform', { action: 'klavisRemove', app: a.key })
                if (!out.ok) return fail(out)
                await onChanged()
              })
            }
          />
        ))}
      </ul>
      <div className="ap-row">
        <button type="button" className="ap-btn acira-button acira-button-secondary ap-btn--sm ap-btn--primary" disabled={busy || picked.length === 0} onClick={() => void connectPicked()}>
          {trRich("pn.integrations.PlatformsGroup.connectSelectedApp", { length: picked.length || '' })}</button>
        <button type="button" className="ap-btn acira-button acira-button-quiet ap-btn--sm" disabled={busy} onClick={() => void act(check)}>{tr("setup.default.checkAgain")}</button>
      </div>
      {links.length > 0 && (
        <ul className="ap-int__links" aria-label={tr("pn.integrations.PlatformsGroup.signInLinks")}>
          {links.map((l) => (
            <li key={l.app} className="ap-int__row">
              <span>{l.app}</span>
              {l.ready ? (
                l.kind === 'oauth' ? (
                  <button
                    type="button"
                    className="ap-btn acira-button acira-button-quiet ap-btn--sm"
                    disabled={busy}
                    onClick={() =>
                      void act(async () => {
                        const out = await call('integrations.platform', { action: 'openLink', platform: 'klavis', app: l.app })
                        if (!out.ok) fail(out)
                      })
                    }
                  >
                    {trRich("pn.integrations.PlatformsGroup.openSignInFor", { app: l.app })}</button>
                ) : (
                  <span className="ap-row">
                    <input className="ap-input" type="password" autoComplete="off" aria-label={tr("pn.integrations.PlatformsGroup.keyFor", { app: l.app })} placeholder={tr("tor.onionAuth.placeholder")} value={keys[l.app] ?? ''} onChange={(e) => setKeys({ ...keys, [l.app]: e.target.value })} />
                    <button
                      type="button"
                      className="ap-btn acira-button acira-button-quiet ap-btn--sm"
                      disabled={busy || !keys[l.app]}
                      onClick={() =>
                        void act(async () => {
                          const out = await call('integrations.platform', { action: 'klavisKey', app: l.app, apiKey: keys[l.app] ?? '' })
                          if (!out.ok) return fail(out)
                          setKeys({ ...keys, [l.app]: '' })
                          await onChanged()
                        })
                      }
                    >
                      {tr("pn.integrations.PlatformsGroup.saveKey")}
                    </button>
                  </span>
                )
              ) : (
                <span className="ap-muted ap-int__small">{tr("pn.integrations.PlatformsGroup.noSignInNeededOr")}</span>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

function AppTile({ a, picked, busy, onPick, onRemove }: { a: PlatformApp; picked: boolean; busy: boolean; onPick(on: boolean): void; onRemove(): void }) {
  return (
    <li className="ap-int__tile" data-connected={a.connected ? '' : undefined}>
      <div className="ap-int__tilebody">
        <strong>{a.name}</strong>
        {a.description && <span className="ap-int__small ap-muted">{a.description}</span>}
      </div>
      {a.connected ? (
        <button type="button" className="ap-btn acira-button acira-button-quiet ap-btn--sm" disabled={busy} aria-label={tr("se.removeAria", { name: a.name })} onClick={onRemove}>{tr("acirasidebar.remove")}</button>
      ) : a.waiting ? (
        <span className="ap-int__small ap-muted">{tr("pn.integrations.PlatformsGroup.waitingForSignIn")}</span>
      ) : (
        <label className="ap-check">
          <input type="checkbox" aria-label={tr("pn.integrations.PlatformsGroup.select", { name: a.name })} checked={picked} onChange={(e) => onPick(e.target.checked)} />
          <span>{tr("sitelist.add")}</span>
        </label>
      )}
    </li>
  )
}

// ---- Pipedream -------------------------------------------------------------------------------------------------------

interface PdApp {
  slug: string
  name: string
  description: string
  logo?: string
  connected: boolean
}

function PipedreamApps({ p, onChanged, blocked }: { p: PlatformView; onChanged(): void | Promise<void>; blocked(): boolean }) {
  const { busy, problem, upgrade, note, act, fail, say } = useAct()
  const [q, setQ] = useState('')
  const [results, setResults] = useState<PdApp[]>([])
  const [next, setNext] = useState<string | undefined>()
  const [waiting, setWaiting] = useState<string[]>([])

  const search = (after?: string) =>
    act(async () => {
      const out = await call<{ apps: PdApp[]; next?: string }>('integrations.platform', { action: 'pipedreamApps', q, ...(after ? { after } : {}) })
      if (!out.ok) return fail(out)
      setResults(after ? [...results, ...out.apps] : out.apps)
      setNext(out.next)
    })

  const check = useCallback(
    async (app: string) => {
      const out = await call<{ connected: boolean }>('integrations.platform', { action: 'pipedreamStatus', app })
      if (out.ok && out.connected) {
        setWaiting((w) => w.filter((x) => x !== app))
        await onChanged()
      } else if (!out.ok && out.code === 'broker_daily_limit') await onChanged() // re-read once: the overview then shows the limit and polling stops
    },
    [onChanged],
  )

  useEffect(() => {
    if (waiting.length === 0) return
    // no automatic call to Acira's service before its daily allowance resets (own-key platforms are not affected)
    const t = setInterval(() => {
      if (p.mode === 'managed' && blocked()) return
      waiting.forEach((a) => void check(a))
    }, POLL_MS)
    return () => clearInterval(t)
  }, [waiting, check])

  const connectApp = (app: PdApp) =>
    act(async () => {
      const out = await call('integrations.platform', { action: 'pipedreamConnect', app: app.slug })
      if (!out.ok) return fail(out)
      setWaiting((w) => [...new Set([...w, app.slug])])
      say(tr("pn.integrations.PlatformsGroup.aTabOpenedSoYou", { name: app.name }))
    })

  const connected = p.apps.filter((a) => a.connected)
  return (
    <div className="ap-int__apps">
      <Problem text={problem} upgrade={upgrade} />
      <Note text={note} />
      {connected.length > 0 && (
        <ul className="ap-int__grid" aria-label={tr("pn.activity.model.connectedApps")}>
          {connected.map((a) => (
            <AppTile
              key={a.key}
              a={a}
              picked={false}
              busy={busy}
              onPick={() => undefined}
              onRemove={() =>
                void act(async () => {
                  const out = await call('integrations.platform', { action: 'pipedreamRemove', app: a.key })
                  if (!out.ok) return fail(out)
                  say(tr("pn.integrations.PlatformsGroup.isDisconnectedHereAndAt", { name: a.name }))
                  await onChanged()
                })
              }
            />
          ))}
        </ul>
      )}
      <form
        className="ap-row"
        onSubmit={(e) => {
          e.preventDefault()
          void search()
        }}
      >
        <input className="ap-input" type="search" aria-label={tr("pn.integrations.PlatformsGroup.searchApps")} placeholder={tr("pn.integrations.PlatformsGroup.search3000AppsGmail")} value={q} onChange={(e) => setQ(e.target.value)} />
        <button type="submit" className="ap-btn acira-button acira-button-quiet ap-btn--sm" disabled={busy}>{tr("section.search")}</button>
      </form>
      {results.length > 0 && (
        <ul className="ap-int__grid" aria-label={tr("pn.integrations.PlatformsGroup.searchResults")}>
          {results.map((a) => (
            <li key={a.slug} className="ap-int__tile">
              <div className="ap-int__tilebody">
                <strong>{a.name}</strong>
                {a.description && <span className="ap-int__small ap-muted">{a.description}</span>}
              </div>
              {a.connected || connected.some((c) => c.key === a.slug) ? (
                <span className="ap-int__small ap-muted">{tr("tor.phase.connected")}</span>
              ) : waiting.includes(a.slug) ? (
                <button type="button" className="ap-btn acira-button acira-button-quiet ap-btn--sm" disabled={busy} onClick={() => void act(() => check(a.slug))}>{tr("setup.default.checkAgain")}</button>
              ) : (
                <button type="button" className="ap-btn acira-button acira-button-secondary ap-btn--sm ap-btn--primary" disabled={busy} aria-label={tr("pn.agents.AgentsSection.connect", { name: a.name })} onClick={() => void connectApp(a)}>{tr("vpn.control.connect")}</button>
              )}
            </li>
          ))}
        </ul>
      )}
      {next && (
        <div className="ap-row">
          <button type="button" className="ap-btn acira-button acira-button-quiet ap-btn--sm" disabled={busy} onClick={() => void search(next)}>{tr("pn.integrations.PlatformsGroup.moreResults")}</button>
        </div>
      )}
    </div>
  )
}
