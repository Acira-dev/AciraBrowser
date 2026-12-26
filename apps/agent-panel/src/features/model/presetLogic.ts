// SPDX-License-Identifier: AGPL-3.0-only
// I6: pure helpers for the provider picker, the preset form and the model picker (no React, no IPC): search, which fields apply, formatting
// of context windows and prices, and the plain-words messages for a failed check.
import type { ModelCatalogEntry, PresetFieldView, ProviderPresetView, ProviderTestResult } from '../../ipc/types'
import { keyErrorWords } from './keyError'

import { tr } from '../../ui/tr'
/** Case-insensitive match of every word of the query against any of the texts. Empty query matches everything. */
export function matchesQuery(query: string, ...texts: Array<string | undefined>): boolean {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  if (words.length === 0) return true
  const hay = texts.filter(Boolean).join(' ').toLowerCase()
  return words.every(w => hay.includes(w))
}

/** The form values a preset starts with: every field's default, then the saved non-secret values. */
export function initialValues(preset: ProviderPresetView, saved?: Record<string, string>): Record<string, string> {
  const v: Record<string, string> = {}
  for (const f of preset.fields) if (f.defaultValue !== undefined && !f.secret) v[f.key] = f.defaultValue
  if (preset.baseUrlEditable && preset.baseUrl) v.baseUrl = preset.baseUrl
  for (const [k, val] of Object.entries(saved ?? {})) v[k] = val
  return v
}

/** The fields that apply for the values so far (a field with showWhen only shows when its controlling field matches). */
export function visibleFields(preset: ProviderPresetView, values: Record<string, string>): PresetFieldView[] {
  return preset.fields.filter(f => {
    if (!f.showWhen) return true
    const ctl = preset.fields.find(x => x.key === f.showWhen!.key)
    return (values[f.showWhen.key] ?? ctl?.defaultValue) === f.showWhen.value
  })
}

/** What to send: only values of visible fields, trimmed. Secrets left empty are omitted (the saved ones are kept by main). */
export function formPayload(preset: ProviderPresetView, values: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {}
  for (const f of visibleFields(preset, values)) {
    const v = (values[f.key] ?? f.defaultValue ?? '').trim()
    if (v) out[f.key] = v
  }
  if (preset.baseUrlEditable && values.baseUrl?.trim()) out.baseUrl = values.baseUrl.trim()
  return out
}

/** Required fields still empty (secrets count as filled when a saved one exists). */
export function missingRequired(preset: ProviderPresetView, values: Record<string, string>, hasSavedSecrets: boolean): PresetFieldView[] {
  return visibleFields(preset, values).filter(f => f.required && !(values[f.key] ?? f.defaultValue ?? '').trim() && !(f.secret && hasSavedSecrets))
}

export function formatContext(tokens: number | undefined): string | undefined {
  if (!tokens) return undefined
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(tokens % 1_000_000 === 0 ? 0 : 1)}M`
  return `${Math.round(tokens / 1000)}K`
}

const usd = (n: number): string => (n >= 1 ? `$${n.toFixed(n % 1 === 0 ? 0 : 2)}` : `$${n.toFixed(n < 0.1 ? 3 : 2)}`)

/** "$0.15 in / $0.60 out per 1M tokens", or the plain words for an unknown price (AC-11: unknown is said, never shown as $0). */
export function formatPrice(m: Pick<ModelCatalogEntry, 'inPerM' | 'outPerM'>): string {
  return m.inPerM === undefined || m.outPerM === undefined ? 'price unknown' : tr("pn.model.presetLogic.inOutPer1mTokens", { inPerM: usd(m.inPerM), outPerM: usd(m.outPerM) })
}

/** Short badges for a model row. */
export function modelBadges(m: ModelCatalogEntry): Array<{ text: string; tone?: 'ok' | 'warn' | 'bad' }> {
  const out: Array<{ text: string; tone?: 'ok' | 'warn' | 'bad' }> = []
  if (m.tools === 'no') out.push({ text: tr("pn.model.presetLogic.noToolsChatOnly"), tone: 'bad' })
  else if (m.tools === 'unknown') out.push({ text: tr("pn.model.presetLogic.toolsUnconfirmed"), tone: 'warn' })
  if (m.vision) out.push({ text: tr("pn.model.presetLogic.vision") })
  if (m.reasoning) out.push({ text: tr("pn.model.presetLogic.reasoning") })
  const ctx = formatContext(m.contextWindow)
  if (ctx) out.push({ text: `${ctx} context` })
  return out
}

/** The plain-words error for a failed Test: only an auth failure says the KEY is wrong. */
export function failureText(t: ProviderTestResult | undefined, recipient: string, local: boolean, address?: string): string {
  const who = recipient.split(/ \(| and /)[0]!.trim() || 'the provider'
  if (!t) return tr("connect.err.noNet")
  if (t.code === 'no_tools') return t.error ?? tr("connect.err.noTools")
  if (t.code === 'provider_config') return t.error ?? tr("connect.err.settings")
  if (local) return tr("pn.model.presetLogic.couldnTReachTheServer", { address: address ? ` at ${address}` : '' })
  return keyErrorWords({ who, code: t.code, detail: t.error }).text
}

/** Notes shown after a successful connect. */
export function afterConnectNote(t: ProviderTestResult, modelName: string): string | undefined {
  if (t.quotaExceeded) return `Connected. ${t.warning ?? tr("pn.model.connectHost.yourKeyWorksButIts")}`
  if (t.context?.tooSmall && t.context.warning) return `Connected. ${t.context.warning}`
  if (t.toolSupport === 'unknown') return tr("pn.model.presetLogic.connectedAciraCouldNotConfirm", { modelName: modelName })
  return undefined
}
