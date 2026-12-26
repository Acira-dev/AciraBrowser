// SPDX-License-Identifier: AGPL-3.0-only
// Settings > Connectors > Browse all (R101 MARKET). Our checked apps first, then the public directory of servers (searched from 3 letters), anything by address, and the
// advanced switch for programs on this computer. Nothing here polls or animates: the list is fetched when the page opens and when a filter or a search changes (typing waits
// a moment), and the core caches it. What a server says about itself is plain text; every connector that Acira has not checked asks before every tool.
import { useCallback, useEffect, useRef, useState } from 'react'
import { call } from '../agents/model'
import { tr } from '../../ui/tr'
import { ConnectorLogo } from './ConnectorLogo'
import { ConnectKey, ConnectorTile } from './ConnectorTile'
import { isReady, type CatalogItem, type ConnectorView } from './model'
import { GROUPS, SHOW, authLine, groupLabel, publisherLine, rowLine, runsLine, tierLabel, type DirEntry, type DirList, type FieldSpec, type LocalServers, type Probe, type Show } from './directory-model'

interface Props {
  onClose: () => void
  /** A ready-made (checked) entry: the existing sheet / connect card. */
  onDetails: (c: CatalogItem) => void
  onConnect: (c: CatalogItem) => void
  /** A directory or pasted connector was added (not started): the parent shows its exact address for confirmation. */
  onAdded: (c: ConnectorView) => void | Promise<void>
  /** A program on this computer: the Add a connector form, filled with its exact command (the person presses Add there). */
  onUseCommand: (e: DirEntry) => void
}

