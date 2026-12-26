// SPDX-License-Identifier: AGPL-3.0-only
// Settings access for the composition: F's AgentStore has `settings.get/set`; any other Store falls back to the
// generic `settings` repo ({id: key, value}). IPC `settings.get {key?}` / `settings.set {key, value}`.

import type { Store } from '../contracts'

export interface SettingsPort {
  get<T = unknown>(key: string, fallback?: T): T
  set(key: string, value: unknown): void
  all(): Record<string, unknown>
}

const KEY_RE = /^[A-Za-z0-9_.:-]{1,80}$/
const MAX_VALUE_CHARS = 64 * 1024

export function createSettings(store: Store): SettingsPort {
  const repo = store.repo<{ id: string; value: unknown }>('settings')
  const ext = (store as unknown as { settings?: { get<T>(key: string, fallback?: T): T; set(key: string, value: unknown): void } }).settings
  return {
    get<T>(key: string, fallback?: T): T {
      if (ext) return ext.get<T>(key, fallback)
      const row = repo.get(key)
      return (row && 'value' in row ? row.value : fallback) as T
    },
    set(key, value) {
      if (!KEY_RE.test(key)) throw new Error('invalid_key: not a valid setting name')
      if (JSON.stringify(value ?? null).length > MAX_VALUE_CHARS) throw new Error('too_large: that setting is too large')
      if (ext) ext.set(key, value)
      else repo.put({ id: key, value })
    },
    all() {
      const out: Record<string, unknown> = {}
      for (const row of repo.list()) {
        // never hand rows that look like credentials to the panel
        if (/key|token|secret|cipher/i.test(row.id)) continue
        out[row.id] = row.value
      }
      return out
    },
  }
}

/** Web-search settings the panel edits (A2). The key is write-only: stored as `searchApiKeyEnc` (SecretBox cipher), never returned. */
export interface SearchSettingsHooks {
  secrets?: { available(): boolean; encrypt(plain: string): string; decrypt(cipher: string): string }
  /** One real query through the chosen provider (tools/search.ts testSearchProvider). */
  test?: (cfg: { provider?: string; apiKey?: string } | undefined, signal: AbortSignal) => Promise<{ ok: boolean; provider?: string; count?: number; message?: string }>
}

export const SEARCH_PROVIDER_CHOICES = ['', 'brave', 'tavily', 'exa'] as const

const SECRET_KEY_RE = /key|token|secret|cipher/i

export function settingsIpc(settings: SettingsPort, hooks: SearchSettingsHooks = {}) {
  const storedKey = (): string => {
    try {
      const cipher = settings.get<string>('searchApiKeyEnc', '')
      return cipher && hooks.secrets?.available() ? hooks.secrets.decrypt(cipher) : ''
    } catch {
      return ''
    }
  }
  return {
    'settings.get': async (payload?: unknown): Promise<unknown> => {
      const p = (payload && typeof payload === 'object' ? payload : {}) as { key?: unknown }
      if (typeof p.key === 'string' && p.key) {
        if (p.key === 'searchKeySet') return Boolean(settings.get<string>('searchApiKeyEnc', ''))
        // credentials never go to the panel, not even as a cipher
        if (SECRET_KEY_RE.test(p.key)) return null
        return settings.get(p.key, null)
      }
      return { ...settings.all(), searchKeySet: Boolean(settings.get<string>('searchApiKeyEnc', '')) }
    },
    'settings.set': async (payload?: unknown): Promise<unknown> => {
      const p = (payload && typeof payload === 'object' ? payload : {}) as { key?: unknown; value?: unknown }
      if (typeof p.key !== 'string') throw new Error('invalid_key: a setting needs a name')
      if (p.key === 'searchApiKey') {
        // write-only: the plain key is encrypted here and only the cipher is kept
        const plain = typeof p.value === 'string' ? p.value.trim() : ''
        if (plain.length > 400 || /\s/.test(plain)) throw new Error('invalid_value: that does not look like an API key')
        if (!plain) {
          settings.set('searchApiKeyEnc', '')
          return { ok: true, keySet: false }
        }
        if (!hooks.secrets?.available()) throw new Error('secure_storage_unavailable: this computer cannot encrypt the key, so it was not saved')
        settings.set('searchApiKeyEnc', hooks.secrets.encrypt(plain))
        return { ok: true, keySet: true }
      }
      if (p.key === 'searchTest') {
        const v = (p.value && typeof p.value === 'object' ? p.value : {}) as { provider?: unknown; apiKey?: unknown }
        const provider = typeof v.provider === 'string' ? v.provider : settings.get<string>('searchProvider', '')
        if (!(SEARCH_PROVIDER_CHOICES as readonly string[]).includes(provider)) throw new Error('invalid_value: unknown search provider')
        const apiKey = typeof v.apiKey === 'string' && v.apiKey.trim() ? v.apiKey.trim().slice(0, 400) : storedKey()
        if (!hooks.test) throw new Error('not_available: testing the search provider is not available here')
        if (provider && !apiKey) return { ok: false, message: 'Enter a key first (nothing is saved until you press Save key).' }
        const done = await hooks.test(provider ? { provider, apiKey } : undefined, AbortSignal.timeout(20_000))
        return { ...done }
      }
      if (p.key === 'searchKeySet' || p.key === 'searchApiKeyEnc') throw new Error('invalid_key: that setting cannot be written directly')
      // the enterprise module's own state (the day's spend count, the person's limits, the masking choices, the kill switch) is written only through its own checked calls (enterprise.setUser, pause,
      // resume): through here the spend count of the day could be put back to 0 and a limit or the pause written past every check
      if (p.key.startsWith('enterprise.')) throw new Error('invalid_key: that setting cannot be written directly')
      if (p.key === 'searchProvider' && !(SEARCH_PROVIDER_CHOICES as readonly string[]).includes(String(p.value ?? ''))) throw new Error('invalid_value: unknown search provider')
      if (p.key === 'agentBrowserData' && typeof p.value !== 'boolean') throw new Error('invalid_value: agentBrowserData is on or off')
      if (p.key === 'mailCodes' && typeof p.value !== 'boolean') throw new Error('invalid_value: mailCodes is on or off')
      // VAULT2: the vault's own settings (Settings > Vault; a managed policy can force them)
      if (p.key === 'mailLinks' && typeof p.value !== 'boolean') throw new Error('invalid_value: mailLinks is on or off')
      if (p.key === 'cardOneMerchant' && typeof p.value !== 'boolean') throw new Error('invalid_value: cardOneMerchant is on or off')
      if (p.key === 'vaultGrantDays' && !(Number.isInteger(p.value) && (p.value as number) >= 0 && (p.value as number) <= 3650)) throw new Error('invalid_value: vaultGrantDays is a whole number of days from 0 (no end) to 3650')
      if ((p.key === 'cardLimitPurchase' || p.key === 'cardLimitDay') && !(Number.isInteger(p.value) && (p.value as number) >= 0 && (p.value as number) <= 1_000_000_000)) throw new Error('invalid_value: a card limit is a whole number of minor units, 0 = off')
      if (p.key === 'cardLimitCurrency' && !/^[A-Z]{3}$/.test(String(p.value ?? ''))) throw new Error('invalid_value: a card limit currency is a three-letter code like USD')
      settings.set(p.key, p.value)
      return { ok: true }
    },
  }
}
