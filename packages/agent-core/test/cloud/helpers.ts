// SPDX-License-Identifier: AGPL-3.0-only
import type { CloudConfig, StoredSession } from '../../src/cloud/types'

export const CONFIG: CloudConfig = {
  supabaseUrl: 'http://127.0.0.1:54421',
  anonKey: 'anon-key-fixture',
  functionsUrl: 'http://127.0.0.1:54421/functions/v1',
}

export function clock(start = Date.UTC(2026, 10, 16, 12, 0, 0)) {
  let t = start
  const now = () => t
  now.advance = (ms: number) => { t += ms }
  return now
}

export function session(now: number, overrides: Partial<StoredSession> = {}): StoredSession {
  return { accessToken: 'access-1', refreshToken: 'refresh-1', expiresAt: now + 3_600_000, userId: 'user-1', email: 'jordan@example.com', ...overrides }
}

export function gotrueSession(n: number, now: number, expiresInSec = 3600) {
  return { access_token: `access-${n}`, refresh_token: `refresh-${n}`, expires_in: expiresInSec, expires_at: Math.floor(now / 1000) + expiresInSec, user: { id: 'user-1', email: 'jordan@example.com' } }
}

export const json = (body: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } })

export interface Call { url: string; method: string; headers: Record<string, string>; body: string | undefined }

/** A fake fetch driven by a handler; every call is recorded with lower-cased header names. */
export function fakeFetch(handler: (call: Call) => Response | Promise<Response>) {
  const calls: Call[] = []
  const fn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const headers: Record<string, string> = {}
    new Headers(init?.headers).forEach((v, k) => { headers[k] = v })
    const call: Call = { url: typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, method: init?.method ?? 'GET', headers, body: typeof init?.body === 'string' ? init.body : undefined }
    calls.push(call)
    return handler(call)
  }) as typeof fetch
  return Object.assign(fn, { calls })
}

export const entitlementsBody = (over: Record<string, unknown> = {}) => ({
  account: { signedIn: true, userId: 'user-1', emailMasked: 'j***@example.com', plan: 'pro', status: 'active', periodEnd: Date.UTC(2026, 11, 10), creditsTotalMicro: 15_000_000, creditsUsedMicro: 1_000_000, offline: false },
  entitlements: { includedAi: true, maxParallelWorkers: 3, schedules: true, phone: true, externalAgents: true },
  credits: { totalMicro: 15_000_000, usedMicro: 1_000_000, reservedMicro: 0, remainingMicro: 14_000_000, periodStart: Date.UTC(2026, 10, 10), periodEnd: Date.UTC(2026, 11, 10) },
  billing: { subscribedPlan: 'pro', cancelAtPeriodEnd: false, canManageBilling: true, plansAvailable: ['pro', 'team'] },
  models: { allowlist: ['anthropic/claude-sonnet-4.5'], default: 'anthropic/claude-sonnet-4.5' },
  serverTime: Date.UTC(2026, 10, 16),
  ...over,
})