export function DirectoryView({ onClose, onDetails, onConnect, onAdded, onUseCommand }: Props) {
  const [query, setQuery] = useState('')
  const [group, setGroup] = useState('')
  const [show, setShow] = useState<Show>('all')
  const gateways = false // LAND23: no third-party gateway list any more
  const [list, setList] = useState<DirList | undefined>()
  const [extra, setExtra] = useState<DirEntry[]>([])
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | undefined>()
  const [sheet, setSheet] = useState<{ entry: DirEntry; probe?: Probe; text?: string; more?: number } | undefined>()
  const [paste, setPaste] = useState('')
  const [local, setLocal] = useState<LocalServers>({ enabled: false, forbidden: false })
  const seq = useRef(0)

  const load = useCallback(async (q: string, g: string, s: Show, gw: boolean, cursor?: string, refresh?: boolean) => {
    const mine = ++seq.current
    setBusy(true)
    const out = await call<DirList>('connectors.directory', { ...(q.trim() ? { query: q.trim() } : {}), ...(g ? { group: g } : {}), show: s, ...(gw ? { gateways: true } : {}), ...(cursor ? { cursor } : {}), ...(refresh ? { refresh: true } : {}) })
    if (mine !== seq.current) return
    setBusy(false)
    if (!out.ok) return setProblem(out.message)
    setProblem(undefined)
    if (cursor) {
      setExtra((prev) => [...prev, ...out.entries])
      setList((prev) => (prev ? { ...prev, next: out.next } : (out as DirList)))
    } else {
      setExtra([])
      setList(out as DirList)
    }
    if (out.localServers) setLocal(out.localServers)
  }, [])

  // Fetched on open and when a filter changes; typing waits a moment. Nothing else runs on a timer.
  useEffect(() => {
    const t = setTimeout(() => void load(query, group, show, gateways), query ? 350 : 0)
    return () => clearTimeout(t)
  }, [query, group, show, gateways, load])

  const entries = list ? [...list.entries, ...extra] : []

  const open = async (e: DirEntry, text?: string) => {
    setProblem(undefined)
    if (e.source === 'acira' && e.catalog) return onDetails(e.catalog)
    setBusy(true)
    const out = await call<{ entry: DirEntry; probe?: Probe; more?: number; localServers?: LocalServers }>('connectors.directory.entry', text !== undefined ? { text } : { key: e.key })
    setBusy(false)
    if (!out.ok) return setProblem(out.message)
    if (out.localServers) setLocal(out.localServers)
    setSheet({ entry: out.entry, ...(out.probe ? { probe: out.probe } : {}), ...(text !== undefined ? { text } : {}), ...(out.more ? { more: out.more } : {}) })
  }

  const preview = async () => {
    setBusy(true)
    setProblem(undefined)
    const out = await call<{ entry: DirEntry; probe?: Probe; more?: number; localServers?: LocalServers }>('connectors.directory.entry', { text: paste })
    setBusy(false)
    if (!out.ok) return setProblem(out.message)
    if (out.localServers) setLocal(out.localServers)
    setSheet({ entry: out.entry, ...(out.probe ? { probe: out.probe } : {}), text: paste, ...(out.more ? { more: out.more } : {}) })
  }

  const setLocalSwitch = async (on: boolean) => {
    const out = await call<{ localServers: LocalServers }>('connectors.directory.settings', { localServers: on })
    if (!out.ok) return setProblem(out.message)
    setLocal(out.localServers)
  }

  if (sheet) {
    return (
      <EntrySheet
        entry={sheet.entry}
        probe={sheet.probe}
        text={sheet.text}
        more={sheet.more}
        local={local}
        onUseCommand={() => onUseCommand(sheet.entry)}
        onClose={() => setSheet(undefined)}
        onAdded={async (c) => {
          setSheet(undefined)
          await onAdded(c)
        }}
      />
    )
  }

  return (
    <section className="ap-conn__catalog ap-conn__browse" aria-label={tr('pn.connectors.Directory.title')} data-testid="connector-directory">
      <div className="ap-row">
        <button type="button" className="ap-btn acira-button acira-button-quiet ap-btn--sm" onClick={onClose}>{tr('pn.connectors.Directory.back')}</button>
      </div>
      <h3 className="ap-conn__h">{tr('pn.connectors.Directory.title')}</h3>
      <p className="ap-conn__small ap-muted">{tr('pn.connectors.Directory.lead')}</p>
      {problem && <p className="ap-conn__problem" role="alert">{problem}</p>}
      {list?.disabled === 'policy' ? (
        <p className="ap-conn__small" role="status" data-testid="directory-off">{tr('pn.connectors.Directory.disabled')}</p>
      ) : (
        <>
          <input type="search" className="ap-conn__search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={tr('pn.connectors.Directory.search')} aria-label={tr('pn.connectors.Directory.search')} autoComplete="off" data-testid="directory-search" />
          {list?.tooShort && <p className="ap-conn__small ap-muted" role="status">{tr('pn.connectors.Directory.searchHint')}</p>}
          <div className="ap-conn__chips" role="group" aria-label={tr('pn.connectors.Directory.title')}>
            {SHOW.map((s) => (
              <button key={s} type="button" className="ap-conn__chip" aria-pressed={show === s} onClick={() => setShow(s)}>
                {s === 'all' ? tr('pn.connectors.Directory.tierAll') : s === 'checked' ? tr('pn.connectors.Directory.tierChecked') : s === 'verified' ? tr('pn.connectors.Directory.tierVerified') : tr('pn.connectors.Directory.tierCommunity')}
              </button>
            ))}
          </div>
          {(show === 'all' || show === 'checked') && !gateways && (
            <div className="ap-conn__chips" role="group" aria-label={tr('pn.connectors.Directory.groupAll')}>
              <button type="button" className="ap-conn__chip" aria-pressed={group === ''} onClick={() => setGroup('')}>{tr('pn.connectors.Directory.groupAll')}</button>
              {GROUPS.map((g) => (
                <button key={g} type="button" className="ap-conn__chip" aria-pressed={group === g} onClick={() => setGroup(g)}>{groupLabel(g)}</button>
              ))}
            </div>
          )}
          {list?.restricted && <p className="ap-conn__small ap-muted" role="status">{tr('pn.connectors.Directory.restricted')}</p>}
          {list?.offline && <p className="ap-conn__small ap-muted" role="status" data-testid="directory-offline">{tr('pn.connectors.Directory.offline')}</p>}
          {!busy && list && entries.length === 0 && <p className="ap-conn__small ap-muted" role="status">{tr('pn.connectors.Directory.empty', { query: query.trim() })}</p>}
          <ul className="ap-conn__grid" data-testid="directory-list">
            {entries.map((e) => (
              <ConnectorTile
                key={e.key}
                data-tier={e.tier}
                data-added={e.addedAs ? '' : undefined}
                logo={<ConnectorLogo catalogId={e.catalogId} source={e.source} name={e.name} />}
                name={e.name}
                badge={<span className="ap-conn__badge" data-tier={e.tier}>{tierLabel(e.tier)}</span>}
                line={rowLine(e)}
                detailsLabel={tr('pn.connectors.Directory.detailsOf', { name: e.name })}
                busy={busy}
                onOpen={() => void open(e)}
                {...(e.source === 'acira' && e.catalog && !e.addedAs ? (isReady(e.catalog) ? { action: <ConnectKey name={e.name} busy={busy} onConnect={() => onConnect(e.catalog!)} /> } : { notYet: true }) : {})}
              />
            ))}
          </ul>
          {list?.next && (
            <div className="ap-row">
              <button type="button" className="ap-btn acira-button acira-button-quiet ap-btn--sm" disabled={busy} onClick={() => void load(query, group, show, gateways, list.next)}>{tr('pn.connectors.Directory.more')}</button>
            </div>
          )}
        </>
      )}

      <h3 className="ap-conn__h">{tr('pn.connectors.Directory.addressTitle')}</h3>
      <p className="ap-conn__small ap-muted">{tr('pn.connectors.Directory.addressHelp')}</p>
      <textarea className="ap-conn__paste" rows={3} value={paste} onChange={(e) => setPaste(e.target.value)} placeholder={tr('pn.connectors.Directory.addressPlaceholder')} aria-label={tr('pn.connectors.Directory.addressTitle')} spellCheck={false} autoComplete="off" data-testid="directory-paste" />
      <div className="ap-row">
        <button type="button" className="ap-btn acira-button acira-button-secondary" disabled={busy || !paste.trim()} onClick={() => void preview()} data-testid="directory-preview">{tr('pn.connectors.Directory.preview')}</button>
      </div>

      <h3 className="ap-conn__h">{tr('pn.connectors.Directory.advancedTitle')}</h3>
      {local.forbidden ? (
        <p className="ap-conn__small ap-muted" role="status">{tr('pn.connectors.Directory.localForbidden')}</p>
      ) : (
        <label className="ap-check">
          <input type="checkbox" checked={local.enabled} onChange={(e) => void setLocalSwitch(e.target.checked)} data-testid="directory-local-switch" />
          <span>{tr('pn.connectors.Directory.localSwitch')}<span className="ap-muted"> {tr('pn.connectors.Directory.localHelp')}</span></span>
        </label>
      )}
    </section>
  )
}

