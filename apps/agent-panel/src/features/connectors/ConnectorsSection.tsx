// SPDX-License-Identifier: AGPL-3.0-only
// Settings > Connectors: one-click apps (Slack, Notion, Linear, ...) and any MCP server. Connect = see the exact address, sign in on the
// vendor's own page, see the tools: read-only ones run without asking (if you leave that on), everything else asks first. Their results are
// untrusted text. A tool the server changes after you trusted it drops trust until you review the diff. Every tool call still passes Acira's gate.
// "Add a connector" keeps the advanced path: a program on this computer, or a web address with your own headers.
import { ConnectorLogo } from './ConnectorLogo'
import { ConnectKey, ConnectorTile } from './ConnectorTile'
import { Segmented } from '@browser/components/Segmented'
import { HowItWorks } from '../../settings/HowItWorks'
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { call } from '../agents/model'
import './connectors.css'
import { DirectoryView } from './DirectoryView'
import { tierLabel } from './directory-model'
import { AUTH_TEXT, describeDrift, hostOf, isReady, normalizeCatalog, normalizeConnectors, parseArgs, parseEnv, parseHeaders, STATE_TEXT, type CatalogItem, type ConnectorView } from './model'

import { tr, trRich, type MessageId, currentLocale, listFacts } from '../../ui/tr'
import { ListLoading, useListMotion, useSkeletonGate } from '../../ui/motion/a-list'
const POLL_MS = 1500

/** A tool that changes something (anything that is not a read; an older answer without a kind falls back to the server's read-only claim). */
const isChange = (t: { kind?: string; readOnlyHint?: boolean }): boolean => (t.kind ? t.kind !== 'read' : !t.readOnlyHint)
const KIND_BADGE: Partial<Record<string, MessageId>> = { send: 'pn.connectors.ReadyMade.sends', delete: 'pn.connectors.ReadyMade.deletes', pay: 'pn.connectors.ReadyMade.pays' }

