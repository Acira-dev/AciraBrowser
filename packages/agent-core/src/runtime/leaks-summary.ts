// SPDX-License-Identifier: AGPL-3.0-only
// Settings > "What leaves this computer": the receipts of finished runs added up (S3, competitor report item 8). Pure. Only measured numbers: a run whose
// receipt has no `leaves` section (it ran before this was measured) is counted as UNKNOWN, never as zero. The endpoints are CONFIGURATION (what the app is
// set up to talk to), stated plainly next to the numbers; anything the app cannot tell is `unknown`.

import type { ProviderKind, Receipt } from '../contracts'

export interface NetworkEndpoint {
  id: 'model_provider' | 'acira_cloud' | 'update_feed'
  /** Plain words for the row. */
  label: string
  /** Host the app talks to, or 'this computer' for a local model, or 'unknown'. */
  host: string
  /** When it talks: only while a model is used / while signed in / when it looks for updates. */
  when: string
}

export interface LeavesSummary {
  runs: { total: number; measured: number; unknown: number; firstAt?: number; lastAt?: number }
  sites: Array<{ host: string; runs: number; actions: number; typedBytes: number; urlBytes: number; savedLogins: number; savedCards: number }>
  models: Array<{ provider: string; local: boolean | null; runs: number; textChars: number; images: number; imageBytes: number }>
  secrets: { toModel: number; vaultToModel: number; masked: number; filledIntoSites: number; crossProfileLeft: number }
  quarantine: Array<{ ruleId: string; outcome: 'allow' | 'block' | 'ask_user'; count: number }>
  /** The pages' own network requests are not visible to the agent. */
  pageRequests: 'not_measured'
  endpoints: NetworkEndpoint[]
}

export interface SummaryRow {
  startedAt: number
  receipt?: Receipt
}

/** Host of a provider's API, when it is a fixed property of the provider kind (a configured base URL wins). */
const PROVIDER_HOSTS: Partial<Record<ProviderKind, string>> = {
  anthropic: 'api.anthropic.com',
  openai: 'api.openai.com',
  google: 'generativelanguage.googleapis.com',
  openrouter: 'openrouter.ai',
}
const LOCAL_KINDS: ReadonlySet<string> = new Set(['ollama', 'lmstudio'])

function hostOf(url: string | undefined): string | undefined {
  if (!url) return undefined
  try {
    return new URL(url).hostname.toLowerCase()
  } catch {
    return undefined
  }
}

/** One row per configured provider: where model calls go. A local model's host is this computer. */
export function providerEndpoints(providers: ReadonlyArray<{ kind: ProviderKind; baseUrl?: string; label?: string; model?: string }>): NetworkEndpoint[] {
  const out: NetworkEndpoint[] = []
  const seen = new Set<string>()
  for (const p of providers) {
    const fromUrl = hostOf(p.baseUrl)
    const local = LOCAL_KINDS.has(p.kind) || (fromUrl !== undefined && /^(localhost|127\.0\.0\.1|\[::1\]|::1)$/.test(fromUrl))
    const host = local ? 'this computer' : (fromUrl ?? PROVIDER_HOSTS[p.kind] ?? 'unknown')
    const key = host
    if (p.kind === ('acira' as ProviderKind) || seen.has(key)) continue
    seen.add(key)
    out.push({ id: 'model_provider', label: `Model provider (${p.label ?? p.kind})`, host, when: 'Each time the agent or its safety check asks the model: page text and screenshots go here.' })
  }
  return out
}

export function summarizeLeaves(rows: ReadonlyArray<SummaryRow>, endpoints: ReadonlyArray<NetworkEndpoint>): LeavesSummary {
  const sites = new Map<string, LeavesSummary['sites'][number]>()
  const models = new Map<string, LeavesSummary['models'][number]>()
  const quarantine = new Map<string, LeavesSummary['quarantine'][number]>()
  const secrets = { toModel: 0, vaultToModel: 0, masked: 0, filledIntoSites: 0, crossProfileLeft: 0 }
  let measured = 0
  let unknown = 0
  let firstAt: number | undefined
  let lastAt: number | undefined
  for (const r of rows) {
    if (!r.receipt) continue
    firstAt = firstAt === undefined ? r.startedAt : Math.min(firstAt, r.startedAt)
    lastAt = lastAt === undefined ? r.startedAt : Math.max(lastAt, r.startedAt)
    const l = r.receipt.leaves
    if (!l) {
      unknown += 1
      continue
    }
    measured += 1
    for (const s of l.sites) {
      const row = sites.get(s.host) ?? { host: s.host, runs: 0, actions: 0, typedBytes: 0, urlBytes: 0, savedLogins: 0, savedCards: 0 }
      row.runs += 1
      row.actions += s.actions
      row.typedBytes += s.typedBytes
      row.urlBytes += s.urlBytes
      row.savedLogins += s.savedLogins
      row.savedCards += s.savedCards
      sites.set(s.host, row)
    }
    if (l.model.provider && (l.model.textItems > 0 || l.model.images > 0)) {
      const row = models.get(l.model.provider) ?? { provider: l.model.provider, local: l.model.local, runs: 0, textChars: 0, images: 0, imageBytes: 0 }
      row.runs += 1
      row.textChars += l.model.textChars
      row.images += l.model.images
      row.imageBytes += l.model.imageBytes
      models.set(l.model.provider, row)
    }
    secrets.toModel += l.secrets.toModel
    secrets.vaultToModel += l.secrets.vaultToModel
    secrets.masked += l.secrets.masked
    secrets.filledIntoSites += l.secrets.filledIntoSites
    secrets.crossProfileLeft += l.secrets.crossProfileLeft
    for (const q of l.quarantine) {
      const k = `${q.ruleId}:${q.outcome}`
      const row = quarantine.get(k) ?? { ruleId: q.ruleId, outcome: q.outcome, count: 0 }
      row.count += q.count
      quarantine.set(k, row)
    }
  }
  return {
    runs: { total: measured + unknown, measured, unknown, ...(firstAt !== undefined ? { firstAt } : {}), ...(lastAt !== undefined ? { lastAt } : {}) },
    sites: [...sites.values()].sort((a, b) => b.actions - a.actions || a.host.localeCompare(b.host)).slice(0, 100),
    models: [...models.values()].sort((a, b) => b.textChars - a.textChars),
    secrets,
    quarantine: [...quarantine.values()].sort((a, b) => b.count - a.count || a.ruleId.localeCompare(b.ruleId)),
    pageRequests: 'not_measured',
    endpoints: [...endpoints],
  }
}
