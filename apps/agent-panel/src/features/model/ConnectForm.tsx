// SPDX-License-Identifier: AGPL-3.0-only
// Key entry for one provider: paste key (provider auto-detected from the prefix) -> one cheap test call -> save.
// The key is sent once to main (providers.test / providers.save), which encrypts it; it is never shown again and the
// field is cleared as soon as the call returns.
import type { ProviderKind } from '@contracts'
import { useEffect, useRef, useState } from 'react'
import { ipc } from '../../ipc/client'
import type { ProviderInfo, ProviderSaveRequest, ProviderTestRequest, ProviderTestResult } from '../../ipc/types'
import { appStore, loadProviders, openSettings, showToast } from '../../state/app'
import { settleDefault } from './modelChoice'
import { adviceFor, normalizeContext, prepareWarning, raiseWarning, RAISE_HOW } from './localContext'
import { detectKind, disclosureFor, templateOf } from './providerTemplates'
import { keyErrorWords } from './keyError'
import { MenuSelect } from '../../ui/MenuSelect'

import { tr, trRich } from '../../ui/tr'
export interface ConnectFormProps {
  kind: ProviderKind
  onKindChange?: (k: ProviderKind) => void
  /** Replace the key of an existing provider (keeps id, model and base URL). */
  replace?: ProviderInfo
  /** Local provider found on this PC: preselect its base URL and models. */
  foundModels?: string[]
  foundBaseUrl?: string
  onConnected?: (p: ProviderInfo) => void
  submitLabel?: string
}

