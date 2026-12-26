// SPDX-License-Identifier: AGPL-3.0-only
// Integrations > "Browse more connectors": search the official MCP Registry (public metadata). Adding one goes through the ordinary Add-a-connector
// path: you see the exact address and allow it before anything starts. Registry text is a stranger's text, so it is shown as plain text only.
import { useState } from 'react'
import { call } from '../agents/model'
import type { ConnectorView } from '../connectors/model'
import type { RegistryEntry } from './model'
import { ConnectorConfirm, Note, Problem, useAct } from './shared'

import { tr } from '../../ui/tr'
export function RegistryGroup({ onChanged }: { onChanged(): void | Promise<void> }) {
  const { busy, problem, note, act, fail, say } = useAct()
  const [q, setQ] = useState('')
  const [entries, setEntries] = useState<RegistryEntry[]>([])
  const [next, setNext] = useState<string | undefined>()
  const [searched, setSearched] = useState(false)
  const [adding, setAdding] = useState<RegistryEntry | undefined>()
  const [headers, setHeaders] = useState<Record<string, string>>({})
  const [made, setMade] = useState<ConnectorView[]>([])

  const search = (cursor?: string) =>
    act(async () => {
      const out = await call<{ entries: RegistryEntry[]; next?: string }>('integrations.registry', { q, ...(cursor ? { cursor } : {}) })
      if (!out.ok) return fail(out.message)
      setEntries(cursor ? [...entries, ...out.entries] : out.entries)
      setNext(out.next)
      setSearched(true)
    })

  const add = (e: RegistryEntry) =>
    act(async () => {
      const filled = Object.fromEntries(e.headers.filter((h) => (headers[h.name] ?? '').trim()).map((h) => [h.name, headers[h.name]!.trim()]))
      const missing = e.headers.find((h) => h.required && !filled[h.name])
      if (missing) return fail(`${missing.name} is required.`)
      const out = await call<{ connector: ConnectorView }>('connectors.add', { name: e.name.slice(0, 60), transport: 'http', url: e.url, ...(Object.keys(filled).length ? { headers: filled } : {}), trustReads: false })
      if (!out.ok) return fail(out.message)
      setMade([out.connector])
      setAdding(undefined)
      setHeaders({})
      say(tr("pn.integrations.RegistryGroup.addedReviewTheAddressBelow"))
      await onChanged()
    })

  return (
    <div className="ap-int__cards" data-testid="registry-group">
      <p className="ap-int__small ap-muted">{tr("pn.integrations.RegistryGroup.searchThePublicListOf")}</p>
      <Problem text={problem} />
      <Note text={note} />
      <form
        className="ap-row"
        onSubmit={(e) => {
          e.preventDefault()
          void search()
        }}
      >
        <input className="ap-input" type="search" aria-label={tr("pn.integrations.RegistryGroup.searchConnectors")} placeholder={tr("pn.integrations.RegistryGroup.searchConnectorsNotesCrmCalendar")} value={q} onChange={(e) => setQ(e.target.value)} />
        <button type="submit" className="ap-btn acira-button acira-button-quiet ap-btn--sm" disabled={busy}>{tr("section.search")}</button>
      </form>
      <ConnectorConfirm connectors={made} onChanged={async () => { await onChanged(); const out = await call<{ connectors: ConnectorView[] }>('connectors.list', {}); if (out.ok) setMade(out.connectors.filter((c) => made.some((m) => m.id === c.id))) }} />
      {searched && entries.length === 0 && <p className="ap-muted">{tr("pn.integrations.RegistryGroup.noRemoteConnectorsFoundFor")}</p>}
      <ul className="ap-int__grid" aria-label={tr("pn.integrations.RegistryGroup.registryResults")}>
        {entries.map((e) => (
          <li key={e.id} className="ap-int__tile ap-int__tile--wide">
            <div className="ap-int__tilebody">
              <strong>{e.name}</strong>
              <span className="ap-int__small">{e.description}</span>
              <span className="ap-int__small ap-muted">{e.host}{e.version ? ` · v${e.version}` : ''}</span>
              {adding?.id === e.id && (
                <div className="ap-int__fields">
                  {e.headers.length === 0 && <p className="ap-int__small ap-muted">{tr("pn.integrations.RegistryGroup.noKeyNeededItMay")}</p>}
                  {e.headers.map((h) => (
                    <label key={h.name} className="ap-field">
                      <span>{h.name}{h.required ? tr("pn.integrations.RegistryGroup.required") : ''}{h.description ? ` · ${h.description}` : ''}</span>
                      <input type={h.secret ? 'password' : 'text'} autoComplete="off" value={headers[h.name] ?? ''} onChange={(ev) => setHeaders({ ...headers, [h.name]: ev.target.value })} />
                    </label>
                  ))}
                  <div className="ap-row">
                    <button type="button" className="ap-btn acira-button acira-button-secondary ap-btn--sm ap-btn--primary" disabled={busy} onClick={() => void add(e)}>{tr("pn.integrations.RegistryGroup.addThisConnector")}</button>
                    <button type="button" className="ap-btn acira-button acira-button-quiet ap-btn--sm" onClick={() => setAdding(undefined)}>{tr("dialog.cancel")}</button>
                  </div>
                </div>
              )}
            </div>
            {adding?.id !== e.id && (
              <button type="button" className="ap-btn acira-button acira-button-quiet ap-btn--sm" disabled={busy} aria-label={tr("pn.integrations.RegistryGroup.add", { name: e.name })} onClick={() => { setAdding(e); setHeaders({}) }}>{tr("sitelist.add")}</button>
            )}
          </li>
        ))}
      </ul>
      {next && (
        <div className="ap-row">
          <button type="button" className="ap-btn acira-button acira-button-quiet ap-btn--sm" disabled={busy} onClick={() => void search(next)}>{tr("pn.integrations.PlatformsGroup.moreResults")}</button>
        </div>
      )}
    </div>
  )
}
