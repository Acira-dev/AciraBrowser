// SPDX-License-Identifier: AGPL-3.0-only
// I6: a searchable model list with what matters for a browsing agent: context window, vision, tool calling and list price. Models the
// catalogue says cannot call tools are shown but cannot be chosen (chat only). Anything typed that is not in the list can be used as is
// (custom ids, Azure deployment names). Self-contained: it gets its data as props.
import { ListLoading, useSkeletonGate } from '../../ui/motion/a-list'
import { useMemo, useState } from 'react'
import type { ModelCatalogEntry } from '../../ipc/types'
import { formatPrice, matchesQuery, modelBadges } from './presetLogic'

import { tr, trRich } from '../../ui/tr'
export interface ModelPickerProps {
  label: string
  models: ModelCatalogEntry[]
  value: string
  onChange: (id: string) => void
  placeholder?: string
  loading?: boolean
  /** Where the list came from: the account's own list, or the catalogue only. */
  source?: 'live' | 'catalog'
  error?: string
}

const MAX_ROWS = 60

export function ModelPicker({ label, models, value, onChange, placeholder, loading, source, error }: ModelPickerProps) {
  const gate = useSkeletonGate(!loading)
  const [query, setQuery] = useState('')
  const shown = useMemo(() => models.filter(m => matchesQuery(query, m.id, m.name)).slice(0, MAX_ROWS), [models, query])
  const typed = query.trim()
  const canUseTyped = typed.length > 0 && !models.some(m => m.id === typed)
  const chosen = models.find(m => m.id === value)

  return (
    <div className="ap-model-picker" role="group" aria-label={label}>
      <label className="ap-field">
        <span>{label}{value ? <> — <strong data-testid="chosen-model">{chosen?.name ?? value}</strong></> : tr("pn.model.ModelPicker.leaveEmptyToPickFor")}</span>
        <input
          type="search"
          value={query}
          onChange={e => setQuery(e.target.value)}
          placeholder={models.length > 0 ? tr("pn.model.ModelPicker.searchModels", { count: models.length }) : (placeholder ?? tr("pn.model.ModelPicker.modelId"))}
          spellCheck={false}
          autoComplete="off"
          aria-label={tr("pn.model.ModelPicker.search", { label: label })}
        />
      </label>
      {loading && <ListLoading text={tr("pn.model.ModelPicker.loadingModels")} gate={gate} shape="menu" rows={4} />}
      {error && <p className="ap-muted" role="status">{error}</p>}
      {!loading && models.length > 0 && source && (
        <p className="ap-muted ap-model-picker__source">{source === 'live' ? tr("pn.model.ModelPicker.modelsYourAccountCanUse") : tr("pn.model.ModelPicker.modelsFromThePublicCatalogue")}</p>
      )}
      {(shown.length > 0 || canUseTyped) && (
        <ul className="ap-model-list" role="listbox" aria-label={`${label} list`}>
          {canUseTyped && (
            <li role="presentation">
              <button type="button" role="option" aria-selected={value === typed} className="ap-model-row" onClick={() => { onChange(typed); setQuery('') }}>
                <span className="ap-model-row__name">{trRich("pn.model.ModelPicker.use", { typed: typed })}</span>
                <span className="ap-muted">{tr("pn.model.ModelPicker.customModelId")}</span>
              </button>
            </li>
          )}
          {shown.map(m => {
            const usable = m.agentUsable
            return (
              <li key={m.id} role="presentation">
                <button
                  type="button"
                  role="option"
                  aria-selected={value === m.id}
                  aria-disabled={!usable || undefined}
                  disabled={!usable}
                  title={usable ? undefined : tr("pn.model.ModelPicker.thisModelCannotCallTools")}
                  className="ap-model-row"
                  data-active={value === m.id || undefined}
                  onClick={() => { onChange(m.id); setQuery('') }}
                >
                  <span className="ap-model-row__name">{m.name}{m.recommended && <span className="ap-pill ap-pill--rec">{tr("pn.model.ModelPicker.recommended")}</span>}</span>
                  <span className="ap-model-row__id ap-muted">{m.id !== m.name ? m.id : ''}</span>
                  <span className="ap-model-row__badges">
                    {modelBadges(m).map(b => <span key={b.text} className="ap-pill" data-tone={b.tone}>{b.text}</span>)}
                    <span className="ap-muted ap-model-row__price">{formatPrice(m)}</span>
                  </span>
                </button>
              </li>
            )
          })}
        </ul>
      )}
      {models.length > MAX_ROWS && shown.length === MAX_ROWS && <p className="ap-muted">{trRich("pn.model.ModelPicker.showingTheFirstTypeTo", { MAX_ROWS: MAX_ROWS })}</p>}
      {value && (
        <p className="ap-muted">
          <button type="button" className="ap-link-btn" onClick={() => onChange('')}>{tr("pn.model.ModelPicker.clearTheChoice")}</button>
        </p>
      )}
    </div>
  )
}