export function ConnectorsSection() {
  const [items, setItems] = useState<ConnectorView[]>([])
  const [catalog, setCatalog] = useState<CatalogItem[]>([])
  const [redirectUrl, setRedirectUrl] = useState('')
  const [managed, setManaged] = useState<{ directory: boolean; restricted: boolean; localServers: boolean }>({ directory: true, restricted: false, localServers: true })
  const [loaded, setLoaded] = useState(false)
  const [adding, setAdding] = useState(false)
  const [connecting, setConnecting] = useState<CatalogItem | undefined>()
  const [reviewId, setReviewId] = useState<string | undefined>()
  const [open, setOpen] = useState<string | undefined>()
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | undefined>()
  const [note, setNote] = useState<string | undefined>()
  const [query, setQuery] = useState('')
  const [sheet, setSheet] = useState<CatalogItem | undefined>()
  const [browsing, setBrowsing] = useState(false)
  const [addInitial, setAddInitial] = useState<{ name: string; command: string; args: string } | undefined>()
  const mounted = useRef(true)

  const refresh = useCallback(async () => {
    const out = await call<{ connectors: ConnectorView[]; catalog?: CatalogItem[]; redirectUrl?: string; managed?: { directory: boolean; restricted: boolean; localServers: boolean } }>('connectors.list', { catalog: true })
    if (!mounted.current) return
    if (out.ok) {
      setItems(normalizeConnectors(out))
      const cat = normalizeCatalog(out)
      if (cat.length) setCatalog(cat)
      if (typeof out.redirectUrl === 'string') setRedirectUrl(out.redirectUrl)
      if (out.managed) setManaged(out.managed)
    }
    setLoaded(true)
  }, [])

  useEffect(() => {
    mounted.current = true
    void refresh()
    return () => {
      mounted.current = false
    }
  }, [refresh])

  // While a sign-in page is open, watch for it to finish (the main process completes it in the background).
  const authorizing = items.some((c) => c.authState === 'authorizing')
  useEffect(() => {
    if (!authorizing) return
    const t = setInterval(() => void refresh(), POLL_MS)
    return () => clearInterval(t)
  }, [authorizing, refresh])

  const act = async (fn: () => Promise<void>) => {
    setBusy(true)
    setProblem(undefined)
    setNote(undefined)
    try {
      await fn()
    } finally {
      if (mounted.current) setBusy(false)
    }
  }

  const toggle = (id: string, payload: Record<string, unknown>) =>
    act(async () => {
      const out = await call('connectors.toggle', { id, ...payload })
      if (!out.ok) setProblem(out.message)
      await refresh()
    })

  const signIn = (c: ConnectorView) =>
    act(async () => {
      const out = await call('connectors.toggle', { id: c.id, oauth: 'connect' })
      if (!out.ok) setProblem(out.message)
      else setNote(tr("pn.connectors.ConnectorsSection.aTabOpenedSoYou", { name: c.name }))
      await refresh()
    })

  const disconnect = (c: ConnectorView) =>
    act(async () => {
      const out = await call<{ revoked?: string }>('connectors.toggle', { id: c.id, oauth: 'disconnect' })
      if (!out.ok) setProblem(out.message)
      else setNote(out.revoked === 'revoked' ? `${c.name} is disconnected and its access was revoked.` : tr("pn.connectors.ConnectorsSection.isDisconnectedHereItsServer", { name: c.name }))
      await refresh()
    })

  const remove = (id: string) =>
    act(async () => {
      const out = await call('connectors.remove', { id })
      if (!out.ok) setProblem(out.message)
      setReviewId(undefined)
      await refresh()
    })

  const reload = (id: string) =>
    act(async () => {
      await call('connectors.list', { refresh: true, id })
      await refresh()
    })

  const review = items.find((c) => c.id === reviewId)
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase()
    return q ? catalog.filter((c) => c.name.toLowerCase().includes(q) || c.description.toLowerCase().includes(q)) : catalog
  }, [catalog, query])

  /** The one line under an app's name: where it stands when it is added, else what it is. */
  const rowLine = (c: CatalogItem, conn: ConnectorView | undefined): string => {
    if (conn) {
      if (conn.authState === 'needs_reauth') return tr("pn.connectors.ReadyMade.needsSignIn")
      if (conn.authState === 'signed_in' || (conn.auth !== 'oauth' && conn.confirmed && conn.enabled)) return conn.accountLabel ? tr("pn.connectors.ReadyMade.connectedAs", { account: conn.accountLabel }) : tr("pn.connectors.ReadyMade.connected")
      return STATE_TEXT[conn.state]
    }
    return c.description
  }

  const gate = useSkeletonGate(loaded)
  if (!loaded) return <ListLoading text={tr("pn.connectors.ConnectorsSection.loadingConnectors")} gate={gate} />

  return (
    <div className="ap-conn" data-testid="connectors-section">
      <HowItWorks>
      <p className="ap-conn__lead">
        {tr("pn.connectors.ConnectorsSection.connectorsGiveAciraExtraTools")}
      </p>
      </HowItWorks>
      {(!managed.directory || managed.restricted || !managed.localServers) && (
        <div className="ap-muted ent-note" data-locked="" data-testid="connectors-managed">
          <p><small className="ent-locked">{tr("ent.setByOrg")}</small></p>
          {!managed.directory && <p><small>{tr('pn.connectors.Directory.disabled')}</small></p>}
          {managed.restricted && <p><small>{tr('pn.connectors.Directory.restricted')}</small></p>}
          {!managed.localServers && <p><small>{tr('pn.connectors.Directory.localForbidden')}</small></p>}
        </div>
      )}
      {problem && <p className="ap-conn__problem" role="alert">{problem}</p>}
      {note && <p className="ap-conn__small" role="status">{note}</p>}

      <ul className="ap-conn__list" aria-label={tr("aciraSettings.connectors")}>
        {items.map((c) => (
          <li key={c.id} id={`conn-${c.id}`} className="ap-conn__item" data-state={c.state}>
            <div className="ap-conn__head">
              <div className="ap-conn__who">
                <ConnectorLogo catalogId={c.catalogId} origin={c.origin} url={c.url} pinnedUrl={catalog.find((x) => x.id === c.catalogId)?.url} name={c.name} />
                <strong>{c.name}</strong>
                {c.origin && <span className="ap-muted" data-testid="origin-line">{tr("pn.connectors.Directory.originLine", { tier: tierLabel(c.origin.tier), host: c.origin.host || tr("pn.connectors.Directory.runsComputer") })}</span>}
                <span className="ap-muted">{c.transport === 'stdio' ? tr("pn.connectors.ConnectorsSection.programOnThisComputer") : c.auth === 'oauth' ? tr("pn.connectors.ConnectorsSection.signsIn") : tr("pn.connectors.ConnectorsSection.webAddress")} · {STATE_TEXT[c.state]}{c.accountLabel && c.authState === 'signed_in' ? ` · ${tr("pn.connectors.ReadyMade.connectedAs", { account: c.accountLabel })}` : ''}</span>
              </div>
              <div className="ap-row">
                {c.state === 'needs_confirmation' ? (
                  <button type="button" className="ap-btn acira-button acira-button-secondary ap-btn--sm ap-btn--primary" disabled={busy} onClick={() => setReviewId(c.id)}>{tr("pn.connectors.ConnectorsSection.reviewAndStart")}</button>
                ) : (
                  <label className="ap-check">
                    <input type="checkbox" checked={c.enabled} disabled={busy} onChange={(e) => void toggle(c.id, { enabled: e.target.checked })} />
                    <span className="ap-sr-only">{tr("usage.on")}</span>
                  </label>
                )}
                {c.confirmed && c.auth === 'oauth' && c.authState === 'authorizing' && (
                  <button type="button" className="ap-btn acira-button acira-button-quiet ap-btn--sm" disabled={busy} onClick={() => void toggle(c.id, { oauth: 'cancel' })}>{tr("pn.connectors.ConnectorsSection.cancelSignIn")}</button>
                )}
                {c.confirmed && c.enabled && c.auth === 'oauth' && (c.authState === 'signed_out' || c.authState === 'needs_reauth') && (
                  <button type="button" className="ap-btn acira-button acira-button-secondary ap-btn--sm ap-btn--primary" disabled={busy} onClick={() => void signIn(c)}>{c.authState === 'needs_reauth' ? tr("pn.chat.ChatError.signInAgain") : tr("websiteauthdialog.signIn")}</button>
                )}
                {c.confirmed && c.auth === 'oauth' && c.authState === 'signed_in' && (
                  <button type="button" className="ap-btn acira-button acira-button-quiet ap-btn--sm" disabled={busy} onClick={() => void disconnect(c)}>{tr("vpn.control.disconnect")}</button>
                )}
                {c.confirmed && c.auth !== 'oauth' && <button type="button" className="ap-btn acira-button acira-button-quiet ap-btn--sm" disabled={busy || !c.enabled} onClick={() => void reload(c.id)}>{tr("pn.connectors.ConnectorsSection.reloadTools")}</button>}
                {c.confirmed && c.auth === 'oauth' && c.authState === 'signed_in' && <button type="button" className="ap-btn acira-button acira-button-quiet ap-btn--sm" disabled={busy || !c.enabled} onClick={() => void reload(c.id)}>{tr("pn.connectors.ConnectorsSection.reloadTools")}</button>}
                <button type="button" className="ap-btn acira-button acira-button-quiet acira-button-danger ap-btn--sm ap-btn--stop" disabled={busy} onClick={() => void remove(c.id)}>{tr("acirasidebar.remove")}</button>
              </div>
            </div>
            {c.authState === 'needs_reauth' && <p className="ap-conn__problem" role="alert">{trRich("pn.connectors.ConnectorsSection.yourSignInToEnded", { name: c.name })}</p>}
            {c.error && <p className="ap-conn__problem">{c.error}</p>}
            {(c.nameClashes?.length ?? 0) > 0 && (
              <p className="ap-conn__problem" data-testid="connector-name-clash">
                {trRich("pn.connectors.ConnectorsSection.becauseAnotherConnectorAlreadyHas", { out: c.nameClashes!.length === 1 ? tr("pn.connectors.ConnectorsSection.aToolWasLeftOut") : tr('pn.n.toolsLeftOut', { count: c.nameClashes!.length }), join: listFacts(c.nameClashes!.slice(0, 3)) })}</p>
            )}
            {c.secretsInMemoryOnly && <p className="ap-conn__small ap-muted">{tr("pn.connectors.ConnectorsSection.noSecureStorageHereIts")}</p>}
            {(c.drift?.length ?? 0) > 0 && (
              <div className="ap-conn__drift" role="alert" data-testid="connector-drift">
                <strong>{c.origin ? trRich("pn.connectors.Directory.changedSinceAdded", { name: c.name }) : trRich("pn.connectors.ConnectorsSection.changedItsToolsSinceYou", { name: c.name })}</strong>
                <ul>
                  {c.drift!.map((d) => (
                    <li key={`${d.tool}:${d.change}`}>{describeDrift(d)}</li>
                  ))}
                </ul>
                <p className="ap-conn__small">{tr("pn.connectors.ConnectorsSection.trustForReadsIsOff")}</p>
                <button type="button" className="ap-btn acira-button acira-button-quiet ap-btn--sm" disabled={busy} onClick={() => void toggle(c.id, { acceptChanges: true })}>{tr("pn.connectors.ConnectorsSection.acceptTheChanges")}</button>
              </div>
            )}
            {c.confirmed && (
              <>
                <label className="ap-check">
                  <input type="checkbox" checked={c.trustReads} disabled={busy || (c.drift?.length ?? 0) > 0} onChange={(e) => void toggle(c.id, { trustReads: e.target.checked })} />
                  <span>
                    {trRich("pn.connectors.ConnectorsSection.trustItsReadOnlyTools2", { span: <span className="ap-muted"> {tr("pn.connectors.ConnectorsSection.onlyToolsTheServerMarks")}</span> })}</span>
                </label>
                <label className="ap-check">
                  <input type="checkbox" checked={c.readOnlyMode === true} disabled={busy} onChange={(e) => void toggle(c.id, { readOnlyMode: e.target.checked })} />
                  <span>
                    {tr("pn.connectors.ReadyMade.onlyRead")}<span className="ap-muted"> {tr("pn.connectors.ReadyMade.onlyReadHelp")}</span></span>
                </label>
                <button type="button" className="ap-conn__tools" aria-expanded={open === c.id} onClick={() => setOpen(open === c.id ? undefined : c.id)}>
                  {c.tools.length === 0 ? tr("pn.connectors.ConnectorsSection.noToolsListedYet") : toolSummary(c)}
                </button>
                {c.lazyTools && c.tools.length > 0 && (
                  <p className="ap-conn__small ap-muted" data-testid="lazy-note">
                    {trRich("pn.connectors.ConnectorsSection.youHaveALotOf", { here: c.schemaTokens ? tr("pn.connectors.ConnectorsSection.aboutTokensOfToolDescriptions", { toLocaleString: c.schemaTokens.toLocaleString(currentLocale()) }) : '' })}</p>
                )}
                {open === c.id && c.tools.length > 0 && (
                  <ul className="ap-conn__toollist" aria-label={tr("pn.connectors.ConnectorsSection.toolsOf", { name: c.name })}>
                    {[...c.tools].sort((x, y) => Number(isChange(x)) - Number(isChange(y))).map((t, i, all) => {
                      const on = t.enabled !== false
                      const pinned = (c.askTools ?? []).includes(t.toolName)
                      const allowed = t.allowed ?? (t.readOnlyHint && c.trustReads)
                      const change = isChange(t)
                      const head = i === 0 || isChange(all[i - 1]!) !== change ? <li key={`h-${change ? 'c' : 'r'}`} className="ap-conn__group" role="presentation">{change ? tr("pn.connectors.ReadyMade.changes") : tr("pn.connectors.ReadyMade.reads")}</li> : null
                      const leftOut = c.readOnlyMode === true && change
                      return (
                        <Fragment key={t.name}>
                        {head}
                        <li data-off={on ? undefined : ''}>
                          <label className="ap-check ap-conn__onoff">
                            <input
                              type="checkbox"
                              checked={on}
                              disabled={busy || leftOut}
                              aria-label={tr("pn.connectors.ConnectorsSection.use", { toolName: t.toolName })}
                              onChange={(e) => void toggle(c.id, { disabledTools: e.target.checked ? (c.disabledTools ?? []).filter((n) => n !== t.toolName) : [...new Set([...(c.disabledTools ?? []), t.toolName])] })}
                            />
                          </label>
                          {t.label && t.label !== t.name && <span className="ap-conn__label">{t.label}</span>}
                          <code>{t.name}</code>
                          {t.kind && KIND_BADGE[t.kind] && on && <span className="ap-pill" data-decision="ask">{tr(KIND_BADGE[t.kind]!)}</span>}
                          {!on && <span className="ap-pill" data-decision="block">{leftOut && !(c.disabledTools ?? []).includes(t.toolName) ? tr("pn.connectors.ReadyMade.leftOut") : tr("pn.connectors.ConnectorsSection.offTheAssistantCannotUse")}</span>}
                          {on && (
                            <span className="ap-pill" data-decision={allowed ? 'allow' : 'ask'}>
                              {allowed ? tr("pn.connectors.ConnectorsSection.readOnlyRunsFreely") : t.readOnlyHint ? (c.trustReads ? tr("pn.connectors.ConnectorsSection.asksYouChoseToKeep") : tr("pn.connectors.ConnectorsSection.readOnlyStillAsks")) : 'asks'}
                            </span>
                          )}
                          {t.changed && <span className="ap-pill" data-decision="ask">changed</span>}
                          {on && t.readOnlyHint && c.trustReads && (
                            <label className="ap-check ap-conn__askanyway">
                              <input
                                type="checkbox"
                                checked={pinned}
                                disabled={busy}
                                aria-label={tr("pn.connectors.ConnectorsSection.keepAskingBefore", { toolName: t.toolName })}
                                onChange={(e) => void toggle(c.id, { askTools: e.target.checked ? [...(c.askTools ?? []), t.toolName] : (c.askTools ?? []).filter((n) => n !== t.toolName) })}
                              />
                              <span>{tr("pn.connectors.ConnectorsSection.keepAsking")}</span>
                            </label>
                          )}
                          {t.description && <span className="ap-muted ap-conn__desc">{t.description}</span>}
                        </li>
                        </Fragment>
                      )
                    })}
                  </ul>
                )}
              </>
            )}
          </li>
        ))}
      </ul>

      {review && (
        <section className="ap-card ap-conn__confirm" aria-label={tr("pn.connectors.ConnectorsSection.start2", { name: review.name })} data-testid="connector-confirm">
          <div className="ap-card__head"><h3>{trRich("pn.connectors.ConnectorsSection.start", { name: review.name })}</h3></div>
          <p className="ap-conn__small">{trRich("pn.connectors.ConnectorsSection.aciraWill", { address: review.transport === 'stdio' ? 'run exactly this command on this computer' : 'connect to exactly this address' })}</p>
          <pre className="ap-conn__cmd" aria-label={tr("pn.connectors.ConnectorsSection.exactCommand")}>{review.commandLine}</pre>
          {review.transport === 'stdio' && <p className="ap-conn__small ap-muted">{tr("pn.connectors.ConnectorsSection.itRunsAsAProgram")}</p>}
          {review.auth === 'oauth' && <p className="ap-conn__small ap-muted">{tr("pn.connectors.ConnectorsSection.aTabOpensOnThe")}</p>}
          <div className="ap-card__foot">
            <button type="button" className="ap-btn acira-button acira-button-secondary" onClick={() => setReviewId(undefined)}>{tr("rating.notNow")}</button>
            <button
              type="button"
              className="ap-btn acira-button acira-button-secondary ap-btn--primary"
              disabled={busy}
              onClick={() =>
                void act(async () => {
                  const out = await call('connectors.toggle', { id: review.id, confirmCommandLine: review.commandLine, ...(review.auth === 'oauth' ? { oauth: 'connect' } : {}) })
                  if (!out.ok) setProblem(out.message)
                  else if (review.auth === 'oauth') setNote(tr("pn.connectors.ConnectorsSection.aTabOpenedSoYou", { name: review.name }))
                  setReviewId(undefined)
                  await refresh()
                })
              }
            >
              {tr("pn.connectors.ConnectorsSection.allowAndStart")}
            </button>
          </div>
        </section>
      )}

      {browsing && (
        <div hidden={!!connecting || !!sheet}>
          <DirectoryView
            onClose={() => setBrowsing(false)}
            onDetails={(c) => setSheet(c)}
            onConnect={(c) => setConnecting(c)}
            onAdded={async (c) => {
              setBrowsing(false)
              await refresh()
              setReviewId(c.id)
            }}
            onUseCommand={(e) => {
              setAddInitial({ name: e.name, command: e.local?.command ?? '', args: (e.local?.args ?? []).map((a) => (/\s/.test(a) ? JSON.stringify(a) : a)).join(' ') })
              setBrowsing(false)
              setAdding(true)
            }}
          />
        </div>
      )}

      {connecting && (
        <ConnectCard
          item={connecting}
          redirectUrl={redirectUrl}
          onCancel={() => setConnecting(undefined)}
          onDone={async (message) => {
            setConnecting(undefined)
            if (message) setNote(message)
            await refresh()
          }}
        />
      )}

      {sheet && !connecting && (
        <ReadySheet
          c={sheet}
          onClose={() => setSheet(undefined)}
          onConnect={() => {
            setConnecting(sheet)
            setSheet(undefined)
          }}
        />
      )}

      {!connecting && !sheet && !browsing && catalog.length > 0 && (
        <section className="ap-conn__catalog" aria-label={tr("pn.connectors.ConnectorsSection.connectAnApp")} data-testid="connector-catalog">
          <h3 className="ap-conn__h">{tr("pn.connectors.ReadyMade.title")}</h3>
          {catalog.length > 6 && (
            <input type="search" className="ap-conn__search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={tr("pn.connectors.ReadyMade.search")} aria-label={tr("pn.connectors.ReadyMade.search")} autoComplete="off" />
          )}
          {shown.length === 0 && <p className="ap-conn__small ap-muted" role="status">{tr("pn.connectors.ReadyMade.noMatch", { query: query.trim() })}</p>}
          <ul className="ap-conn__grid">
            {shown.map((c) => {
              const conn = c.addedAs ? items.find((x) => x.id === c.addedAs) : undefined
              return (
                <ConnectorTile
                  key={c.id}
                  data-added={c.addedAs ? '' : undefined}
                  title={[c.url ? hostOf(c.url) : c.urlHint ? `like ${hostOf(c.urlHint)}` : '', AUTH_TEXT[c.auth], c.urlStatus === 'unverified' ? 'address not verified' : ''].filter(Boolean).join(' · ') || undefined}
                  logo={<ConnectorLogo catalogId={c.id} name={c.name} />}
                  name={c.name}
                  // one line: the state when there is one (connected as ..., sign in again), else what it is; the address is the row's tooltip (90 r1 review)
                  line={<>
                    {rowLine(c, conn)}
                    <span className="ap-sr-only"> · {AUTH_TEXT[c.auth]}</span>
                    {c.urlStatus === 'unverified' && <span className="ap-sr-only" title={tr("pn.connectors.ConnectorsSection.notConfirmedFromTheVendor")}>{tr("pn.connectors.ConnectorsSection.addressNotVerified")}</span>}
                  </>}
                  detailsLabel={tr("pn.connectors.ReadyMade.detailsOf", { name: c.name })}
                  {...(conn ? {} : { onOpen: () => setSheet(c), notYet: !isReady(c) })}
                  action={conn
                    ? <button type="button" className="ap-btn acira-button acira-button-quiet ap-btn--sm" aria-label={tr("pn.connectors.ReadyMade.manageName", { name: c.name })} onClick={() => document.getElementById(`conn-${conn.id}`)?.scrollIntoView?.({ block: 'center' })}>{tr("pn.connectors.ReadyMade.manage")}</button>
                    : isReady(c) ? <ConnectKey name={c.name} busy={busy} onConnect={() => setConnecting(c)} /> : undefined}
                />
              )
            })}
          </ul>
        </section>
      )}

      {adding ? (
        <AddForm
          initial={addInitial}
          onCancel={() => { setAdding(false); setAddInitial(undefined) }}
          onAdded={async (c) => {
            setAdding(false)
            await refresh()
            setReviewId(c.id)
          }}
        />
      ) : (
        !connecting && !browsing && (
          <div className="ap-row">
            <button type="button" className="ap-btn acira-button acira-button-secondary" onClick={() => setBrowsing(true)} data-testid="browse-all">{tr("pn.connectors.Directory.title")}</button>
            <button type="button" className="ap-btn acira-button acira-button-secondary" onClick={() => setAdding(true)}>{tr("pn.connectors.ConnectorsSection.addAConnector")}</button>
          </div>
        )
      )}
    </div>
  )
}

