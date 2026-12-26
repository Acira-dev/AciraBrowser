// SPDX-License-Identifier: AGPL-3.0-only
// I6: connect (or edit) one provider from the preset table: the form is built from the preset's own field list (region, endpoint, project,
// deployment...), the model comes from a searchable list with context / vision / tools / price, "Connect" runs the one cheap test call and
// then saves. Secrets are sent once to main (providers.test / providers.save), which encrypts them; they are never shown again and the
// fields are cleared as soon as the call returns. Self-contained: ConnectForm (the seven core providers) is untouched.
import { useEffect, useRef, useState } from 'react'
import { ipc } from '../../ipc/client'
import type { ModelCatalogEntry, ModelCatalogResult, PresetSaveRequest, PresetTestRequest, ProviderInfo, ProviderPresetView, ProviderTestResult } from '../../ipc/types'
import { appStore, loadProviders, showToast } from '../../state/app'
import { settleDefault } from './modelChoice'
import { ModelPicker } from './ModelPicker'
import { afterConnectNote, failureText, formPayload, initialValues, missingRequired, visibleFields } from './presetLogic'
import { MenuSelect } from '../../ui/MenuSelect'
import { PRESET_WORDS } from './providerTemplates'

import { tr, trRich } from '../../ui/tr'
export interface PresetConnectProps {
  preset: ProviderPresetView
  /** Edit an existing provider: non-secret fields are prefilled, empty secrets keep the saved ones. */
  replace?: ProviderInfo
  /** A local server found on this PC: its address and model names. */
  foundModels?: string[]
  foundBaseUrl?: string
  onConnected?: (p: ProviderInfo) => void
  submitLabel?: string
}

const openLink = (url: string) => { void ipc().invoke('open-link', { url }).catch(() => undefined) }

