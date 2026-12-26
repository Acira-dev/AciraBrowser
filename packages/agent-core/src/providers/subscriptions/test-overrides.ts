// SPDX-License-Identifier: AGPL-3.0-or-later
// QA ONLY: points subscription sign-ins and API calls at LOCAL mock servers so the real app can be driven end to end without a
// real account. Inert unless ALL hold: ACIRA_AGENT_TEST=1, ACIRA_BROWSER_TEST_DATA is an absolute path with a `.scratch` segment
// (an isolated test profile), the build is unpackaged, and every overridden address is a loopback http(s) URL. A packaged build or
// a normal profile never reads these variables.
//   ACIRA_TEST_SUBSCRIPTION_ENDPOINTS = {"chatgpt": {"authorize": "http://127.0.0.1:5123/...", "token": "...", "api": "..."}, ...}
//   ACIRA_TEST_SUBSCRIPTION_PORTS     = {"chatgpt": [0], ...}   (loopback callback ports; 0 = any free port)

import { isAbsolute } from 'node:path'
import { type Endpoints, isSubscriptionId, type SubscriptionId } from './defs'

export interface SubscriptionTestOverrides {
  endpoints?: Partial<Record<SubscriptionId, Partial<Endpoints>>>
  callbackPorts?: Partial<Record<SubscriptionId, number[]>>
}

const LOOPBACK = /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?(\/|$)/i

function isolatedProfile(dir: string | undefined): boolean {
  if (!dir || !isAbsolute(dir)) return false
  const parts = dir.split(/[\\/]+/)
  return parts.includes('.scratch') && !parts.includes('..')
}

function unpackaged(): boolean {
  const p = process as NodeJS.Process & { defaultApp?: boolean }
  return !process.versions.electron || p.defaultApp === true
}

function parse(text: string | undefined): Record<string, unknown> | undefined {
  if (!text) return undefined
  try {
    const v = JSON.parse(text) as unknown
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined
  } catch {
    return undefined
  }
}

export function subscriptionTestOverrides(env: Record<string, string | undefined>, opts: { unpackaged?: boolean } = {}): SubscriptionTestOverrides {
  if (env.ACIRA_AGENT_TEST !== '1' || !isolatedProfile(env.ACIRA_BROWSER_TEST_DATA) || !(opts.unpackaged ?? unpackaged())) return {}
  const out: SubscriptionTestOverrides = {}
  const eps = parse(env.ACIRA_TEST_SUBSCRIPTION_ENDPOINTS)
  if (eps) {
    const endpoints: Partial<Record<SubscriptionId, Partial<Endpoints>>> = {}
    for (const [id, map] of Object.entries(eps)) {
      if (!isSubscriptionId(id) || !map || typeof map !== 'object') continue
      const clean: Record<string, string> = {}
      for (const [k, v] of Object.entries(map as Record<string, unknown>)) if (typeof v === 'string' && LOOPBACK.test(v) && /^[a-zA-Z]{1,30}$/.test(k)) clean[k] = v
      if (Object.keys(clean).length) endpoints[id] = clean
    }
    if (Object.keys(endpoints).length) out.endpoints = endpoints
  }
  const ports = parse(env.ACIRA_TEST_SUBSCRIPTION_PORTS)
  if (ports) {
    const callbackPorts: Partial<Record<SubscriptionId, number[]>> = {}
    for (const [id, list] of Object.entries(ports)) {
      if (!isSubscriptionId(id) || !Array.isArray(list)) continue
      const ok = list.filter((n): n is number => Number.isInteger(n) && n >= 0 && n < 65536)
      if (ok.length) callbackPorts[id] = ok
    }
    if (Object.keys(callbackPorts).length) out.callbackPorts = callbackPorts
  }
  return out
}

/**
 * QA ONLY (EFFORT-FIX): `ACIRA_TEST_SUBSCRIPTION_WIRELOG=<absolute file inside the isolated test profile>` appends one JSON line per subscription model request: method, host, path, HTTP status and the
 * SHAPE of the body (field names, the `reasoning.effort` and `service_tier` values, nothing else: no input text, no header, no token). Inert under the same conditions as the overrides above.
 */
export function subscriptionWireLogFile(env: Record<string, string | undefined> = process.env, opts: { unpackaged?: boolean } = {}): string | undefined {
  if (env.ACIRA_AGENT_TEST !== '1' || !isolatedProfile(env.ACIRA_BROWSER_TEST_DATA) || !(opts.unpackaged ?? unpackaged())) return undefined
  const file = env.ACIRA_TEST_SUBSCRIPTION_WIRELOG
  return file && isAbsolute(file) && isolatedProfile(file) ? file : undefined
}