export function ConnectForm({ kind, onKindChange, replace, foundModels, foundBaseUrl, onConnected, submitLabel = 'Connect' }: ConnectFormProps) {
  const t = templateOf(kind)
  const [key, setKey] = useState('')
  const [baseUrl, setBaseUrl] = useState(replace?.baseUrl ?? foundBaseUrl ?? t.defaultBaseUrl ?? '')
  // Hosted providers: no model is guessed here. Main tests with the one catalog (models.ts), skips ids that do not exist and reports the id
  // that passed; the field below stays empty (= "pick for me") unless the person types a local / custom model.
  const [model, setModel] = useState(replace?.model ?? foundModels?.[0] ?? t.fallbackModel ?? '')
  const [status, setStatus] = useState<'idle' | 'testing' | 'error'>('idle')
  const [error, setError] = useState<string | undefined>()
  const [hint, setHint] = useState<string | undefined>()
  // the last failure was the KEY itself: the field is focused for a new one and the button says Connect, not Try again
  const [keyBad, setKeyBad] = useState(false)
  const input = useRef<HTMLInputElement>(null)

  useEffect(() => {
    setBaseUrl(replace?.baseUrl ?? foundBaseUrl ?? templateOf(kind).defaultBaseUrl ?? '')
    setModel(replace?.model ?? foundModels?.[0] ?? templateOf(kind).fallbackModel ?? '')
    setError(undefined)
    setKeyBad(false)
    setStatus('idle')
    input.current?.focus()
  }, [kind, replace, foundBaseUrl, foundModels])

  const onKey = (v: string) => {
    setKey(v)
    const guess = detectKind(v)
    if (guess && guess !== kind && !replace && onKindChange) {
      onKindChange(guess)
      setHint(tr("pn.model.ConnectForm.thatLooksLikeAKey", { name: templateOf(guess).name }))
    }
  }

  const connect = async () => {
    setStatus('testing')
    setError(undefined)
    setKeyBad(false)
    const apiKey = key.trim() || undefined
    try {
      const tested = await ipc().invoke<ProviderTestResult>('providers.test', { kind, model: model || undefined, baseUrl: baseUrl || undefined, apiKey, providerId: replace?.id } satisfies ProviderTestRequest)
      if (!tested?.ok) {
        setStatus('error')
        // Only an auth failure says the KEY is wrong; an unreachable server or a timeout says so instead. Plain words and a next step (UX pass FC, U3-02).
        const words = keyErrorWords({ who: t.recipient.split(' ')[0]!, code: tested?.code, detail: tested?.error, local: t.local, name: t.name, baseUrl })
        setError(words.text)
        setKeyBad(words.key)
        if (words.key) setTimeout(() => { input.current?.focus(); input.current?.select() }, 0)
        return
      }
      // The model that PASSED the test (main picked it from the catalog) wins; then the live list; then what was typed.
      const chosen = tested.model ?? (model && (!tested.models || tested.models.length === 0 || tested.models.includes(model)) ? model : tested.models?.[0] ?? model)
      // Local models: if the server gives the model too little memory, say so after connecting. Nothing is created here: "Prepare model"
      // (Ollama) is a button in Settings > Model that the person presses.
      const ctx = normalizeContext(tested.context)
      const advice = adviceFor(kind, ctx)
      // "Key works, quota exceeded" is a success with a note, never "invalid key": the key is saved so the person is not stuck.
      const afterNote: { text: string; settings?: boolean } | undefined = tested.quotaExceeded
        ? { text: tr("pn.model.ConnectForm.connected3", { now: tested.warning ?? tr("pn.model.connectHost.yourKeyWorksButIts") }) }
        : ctx && advice === 'prepare'
          ? { text: tr("pn.model.ConnectForm.connected2", { ctx: prepareWarning(chosen, ctx) }), settings: true }
          : ctx && advice === 'raise' ? { text: tr("pn.model.ConnectForm.connected", { ctx: raiseWarning(chosen, ctx), RAISE_HOW: RAISE_HOW }) } : undefined
      const hadProviders = appStore.get().providers.length > 0
      const saved = await ipc().invoke<ProviderInfo>('providers.save', {
        id: replace?.id, kind, model: chosen, baseUrl: baseUrl || undefined, apiKey,
      } satisfies ProviderSaveRequest)
      setKey('')
      await loadProviders()
      // the first AI becomes the default; a second one asks "Use it for new chats?" (audit 99 MDL-1)
      await settleDefault(saved, hadProviders, !!replace)
      setStatus('idle')
      onConnected?.(saved)
      if (afterNote) showToast(afterNote.text, afterNote.settings ? { label: tr("pn.model.ConnectForm.openModelSettings"), run: () => openSettings('model') } : undefined)
      else if (!hadProviders && !replace) showToast(`${t.name} is connected.`)
    } catch (e) {
      setStatus('error')
      setError(tr("connect.err.noNet"))
      setKeyBad(false)
    }
  }

  const needsKey = t.needsKey && kind !== 'openai-compatible'
  const canConnect = status !== 'testing' && (!t.needsKey || kind === 'openai-compatible' || key.trim().length > 0 || !!replace?.hasKey) && (model.trim().length > 0 || (!t.local && kind !== 'openai-compatible'))

  return (
    <form className="ap-form" onSubmit={e => { e.preventDefault(); if (canConnect) void connect() }}>
      {t.needsKey && (
        <label className="ap-field">
          <span>{trRich("pn.model.ConnectForm.apiKey", { key: replace ? ' (leave empty to keep the saved key)' : '' })}</span>
          <input ref={input} type="password" autoComplete="off" spellCheck={false} value={key} placeholder={t.keyHint} onChange={e => onKey(e.target.value)} aria-label={tr("pwm.key")} aria-invalid={keyBad || undefined} />
        </label>
      )}
      {t.needsKey && t.apiKeyUrl && !replace && (
        <p className="ap-muted ap-form__keyhelp">{trRich("pn.model.ConnectForm.noKeyYet", { button: <button type="button" className="ap-link-btn" onClick={() => { void ipc().invoke('open-link', { url: t.apiKeyUrl }).catch(() => undefined) }}>{trRich("pn.model.ConnectForm.getAKeyFrom", { value: t.recipient.split(' ')[0] })}</button> })}</p>
      )}
      {hint && <p className="ap-muted" role="status">{hint}</p>}
      {(t.defaultBaseUrl || kind === 'openai-compatible') && (
        <label className="ap-field">
          <span>{tr("pn.model.ConnectForm.baseUrl")}</span>
          <input value={baseUrl} onChange={e => setBaseUrl(e.target.value)} placeholder="https://" spellCheck={false} />
        </label>
      )}
      {(foundModels && foundModels.length > 0) ? (
        <div className="ap-field">
          <span>{tr("aciraSettings.model")}</span>
          <MenuSelect className="ap-conn__pick" label={tr("aciraSettings.model")} value={model} options={foundModels.map(m => ({ value: m, label: m }))} onChange={setModel} />
        </div>
      ) : kind === 'openai-compatible' || t.local ? (
        <label className="ap-field">
          <span>{tr("aciraSettings.model")}</span>
          <input value={model} onChange={e => setModel(e.target.value)} spellCheck={false} />
        </label>
      ) : null}
      {error && <p className="ap-form__error" role="alert">{error}</p>}
      <div className="ap-row">
        <button type="submit" className="ap-btn acira-button acira-button-primary ap-btn--primary" disabled={!canConnect}>{status === 'testing' ? 'Checking...' : status === 'error' && !keyBad ? tr("error.tryAgain") : submitLabel}</button>
      </div>
      <p className="ap-muted ap-disclosure">{needsKey || kind === 'openai-compatible' || t.local ? disclosureFor(kind) : ''}</p>
    </form>
  )
}