export function PresetConnect({ preset, replace, foundModels, foundBaseUrl, onConnected, submitLabel = 'Connect' }: PresetConnectProps) {
  const start = (): Record<string, string> => ({ ...initialValues(preset, replace?.presetFields), ...(foundBaseUrl && preset.baseUrlEditable ? { baseUrl: foundBaseUrl } : {}), ...(replace?.baseUrl && preset.baseUrlEditable ? { baseUrl: replace.baseUrl } : {}) })
  const [values, setValues] = useState<Record<string, string>>(start)
  const [model, setModel] = useState(replace?.model ?? foundModels?.[0] ?? '')
  const [list, setList] = useState<ModelCatalogResult | undefined>()
  const [loadingModels, setLoadingModels] = useState(false)
  const [status, setStatus] = useState<'idle' | 'testing' | 'error'>('idle')
  const [error, setError] = useState<string | undefined>()
  const first = useRef<HTMLInputElement>(null)
  const hasSaved = !!replace?.hasKey

  const loadModels = async (current: Record<string, string>) => {
    setLoadingModels(true)
    try {
      const r = await ipc().invoke<ModelCatalogResult>('providers.catalog', { preset: preset.id, fields: formPayload(preset, current), providerId: replace?.id })
      setList(r)
    } catch {
      setList({ ok: false, models: [], source: 'catalog', error: tr("pn.model.ModelSection.theModelListCouldNot") })
    } finally {
      setLoadingModels(false)
    }
  }

  // A fresh form for each provider; the public catalogue lists models without any key, so it loads as soon as the plain fields are complete
  useEffect(() => {
    const v = start()
    setValues(v)
    setModel(replace?.model ?? foundModels?.[0] ?? '')
    setError(undefined)
    setStatus('idle')
    setList(foundModels && foundModels.length > 0 ? { ok: true, source: 'live', models: foundModels.map<ModelCatalogEntry>(id => ({ id, name: id, vision: false, reasoning: false, tools: 'unknown', agentUsable: true, known: false })) } : undefined)
    const plainMissing = missingRequired(preset, v, true).filter(f => !f.secret)
    if (preset.hasCatalog && plainMissing.length === 0 && !(foundModels && foundModels.length > 0)) void loadModels(v)
    first.current?.focus()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [preset.id, replace?.id, foundBaseUrl, foundModels])

  const set = (key: string, value: string) => setValues(v => ({ ...v, [key]: value }))
  const fields = visibleFields(preset, values)
  const missing = missingRequired(preset, values, hasSaved)
  const canConnect = status !== 'testing' && missing.length === 0 && (!preset.local || model.trim().length > 0 || (list?.models.length ?? 0) > 0)

  const connect = async () => {
    setStatus('testing')
    setError(undefined)
    const payloadFields = formPayload(preset, values)
    try {
      const tested = await ipc().invoke<ProviderTestResult>('providers.test', { preset: preset.id, model: model || undefined, fields: payloadFields, providerId: replace?.id } satisfies PresetTestRequest)
      if (!tested?.ok) {
        setStatus('error')
        setError(failureText(tested, preset.recipient, preset.local, values.baseUrl ?? preset.baseUrl))
        return
      }
      const chosen = tested.model ?? model
      if (!chosen) {
        setStatus('error')
        setError(`Choose a ${preset.modelLabel.toLowerCase()} first.`)
        return
      }
      const hadProviders = appStore.get().providers.length > 0
      const saved = await ipc().invoke<ProviderInfo>('providers.save', { id: replace?.id, preset: preset.id, model: chosen, fields: payloadFields } satisfies PresetSaveRequest)
      // the secrets leave the form as soon as they are sent
      setValues(v => { const next = { ...v }; for (const f of preset.fields) if (f.secret) delete next[f.key]; return next })
      await loadProviders()
      await settleDefault(saved, hadProviders, !!replace)
      setStatus('idle')
      onConnected?.(saved)
      const note = afterConnectNote(tested, list?.models.find(m => m.id === chosen)?.name ?? chosen)
      if (note) showToast(note)
      else if (!hadProviders && !replace) showToast(`${preset.name} is connected.`)
    } catch (e) {
      setStatus('error')
      setError(tr("connect.err.noNet"))
    }
  }

  return (
    <form className="ap-form" data-preset={preset.id} onSubmit={e => { e.preventDefault(); if (canConnect) void connect() }}>
      <p className="ap-muted">{PRESET_WORDS[preset.id]?.sub ?? preset.description}</p>
      {PRESET_WORDS[preset.id]?.help && <p className="ap-muted" data-testid="preset-help">{PRESET_WORDS[preset.id]!.help}</p>}
      {fields.map((f, i) => (
        <label className="ap-field" key={f.key}>
          <span>{f.label}{f.secret && replace && hasSaved ? tr("pn.model.PresetConnect.leaveEmptyToKeepThe") : ''}</span>
          {f.kind === 'select' ? (
            <MenuSelect className="ap-conn__pick" label={f.label} value={values[f.key] ?? f.defaultValue ?? ''} options={(f.options ?? []).map(o => ({ value: o.value, label: o.label }))} onChange={v => set(f.key, v)} />
          ) : f.kind === 'secret-text' ? (
            <textarea className="ap-secret-text" rows={4} autoComplete="off" spellCheck={false} value={values[f.key] ?? ''} placeholder={f.placeholder} onChange={e => set(f.key, e.target.value)} aria-label={f.label} />
          ) : (
            <input
              ref={i === 0 ? first : undefined}
              type={f.secret ? 'password' : 'text'}
              autoComplete="off"
              spellCheck={false}
              value={values[f.key] ?? ''}
              placeholder={f.placeholder}
              onChange={e => set(f.key, e.target.value)}
              aria-label={f.label}
            />
          )}
          {f.help && <small className="ap-muted">{f.help}</small>}
        </label>
      ))}
      {preset.baseUrlEditable && (
        <label className="ap-field">
          <span>{tr("pn.model.ConnectForm.baseUrl")}</span>
          <input value={values.baseUrl ?? ''} onChange={e => set('baseUrl', e.target.value)} placeholder={preset.baseUrl ?? 'https://'} spellCheck={false} aria-label={tr("pn.model.ConnectForm.baseUrl")} />
        </label>
      )}
      <ModelPicker
        label={preset.modelLabel}
        models={list?.models ?? []}
        value={model}
        onChange={setModel}
        placeholder={preset.modelPlaceholder}
        loading={loadingModels}
        {...(list?.source ? { source: list.source } : {})}
        {...(list && !list.ok && list.error ? { error: list.error } : {})}
      />
      <div className="ap-row">
        <button type="button" className="ap-btn acira-button acira-button-secondary" disabled={loadingModels || missing.filter(f => !f.secret).length > 0} onClick={() => void loadModels(values)}>
          {preset.liveModels ? tr("pn.model.PresetConnect.loadModelsFromMyAccount") : tr("pn.model.PresetConnect.refreshTheModelList")}
        </button>
        {preset.keyUrl && !replace && <button type="button" className="ap-link-btn" onClick={() => openLink(preset.keyUrl!)}>{tr("connect.form.getKey")}</button>}
      </div>
      {error && <p className="ap-form__error" role="alert">{error}</p>}
      <div className="ap-row">
        <button type="submit" className="ap-btn acira-button acira-button-primary ap-btn--primary" disabled={!canConnect}>{status === 'testing' ? 'Checking...' : status === 'error' ? tr("error.tryAgain") : submitLabel}</button>
      </div>
      {preset.verified
        ? <p className="ap-muted ap-disclosure" data-testid="address-verified">{trRich("pn.model.PresetConnect.theAddressWasCheckedAgainst", { name: preset.name })}</p>
        : <p className="ap-muted ap-disclosure" data-testid="address-unverified">{trRich("connect.form.notConfirmed", { note: preset.verification.note })}</p>}
      <p className="ap-muted ap-disclosure" data-testid="preset-disclosure">
        {preset.local ? tr("setup.finish.line1") : tr("pn.model.PresetConnect.keysStayOnThisComputer", { recipient: preset.recipient })}
      </p>
    </form>
  )
}
