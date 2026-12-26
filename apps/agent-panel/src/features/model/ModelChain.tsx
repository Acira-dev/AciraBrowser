// SPDX-License-Identifier: AGPL-3.0-only
// Settings > Model > "If a model fails". `modelChain.actor`: the ordered list of the person's own configured providers the agent
// tries, in order, when the one it is using is rate limited or unreachable. Only providers that are already connected can be listed
// (ids, never keys). Empty = no fallback: the task stops with a plain message, as before.
import { ArrowDown, ArrowUp, X } from '@/ui/icons'
import { useMemo } from 'react'
import type { ProviderInfo } from '../../ipc/types'
import { saveSetting, useApp } from '../../state/app'
import { providerName } from './providerTemplates'
import { MenuSelect } from '../../ui/MenuSelect'

import { tr } from '../../ui/tr'
export const CHAIN_KEY = 'modelChain.actor'
const MAX_CHAIN = 6

/** The stored chain without ids that are no longer connected, duplicates, or (in Local only) remote providers. */
export function cleanChain(raw: unknown, providers: ProviderInfo[], localOnly: boolean): string[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const id of raw) {
    if (typeof id !== 'string' || seen.has(id)) continue
    const p = providers.find(x => x.id === id)
    if (!p || (localOnly && !p.local)) continue
    seen.add(id)
    out.push(id)
    if (out.length >= MAX_CHAIN) break
  }
  return out
}

export function ModelChain() {
  const providers = useApp(s => s.providers)
  const settings = useApp(s => s.settings)
  const localOnly = settings.localOnly === true
  const chain = useMemo(() => cleanChain(settings[CHAIN_KEY], providers, localOnly), [settings, providers, localOnly])
  const label = (id: string) => { const p = providers.find(x => x.id === id)!; return `${providerName(p.kind, p.label)} (${p.model})` }
  const candidates = providers.filter(p => !chain.includes(p.id) && (!localOnly || p.local))
  const save = (next: string[]) => void saveSetting(CHAIN_KEY, next)
  const move = (i: number, by: -1 | 1) => { const next = [...chain]; const j = i + by; if (j < 0 || j >= next.length) return; [next[i], next[j]] = [next[j]!, next[i]!]; save(next) }

  return (
    <div id="settings-section-model-fallback" className="ap-chain" data-testid="model-chain">
      <h4 className="ap-sub ap-sub--minor">{tr("pn.model.ModelChain.ifAnAiFails")}</h4>
      <p className="ap-muted">{tr("pn.model.ModelChain.whenAnAiIsBusy")}</p>
      {chain.length === 0 ? (
        <p className="ap-muted">{tr("pn.model.ModelChain.noBackupIfTheAi")}</p>
      ) : (
        <ol className="ap-chain__list" aria-label={tr("pn.model.ModelChain.aisToTryInOrder")}>
          {chain.map((id, i) => (
            <li key={id} className="ap-chain__item">
              <span className="ap-chain__name">{label(id)}</span>
              <span className="ap-row">
                <button type="button" className="ap-icon-btn" aria-label={tr("sidebar.moveIdUp", { id: label(id) })} disabled={i === 0} onClick={() => move(i, -1)}><ArrowUp size={13} /></button>
                <button type="button" className="ap-icon-btn" aria-label={tr("sidebar.moveIdDown", { id: label(id) })} disabled={i === chain.length - 1} onClick={() => move(i, 1)}><ArrowDown size={13} /></button>
                <button type="button" className="ap-icon-btn" aria-label={tr("pn.model.ModelChain.removeFromTheList", { id: label(id) })} onClick={() => save(chain.filter(x => x !== id))}><X size={13} /></button>
              </span>
            </li>
          ))}
        </ol>
      )}
      {candidates.length > 0 && chain.length < MAX_CHAIN && (
        <div className="ap-field">
          <span>{tr("pn.model.ModelChain.addABackupAi")}</span>
          <MenuSelect className="ap-conn__pick" label={tr("pn.model.ModelChain.addABackupAi")} value="" options={[{ value: '', label: 'Choose...' }, ...candidates.map(p => ({ value: p.id, label: `${providerName(p.kind, p.label)} (${p.model})` }))]} onChange={v => { if (v) save([...chain, v]) }} />
        </div>
      )}
      {localOnly && <p className="ap-muted">{tr("pn.model.ModelChain.localOnlyIsOnSo")}</p>}
    </div>
  )
}
