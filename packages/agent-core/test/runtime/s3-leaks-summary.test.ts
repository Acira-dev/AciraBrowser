// SPDX-License-Identifier: AGPL-3.0-only
// Settings > "What leaves this computer": receipts added up, with runs that were never measured counted as UNKNOWN (never as zero).
import { describe, expect, it } from 'vitest'
import type { LeavesView, Receipt } from '../../src/contracts'
import { providerEndpoints, summarizeLeaves } from '../../src/runtime/leaks-summary'

const leaves = (over: Partial<LeavesView> = {}): LeavesView => ({
  sites: [], pageRequests: 'not_measured',
  model: { provider: 'anthropic/claude', local: false, textItems: 3, textChars: 1000, images: 1, imageBytes: 5000 },
  secrets: { toModel: 0, vaultToModel: 0, masked: 1, filledIntoSites: 0, crossProfileLeft: 0 },
  quarantine: [], ...over,
})
const receipt = (l?: LeavesView): Receipt => ({ durationMs: 1, steps: 1, approvals: 0, blocked: 0, autoCleared: 0, asked: 0, profilesUsed: [], secretsToAi: 0, sentWithoutOk: 0, unknownOutcomes: 0, ...(l ? { leaves: l } : {}) })

describe('summarizeLeaves', () => {
  it('adds up sites, models, secrets and quarantine rules across runs', () => {
    const rows = [
      { startedAt: 100, receipt: receipt(leaves({ sites: [{ host: 'shop.test', actions: 2, typedBytes: 10, urlBytes: 5, savedLogins: 1, savedCards: 0 }], quarantine: [{ ruleId: 'A6', outcome: 'allow', count: 1 }] })) },
      { startedAt: 300, receipt: receipt(leaves({ sites: [{ host: 'shop.test', actions: 1, typedBytes: 4, urlBytes: 0, savedLogins: 0, savedCards: 1 }, { host: 'mail.test', actions: 5, typedBytes: 0, urlBytes: 0, savedLogins: 0, savedCards: 0 }], quarantine: [{ ruleId: 'A6', outcome: 'allow', count: 2 }, { ruleId: 'B3', outcome: 'block', count: 1 }], secrets: { toModel: 0, vaultToModel: 0, masked: 2, filledIntoSites: 1, crossProfileLeft: 0 } })) },
    ]
    const s = summarizeLeaves(rows, [])
    expect(s.runs).toEqual({ total: 2, measured: 2, unknown: 0, firstAt: 100, lastAt: 300 })
    expect(s.sites[0]).toMatchObject({ host: 'mail.test', actions: 5 })
    expect(s.sites.find((x) => x.host === 'shop.test')).toEqual({ host: 'shop.test', runs: 2, actions: 3, typedBytes: 14, urlBytes: 5, savedLogins: 1, savedCards: 1 })
    expect(s.models).toEqual([{ provider: 'anthropic/claude', local: false, runs: 2, textChars: 2000, images: 2, imageBytes: 10000 }])
    expect(s.secrets).toEqual({ toModel: 0, vaultToModel: 0, masked: 3, filledIntoSites: 1, crossProfileLeft: 0 })
    expect(s.quarantine).toEqual([{ ruleId: 'A6', outcome: 'allow', count: 3 }, { ruleId: 'B3', outcome: 'block', count: 1 }])
    expect(s.pageRequests).toBe('not_measured')
  })

  it('a run without a leaves section is UNKNOWN: counted, never turned into zeros', () => {
    const s = summarizeLeaves([{ startedAt: 1, receipt: receipt() }, { startedAt: 2, receipt: receipt(leaves()) }, { startedAt: 3 }], [])
    expect(s.runs).toMatchObject({ total: 2, measured: 1, unknown: 1 }) // a row with no receipt at all (still running) is not a finished run
    expect(s.secrets.toModel).toBe(0)
  })

  it('a measured secret leak shows up in the totals (the number can be non-zero)', () => {
    const s = summarizeLeaves([{ startedAt: 1, receipt: receipt(leaves({ secrets: { toModel: 2, vaultToModel: 1, masked: 0, filledIntoSites: 0, crossProfileLeft: 1 } })) }], [])
    expect(s.secrets).toMatchObject({ toModel: 2, vaultToModel: 1, crossProfileLeft: 1 })
  })

  it('an empty history is an empty summary, not an error', () => {
    expect(summarizeLeaves([], [])).toMatchObject({ runs: { total: 0, measured: 0, unknown: 0 }, sites: [], models: [] })
  })
})

describe('providerEndpoints', () => {
  it('names the host each configured provider talks to; a local model is "this computer"; unknown stays unknown', () => {
    const e = providerEndpoints([
      { kind: 'anthropic' }, { kind: 'openai' }, { kind: 'ollama' }, { kind: 'openai-compatible', baseUrl: 'https://gateway.example.com/v1' },
      { kind: 'openai-compatible', baseUrl: 'http://127.0.0.1:1234/v1' }, { kind: 'openai-compatible' }, { kind: 'anthropic' },
    ])
    expect(e.map((x) => x.host)).toEqual(['api.anthropic.com', 'api.openai.com', 'this computer', 'gateway.example.com', 'unknown'])
    expect(e.every((x) => x.id === 'model_provider')).toBe(true)
  })
})