/** One ready-made app before it is connected: what it can do in plain words (reads / changes things), where its connection comes from, and the way to connect. */
function ReadySheet({ c, onClose, onConnect }: { c: CatalogItem; onClose: () => void; onConnect: () => void }) {
  const ready = isReady(c)
  return (
    <section className="ap-card ap-conn__form" aria-label={tr("pn.connectors.ReadyMade.detailsOf", { name: c.name })} data-testid="ready-sheet">
      <div className="ap-card__head ap-conn__sheethead"><ConnectorLogo catalogId={c.id} name={c.name} size="lg" /><h3>{c.name}</h3></div>
      <p className="ap-conn__small">{c.description}</p>
      {!ready && <p className="ap-conn__small ap-muted" data-testid="not-available-help">{tr("pn.connectors.ReadyMade.notAvailableHelp", { name: c.name })}</p>}
      {c.can && (
        <>
          <p className="ap-conn__gh">{tr("pn.connectors.ReadyMade.reads")}</p>
          <ul className="ap-conn__can">{c.can.reads.map((x) => <li key={x}>{x}</li>)}</ul>
          <p className="ap-conn__gh">{tr("pn.connectors.ReadyMade.changes")}</p>
          <ul className="ap-conn__can">{c.can.changes.map((x) => <li key={x}>{x}</li>)}</ul>
          <p className="ap-conn__small ap-muted">{tr("pn.connectors.ReadyMade.alwaysAsks")}</p>
        </>
      )}
      {c.note && <p className="ap-conn__small ap-muted">{c.note}</p>}
      <p className="ap-conn__small ap-muted">{tr("pn.connectors.ReadyMade.vendorPage", { host: hostOf(c.docsUrl) })}</p>
      <div className="ap-card__foot">
        <button type="button" className="ap-btn acira-button acira-button-secondary" onClick={onClose}>{tr("pn.connectors.ReadyMade.close")}</button>
        <button type="button" className={ready ? 'ap-btn acira-button acira-button-primary ap-btn--primary' : 'ap-btn acira-button acira-button-secondary'} onClick={onConnect}>{ready ? tr("vpn.control.connect") : tr("pn.connectors.ReadyMade.connectOwn")}</button>
      </div>
    </section>
  )
}