/** One server before anything is connected: who publishes it, where it runs, how it signs in, what is typed, and the exact address (or program). */
function EntrySheet({ entry: e, probe, text, more, local, onClose, onAdded, onUseCommand }: { entry: DirEntry; probe?: Probe; text?: string; more?: number; local: LocalServers; onClose: () => void; onAdded: (c: ConnectorView) => void | Promise<void>; onUseCommand: () => void }) {
  const [values, setValues] = useState<Record<string, string>>(() => Object.fromEntries(e.fields.filter((f) => f.default).map((f) => [f.id, f.default!])))
  const [choice, setChoice] = useState<'oauth' | 'none'>('oauth')
  const [error, setError] = useState<string | undefined>()
  const [busy, setBusy] = useState(false)

  const unknown = e.auth === 'unknown'
  const needsToken = unknown && probe?.status === 'token'
  const decided = unknown && (probe?.status === 'oauth' || probe?.status === 'open' || probe?.status === 'token')
  const auth: 'oauth' | 'none' | 'token' | undefined = unknown ? (probe?.status === 'oauth' ? 'oauth' : probe?.status === 'open' ? 'none' : probe?.status === 'token' ? 'token' : choice) : undefined
  const local_ = e.transport === 'local'
  const blocked = local_ && (local.forbidden || !local.enabled)
  const missing = e.fields.some((f) => f.required && !(values[f.id] ?? '').trim()) || (needsToken && !(values.token ?? '').trim())
  const set = (id: string, v: string) => setValues((p) => ({ ...p, [id]: v }))

  const submit = async () => {
    setError(undefined)
    setBusy(true)
    const out = await call<{ connector: ConnectorView }>('connectors.directory.add', { ...(text !== undefined ? { text } : { key: e.key }), values, ...(auth ? { auth } : {}) })
    setBusy(false)
    if (!out.ok) return setError(out.message)
    await onAdded(out.connector)
  }

  const field = (f: FieldSpec) => (
    <label className="ap-field" key={f.id}>
      <span>{f.label}</span>
      {f.choices ? (
        <select value={values[f.id] ?? ''} onChange={(ev) => set(f.id, ev.target.value)}>
          <option value="" />
          {f.choices.map((c) => <option key={c} value={c}>{c}</option>)}
        </select>
      ) : (
        <input type={f.secret ? 'password' : 'text'} value={values[f.id] ?? ''} onChange={(ev) => set(f.id, ev.target.value)} autoComplete="off" spellCheck={false} data-testid={`field-${f.id}`} />
      )}
      {f.secret && <span className="ap-conn__small ap-muted">{tr('pn.connectors.Directory.secretNote')}</span>}
    </label>
  )

  return (
    <section className="ap-card ap-conn__form" aria-label={tr('pn.connectors.Directory.detailsOf', { name: e.name })} data-testid="directory-sheet">
      <div className="ap-card__head ap-conn__sheethead"><ConnectorLogo catalogId={e.catalogId} source={e.source} name={e.name} size="lg" /><h3>{e.name} <span className="ap-conn__badge" data-tier={e.tier}>{tierLabel(e.tier)}</span></h3></div>
      {more ? <p className="ap-conn__small ap-muted">{tr('pn.connectors.Directory.moreServers', { n: more })}</p> : null}
      <p className="ap-conn__gh">{tr('pn.connectors.Directory.sheetPublisher')}</p>
      <p className="ap-conn__small" data-testid="sheet-publisher">{publisherLine(e)}</p>
      <p className="ap-conn__gh">{tr('pn.connectors.Directory.sheetRuns')}</p>
      <p className="ap-conn__small" data-testid="sheet-runs">{runsLine(e)}</p>
      <p className="ap-conn__gh">{tr('pn.connectors.Directory.sheetDoes')}</p>
      <p className="ap-conn__small">{e.description || tr('pn.connectors.Directory.noDescription')}</p>
      {e.can && (
        <>
          <p className="ap-conn__gh">{tr('pn.connectors.ReadyMade.reads')}</p>
          <ul className="ap-conn__can">{e.can.reads.map((r) => <li key={r}>{r}</li>)}</ul>
          {e.can.changes.length > 0 && (
            <>
              <p className="ap-conn__gh">{tr('pn.connectors.ReadyMade.changes')}</p>
              <ul className="ap-conn__can">{e.can.changes.map((r) => <li key={r}>{r}</li>)}</ul>
            </>
          )}
        </>
      )}
      {!local_ && !e.can && (
        <>
          <p className="ap-conn__gh">{tr('pn.connectors.Directory.sheetTools')}</p>
          {probe?.tools && probe.tools.length > 0 ? (
            <>
              <p className="ap-conn__small" data-testid="sheet-tools-summary">{tr('pn.connectors.Directory.toolsSummary', { n: probe.toolCount ?? probe.tools.length })} {probe.tools.some((t) => t.kind !== 'read') ? tr('pn.connectors.Directory.toolsChanges', { changes: probe.tools.filter((t) => t.kind !== 'read').length }) : tr('pn.connectors.Directory.toolsNoChanges')} {tr('pn.connectors.Directory.toolsOpenNote')}</p>
              <ul className="ap-conn__can" data-testid="sheet-tools">
                {probe.tools.slice(0, 12).map((t) => (
                  <li key={t.name}><code>{t.name}</code>{t.kind === 'read' ? '' : ` · ${t.kind === 'send' ? tr('pn.connectors.ReadyMade.sends') : t.kind === 'delete' ? tr('pn.connectors.ReadyMade.deletes') : t.kind === 'pay' ? tr('pn.connectors.ReadyMade.pays') : tr('pn.connectors.ReadyMade.changes')}`}</li>
                ))}
              </ul>
              {(probe.toolCount ?? probe.tools.length) > 12 && <p className="ap-conn__small ap-muted">{tr('pn.connectors.Directory.toolsMore', { n: (probe.toolCount ?? probe.tools.length) - 12 })}</p>}
            </>
          ) : (
            <p className="ap-conn__small ap-muted" data-testid="sheet-tools-later">{tr('pn.connectors.Directory.toolsLater')}</p>
          )}
        </>
      )}
      {!local_ && (
        <>
          <p className="ap-conn__gh">{tr('pn.connectors.Directory.sheetSignIn')}</p>
          <p className="ap-conn__small" data-testid="sheet-auth">{authLine(e, probe)}</p>
          {unknown && !decided && (
            <>
              {probe && probe.status !== 'blocked' && <p className="ap-conn__small ap-muted">{tr('pn.connectors.Directory.probeFailed')}</p>}
              <label className="ap-check"><input type="radio" name="auth" checked={choice === 'oauth'} onChange={() => setChoice('oauth')} /><span>{tr('pn.connectors.Directory.chooseOauth')}</span></label>
              <label className="ap-check"><input type="radio" name="auth" checked={choice === 'none'} onChange={() => setChoice('none')} /><span>{tr('pn.connectors.Directory.chooseNone')}</span></label>
            </>
          )}
        </>
      )}
      {!local_ && e.fields.map(field)}
      {!local_ && (auth === 'oauth' || e.auth === 'oauth' || e.auth === 'oauth_client') && (
        <details className="ap-conn__own">
          <summary>{tr('pn.connectors.Directory.ownAppTitle')}</summary>
          <label className="ap-field"><span>{tr('pn.connectors.Directory.clientIdLabel')}</span><input value={values['oauth:clientId'] ?? ''} onChange={(ev) => set('oauth:clientId', ev.target.value)} autoComplete="off" spellCheck={false} data-testid="field-oauth-clientId" /></label>
          <label className="ap-field"><span>{tr('pn.connectors.Directory.clientSecretLabel')}</span><input type="password" value={values['oauth:clientSecret'] ?? ''} onChange={(ev) => set('oauth:clientSecret', ev.target.value)} autoComplete="off" spellCheck={false} /></label>
        </details>
      )}
      {needsToken && field({ id: 'token', target: 'header', name: 'token', label: tr('pn.connectors.Directory.tokenLabel'), secret: true, required: true })}
      {local_ && e.local ? (
        <>
          <p className="ap-conn__small ap-muted">{tr('pn.connectors.Directory.localManual')}</p>
          <p className="ap-conn__small ap-muted">{tr('pn.connectors.Directory.exactCommand')}</p>
          <pre className="ap-conn__cmd" aria-label={tr('pn.connectors.Directory.exactCommand')}>{e.local.commandLine}</pre>
        </>
      ) : e.url ? (
        <>
          <p className="ap-conn__small ap-muted">{tr('pn.connectors.Directory.exactAddress')}</p>
          <pre className="ap-conn__cmd" aria-label={tr('pn.connectors.Directory.exactAddress')}>{e.url}</pre>
        </>
      ) : null}
      {e.tier !== 'checked' && <p className="ap-conn__small ap-muted" data-testid="sheet-notchecked">{tr('pn.connectors.Directory.notChecked')}</p>}
      {blocked && <p className="ap-conn__problem" role="alert">{local.forbidden ? tr('pn.connectors.Directory.localForbidden') : tr('pn.connectors.Directory.localOffNotice')}</p>}
      {error && <p className="ap-conn__problem" role="alert">{error}</p>}
      <div className="ap-card__foot">
        <button type="button" className="ap-btn acira-button acira-button-secondary" onClick={onClose}>{tr('dialog.cancel')}</button>
        {local_ ? (
          <button type="button" className="ap-btn acira-button acira-button-primary ap-btn--primary" disabled={blocked} onClick={onUseCommand} data-testid="directory-use-command">{tr('pn.connectors.Directory.useCommand')}</button>
        ) : (
          <button type="button" className="ap-btn acira-button acira-button-primary ap-btn--primary" disabled={busy || missing || blocked} onClick={() => void submit()} data-testid="directory-add">
            {busy ? tr('pn.connectors.Directory.adding') : tr('pn.connectors.Directory.connect')}
          </button>
        )}
      </div>
    </section>
  )
}
