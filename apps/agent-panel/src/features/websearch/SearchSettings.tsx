// SPDX-License-Identifier: AGPL-3.0-only
// Settings > Web search: where the agent's `search` tool looks things up. Keyless default (built in, no account, no cookies), or Brave Search /
// Tavily / Exa with your own key. The key is write-only: it is encrypted on this computer, never shown again, and only "a key is saved" comes back.
// Channels (settings.get / settings.set): searchProvider ('' | brave | tavily | exa), searchKeySet (read), searchApiKey (write, '' removes),
// searchTest {provider, apiKey?} -> {ok, provider?, count?, message?} (a typed key is tested without saving it).
import { HowItWorks } from '../../settings/HowItWorks'
import { useEffect, useState } from 'react'
import { ipc } from '../../ipc/client'

import { tr } from '../../ui/tr'
export const SEARCH_PROVIDERS = [
  { id: '', label: tr("pn.websearch.SearchSettings.builtInNoKeyNeeded"), keyed: false },
  { id: 'brave', label: tr("pn.websearch.SearchSettings.braveSearch"), keyed: true },
  { id: 'tavily', label: tr("pn.websearch.SearchSettings.tavily"), keyed: true },
  { id: 'exa', label: 'Exa', keyed: true },
] as const

type TestResult = { ok: boolean; provider?: string; count?: number; message?: string }

const messageOf = (e: unknown): string => (e instanceof Error ? e.message : tr("connection.error.generic")).replace(/^[a-z_]+:\s*/, '')

export function SearchSettings() {
  const [provider, setProvider] = useState('')
  const [keySet, setKeySet] = useState(false)
  const [keyText, setKeyText] = useState('')
  const [busy, setBusy] = useState<'' | 'save' | 'remove' | 'test'>('')
  const [status, setStatus] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null)

  useEffect(() => {
    let live = true
    ipc().invoke<Record<string, unknown> | null>('settings.get').then((all) => {
      if (!live || !all || typeof all !== 'object') return
      if (typeof all.searchProvider === 'string' && SEARCH_PROVIDERS.some((p) => p.id === all.searchProvider)) setProvider(all.searchProvider)
      setKeySet(all.searchKeySet === true)
    }, () => undefined)
    return () => { live = false }
  }, [])

  const keyed = SEARCH_PROVIDERS.find((p) => p.id === provider)?.keyed === true

  const choose = (next: string) => {
    const before = provider
    setProvider(next)
    setStatus(null)
    ipc().invoke('settings.set', { key: 'searchProvider', value: next }).catch((e) => { setProvider(before); setStatus({ tone: 'error', text: messageOf(e) }) })
  }

  const saveKey = async () => {
    setBusy('save'); setStatus(null)
    try {
      await ipc().invoke('settings.set', { key: 'searchApiKey', value: keyText })
      setKeySet(true); setKeyText('')
      setStatus({ tone: 'ok', text: tr("pn.websearch.SearchSettings.keySavedEncryptedOnThis") })
    } catch (e) {
      setStatus({ tone: 'error', text: messageOf(e) })
    } finally { setBusy('') }
  }

  const removeKey = async () => {
    setBusy('remove'); setStatus(null)
    try {
      await ipc().invoke('settings.set', { key: 'searchApiKey', value: '' })
      setKeySet(false)
      setStatus({ tone: 'ok', text: tr("pn.websearch.SearchSettings.keyRemovedSearchFallsBack") })
    } catch (e) {
      setStatus({ tone: 'error', text: messageOf(e) })
    } finally { setBusy('') }
  }

  const test = async () => {
    setBusy('test'); setStatus(null)
    try {
      const r = await ipc().invoke<TestResult>('settings.set', { key: 'searchTest', value: { provider, ...(keyed && keyText.trim() ? { apiKey: keyText.trim() } : {}) } })
      setStatus(r?.ok
        ? { tone: 'ok', text: tr("pn.websearch.SearchSettings.itWorksAnswered", { search: r.provider ?? 'the search' }) }
        : { tone: 'error', text: r?.message || tr("pn.websearch.SearchSettings.theTestSearchDidNot") })
    } catch (e) {
      setStatus({ tone: 'error', text: messageOf(e) })
    } finally { setBusy('') }
  }

  return (
    <div data-testid="search-settings">
      <label className="ap-field">
        <span>{tr("pn.websearch.SearchSettings.searchWith")}</span>
        <select value={provider} onChange={(e) => choose(e.currentTarget.value)}>
          {SEARCH_PROVIDERS.map((p) => <option key={p.id || 'builtin'} value={p.id}>{p.label}</option>)}
        </select>
      </label>
      {keyed ? (
        <>
          <label className="ap-field">
            <span>{keySet ? tr("pn.websearch.SearchSettings.apiKeySavedTypeA") : tr("pwm.key")}</span>
            <input type="password" value={keyText} autoComplete="off" spellCheck={false} placeholder={keySet ? '••••••••' : tr("setup.ai.key.placeholder")} onChange={(e) => { setKeyText(e.currentTarget.value); setStatus(null) }} />
          </label>
          <div className="ap-row">
            <button type="button" className="ap-btn acira-button acira-button-primary ap-btn--primary" disabled={busy !== '' || !keyText.trim()} onClick={saveKey}>{tr("pn.integrations.PlatformsGroup.saveKey")}</button>
            {keySet && <button type="button" className="ap-btn acira-button acira-button-secondary" disabled={busy !== ''} onClick={removeKey}>{tr("antiTracking.removeKey")}</button>}
            <button type="button" className="ap-btn acira-button acira-button-secondary" disabled={busy !== '' || (!keySet && !keyText.trim())} onClick={test}>{busy === 'test' ? 'Testing...' : tr("privacy.test")}</button>
          </div>
        </>
      ) : (
        <div className="ap-row">
          <button type="button" className="ap-btn acira-button acira-button-secondary" disabled={busy !== ''} onClick={test}>{busy === 'test' ? 'Testing...' : tr("privacy.test")}</button>
        </div>
      )}
      {status && <p role={status.tone === 'error' ? 'alert' : 'status'} style={{ color: status.tone === 'error' ? 'var(--ap-coral)' : 'var(--ap-green)' }}>{status.text}</p>}
      <HowItWorks>
      <p className="ap-muted">
        {tr("pn.websearch.SearchSettings.theAgentSearchesTheWeb")}
      </p>
      </HowItWorks>
    </div>
  )
}