function toolSummary(c: ConnectorView): string {
  const total = c.tools.length
  const on = c.tools.filter((t) => t.enabled !== false)
  const off = total - on.length
  const free = on.filter((t) => t.allowed ?? (t.readOnlyHint && c.trustReads)).length
  const tools = tr('pn.n.tool', { count: total })
  const summary = c.trustReads && free > 0 ? tr("pn.connectors.ConnectorsSection.runWithoutAskingAskFirst", { tools, free, ask: on.length - free }) : tools
  return off > 0 ? tr('pn.n.toolsOff', { tools: summary, count: off }) : summary
}

/** One click on a catalog entry: shows the exact address, asks only for what that entry needs, then adds, confirms and signs in. */
function ConnectCard({ item, redirectUrl, onCancel, onDone }: { item: CatalogItem; redirectUrl: string; onCancel: () => void; onDone: (message?: string) => void | Promise<void> }) {
  const [url, setUrl] = useState('')
  const [token, setToken] = useState('')
  const [clientId, setClientId] = useState('')
  const [clientSecret, setClientSecret] = useState('')
  const [trust, setTrust] = useState(item.trustReadsDefault)
  const [error, setError] = useState<string | undefined>()
  const [busy, setBusy] = useState(false)

  const needsInput = item.auth === 'personal_url' ? !url.trim() : item.auth === 'token' ? !token.trim() : item.auth === 'oauth_client' && !item.registered ? !clientId.trim() : false
  const address = item.auth === 'personal_url' ? (url.trim() ? hostOf(url.trim()) : '') : item.url ?? ''

  const submit = async () => {
    setError(undefined)
    setBusy(true)
    const payload: Record<string, unknown> = { catalogId: item.id, trustReads: trust }
    if (item.auth === 'personal_url') payload.url = url.trim()
    if (item.auth === 'token') payload.token = token.trim()
    if (item.auth === 'oauth_client' && !item.registered) {
      payload.oauthClientId = clientId.trim()
      if (clientSecret.trim()) payload.oauthClientSecret = clientSecret.trim()
    }
    const added = await call<{ connector: ConnectorView }>('connectors.add', payload)
    if (!added.ok) {
      setBusy(false)
      return setError(added.message)
    }
    const c = added.connector
    // The address was on this card; pressing Connect is the confirmation of exactly that text.
    const started = await call('connectors.toggle', { id: c.id, confirmCommandLine: c.commandLine, ...(c.auth === 'oauth' ? { oauth: 'connect' } : {}) })
    setBusy(false)
    if (!started.ok) {
      setError(started.message)
      return void onDone()
    }
    await onDone(c.auth === 'oauth' ? tr("pn.connectors.ConnectorsSection.aTabOpenedSoYou", { name: item.name }) : `${item.name} is connected.`)
  }

  return (
    <section className="ap-card ap-conn__form" aria-label={tr("pn.agents.AgentsSection.connect", { name: item.name })} data-testid="connect-card">
      <div className="ap-card__head ap-conn__sheethead"><ConnectorLogo catalogId={item.id} name={item.name} size="lg" /><h3>{trRich("pn.agents.AgentsSection.connect", { name: item.name })}</h3></div>
      <p className="ap-conn__small">{item.description}</p>
      <p className="ap-conn__small">
        {tr("pn.connectors.ConnectorsSection.aciraWillConnectToExactly")}
      </p>
      <pre className="ap-conn__cmd" aria-label={tr("pn.connectors.ConnectorsSection.exactAddress")}>{item.auth === 'personal_url' ? address || (item.urlHint ? tr("pn.connectors.ConnectorsSection.yourAddressLike", { urlHint: item.urlHint }) : 'your address') : item.url}</pre>
      {item.urlStatus === 'unverified' && <p className="ap-conn__problem">{trRich("pn.connectors.ConnectorsSection.thisAddressIsNotConfirmed", { name: item.name, docsUrl: item.docsUrl })}</p>}
      {item.note && <p className="ap-conn__small ap-muted">{item.note}</p>}
      {item.auth === 'personal_url' && (
        <label className="ap-field">
          <span>{trRich("pn.connectors.ConnectorsSection.yourAddressKeptPrivateAnd", { name: item.name })}</span>
          <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://..." autoComplete="off" />
        </label>
      )}
      {item.auth === 'token' && (
        <label className="ap-field">
          <span>{tr("pn.connectors.ConnectorsSection.accessTokenKeptPrivateNever")}</span>
          <input type="password" value={token} onChange={(e) => setToken(e.target.value)} autoComplete="off" />
        </label>
      )}
      {item.auth === 'oauth_client' && !item.registered && (
        <>
          <p className="ap-conn__small ap-muted">{trRich("pn.connectors.ConnectorsSection.inYourAppAllowThis", { name: item.name, code: <code>{redirectUrl || 'http://127.0.0.1:47851/oauth/callback'}</code> })}</p>
          <label className="ap-field">
            <span>{tr("pn.connectors.ConnectorsSection.clientId")}</span>
            <input value={clientId} onChange={(e) => setClientId(e.target.value)} autoComplete="off" />
          </label>
          <label className="ap-field">
            <span>{tr("pn.connectors.ConnectorsSection.clientSecretKeptPrivate")}</span>
            <input type="password" value={clientSecret} onChange={(e) => setClientSecret(e.target.value)} autoComplete="off" />
          </label>
        </>
      )}
      <label className="ap-check">
        <input type="checkbox" checked={trust} onChange={(e) => setTrust(e.target.checked)} />
        <span>
          {trRich("pn.connectors.ConnectorsSection.letItsReadOnlyTools", { span: <span className="ap-muted"> {tr("pn.connectors.ConnectorsSection.everythingThatChangesSomethingAsks")}</span> })}</span>
      </label>
      {item.auth === 'oauth' || item.auth === 'oauth_client' ? <p className="ap-conn__small ap-muted">{trRich("pn.connectors.ConnectorsSection.aTabOpensOnS", { name: item.name })}</p> : null}
      {error && <p className="ap-conn__problem" role="alert">{error}</p>}
      <div className="ap-card__foot">
        <button type="button" className="ap-btn acira-button acira-button-secondary" onClick={onCancel}>{tr("dialog.cancel")}</button>
        <button type="button" className="ap-btn acira-button acira-button-primary ap-btn--primary" disabled={busy || needsInput} onClick={() => void submit()}>{busy ? 'Connecting...' : tr("vpn.control.connect")}</button>
      </div>
    </section>
  )
}

function AddForm({ initial, onCancel, onAdded }: { initial?: { name: string; command: string; args: string }; onCancel: () => void; onAdded: (c: ConnectorView) => void | Promise<void> }) {
  const [name, setName] = useState(initial?.name ?? '')
  // a web address is what most services give you; a program on this computer is the exception (UX pass FC, U3-40)
  const [kind, setKind] = useState<'stdio' | 'http'>(initial ? 'stdio' : 'http')
  const [command, setCommand] = useState(initial?.command ?? '')
  const [args, setArgs] = useState(initial?.args ?? '')
  const [env, setEnv] = useState('')
  const [url, setUrl] = useState('')
  const [headers, setHeaders] = useState('')
  const [signIn, setSignIn] = useState(false)
  const [trust, setTrust] = useState(false)
  const [error, setError] = useState<string | undefined>()
  const [busy, setBusy] = useState(false)

  const urlOk = /^https?:\/\/\S+$/i.test(url.trim())
  const ready = name.trim() !== '' && (kind === 'stdio' || urlOk)
  const submit = async () => {
    setError(undefined)
    const base = { name: name.trim(), transport: kind, trustReads: trust }
    let payload: Record<string, unknown>
    if (kind === 'stdio') {
      const e = parseEnv(env)
      if (e.bad) return setError(tr("pn.connectors.ConnectorsSection.environmentLinesLookLikeName", { bad: e.bad }))
      payload = { ...base, command: command.trim(), args: parseArgs(args), ...(Object.keys(e.env).length ? { env: e.env } : {}) }
    } else {
      const h = parseHeaders(headers)
      if (h.bad) return setError(tr("pn.connectors.ConnectorsSection.headerLinesLookLikeName", { bad: h.bad }))
      payload = { ...base, url: url.trim(), ...(Object.keys(h.headers).length ? { headers: h.headers } : {}), ...(signIn ? { auth: 'oauth' } : {}) }
    }
    setBusy(true)
    const out = await call<{ connector: ConnectorView }>('connectors.add', payload)
    setBusy(false)
    if (!out.ok) return setError(out.message)
    await onAdded(out.connector)
  }

  return (
    <section className="ap-card ap-conn__form" aria-label={tr("pn.connectors.ConnectorsSection.addAConnector")}>
      <div className="ap-card__head"><h3>{tr("pn.connectors.ConnectorsSection.addAConnector")}</h3></div>
      <label className="ap-field">
        <span>{tr("acirasidebar.name")}</span>
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="calendar" />
      </label>
      <Segmented<'stdio' | 'http'> label={tr("pn.connectors.ConnectorsSection.kind")} value={kind} options={[['http', tr("pn.connectors.ConnectorsSection.webAddress")], ['stdio', tr("pn.connectors.ConnectorsSection.programOnThisComputer")]]} onChange={setKind} />
      {kind === 'stdio' ? (
        <>
          <p className="ap-conn__small ap-muted">{tr("pn.connectors.Directory.addFormLocal")}</p>
          <label className="ap-field">
            <span>{tr("addresssuggestions.command")}</span>
            <input value={command} onChange={(e) => setCommand(e.target.value)} placeholder="npx" />
          </label>
          <label className="ap-field">
            <span>{tr("pn.connectors.ConnectorsSection.argumentsPutQuotesAroundAnything")}</span>
            <input value={args} onChange={(e) => setArgs(e.target.value)} placeholder={tr("pn.connectors.ConnectorsSection.yAcmeCalendarMcp")} />
          </label>
          <label className="ap-field">
            <span>{tr("pn.connectors.ConnectorsSection.settingsTheProgramNeedsOne")}</span>
            <textarea rows={2} value={env} onChange={(e) => setEnv(e.target.value)} />
          </label>
        </>
      ) : (
        <>
          <label className="ap-field">
            <span>{tr("acirasidebar.address")}</span>
            <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://example.com/mcp" aria-invalid={url.trim() !== '' && !urlOk ? true : undefined} />
            {url.trim() !== '' && !urlOk && <small className="ap-conn__problem" role="status">{tr("pn.connectors.ConnectorsSection.enterTheFullAddressStarting")}</small>}
          </label>
          <label className="ap-check">
            <input type="checkbox" checked={signIn} onChange={(e) => setSignIn(e.target.checked)} />
            <span>{tr("pn.connectors.ConnectorsSection.itAsksMeToSign")}</span>
          </label>
          <label className="ap-field">
            <span>{tr("pn.connectors.ConnectorsSection.extraDetailsTheServiceNeeds")}</span>
            <textarea rows={2} value={headers} onChange={(e) => setHeaders(e.target.value)} />
          </label>
        </>
      )}
      <label className="ap-check">
        <input type="checkbox" checked={trust} onChange={(e) => setTrust(e.target.checked)} />
        <span>{tr("pn.connectors.ConnectorsSection.trustItsReadOnlyTools")}</span>
      </label>
      {error && <p className="ap-conn__problem" role="alert">{error}</p>}
      <p className="ap-conn__small ap-muted">{tr("pn.connectors.ConnectorsSection.nothingStartsYetYouWill")}</p>
      <div className="ap-card__foot">
        <button type="button" className="ap-btn acira-button acira-button-secondary" onClick={onCancel}>{tr("dialog.cancel")}</button>
        <button type="button" className="ap-btn acira-button acira-button-primary ap-btn--primary" disabled={busy || !ready} onClick={() => void submit()}>{tr("sitelist.add")}</button>
      </div>
    </section>
  )
}
