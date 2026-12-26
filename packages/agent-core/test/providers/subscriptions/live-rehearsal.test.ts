// SPDX-License-Identifier: AGPL-3.0-only
// R101 INT-REAL, OPT-IN (ACIRA_LIVE_NOAUTH=1): a REHEARSAL of every browser sign-in against the REAL services, without an account. The product's own sign-in service runs with its default
// (real) endpoints. Where the person's browser would go to the provider's page and sign in, this test plays the browser up to the login page (the provider's real authorize endpoint is asked,
// and must send the browser on to its log-in page: that proves every parameter of our request is accepted) and then calls back OUR loopback receiver with a made-up code, exactly as a
// browser does after a sign-in. The product then makes its REAL code exchange, and the provider's real refusal is what comes back. That refusal is the proof of the last part we can reach:
// the token address, the request shape, and the provider's answer being read and explained; and the "Sign-in details" it leaves is printed for reading.
//
//   ACIRA_LIVE_NOAUTH=1 npx vitest run test/providers/subscriptions/live-rehearsal.test.ts
import { afterEach, describe, expect, it } from 'vitest'
import { createSubscriptionService, setSubscriptionRuntime } from '../../../src/providers/subscriptions'
import type { SubscriptionId } from '../../../src/providers/subscriptions/defs'
import { fakeSecretBox, memSettings, newStore } from './mock-servers'

const ON = process.env.ACIRA_LIVE_NOAUTH === '1'
const services: Array<{ dispose(): void }> = []
afterEach(() => {
  for (const s of services.splice(0)) s.dispose()
  setSubscriptionRuntime(undefined)
})

interface Expect {
  /** The provider's authorize endpoint must send the browser on (302) for a browser-reachable request; null = the endpoint is behind a bot check for scripts (Claude): not asked. */
  authorize: 'redirects' | 'not asked'
  /** What the real token endpoint answers to a made-up code: status and error code. */
  token: { status: number; code?: string; words?: string }
  /** The path of the token request in the details. */
  tokenPath: RegExp
}

const CASES: Array<[SubscriptionId, Expect]> = [
  ['chatgpt', { authorize: 'redirects', token: { status: 400, code: 'invalid_grant' }, tokenPath: /POST \/api\/accounts\/oauth\/token\s+\[auth\.openai\.com\]/ }],
  ['chatgpt-codex', { authorize: 'redirects', token: { status: 401, code: 'token_expired' }, tokenPath: /POST \/oauth\/token\s+\[auth\.openai\.com\]/ }],
  ['claude', { authorize: 'not asked', token: { status: 400, code: 'invalid_grant' }, tokenPath: /POST \/v1\/oauth\/token\s+\[platform\.claude\.com\]/ }],
  ['gemini', { authorize: 'redirects', token: { status: 400, code: 'invalid_grant' }, tokenPath: /POST \/token\s+\[oauth2\.googleapis\.com\]/ }],
  ['openrouter', { authorize: 'redirects', token: { status: 400, words: 'Invalid code' }, tokenPath: /POST \/api\/v1\/auth\/keys\s+\[openrouter\.ai\]/ }],
]

describe.skipIf(!ON)('every browser sign-in, rehearsed against the real service up to the code exchange (no account)', () => {
  for (const [id, want] of CASES) {
    it(`${id}: the provider takes our authorize request, the code exchange reaches the real token address, and its refusal is recorded and explained`, { timeout: 90_000 }, async () => {
      const store = newStore()
      let note = ''
      const svc = createSubscriptionService({
        store,
        secrets: fakeSecretBox(),
        settings: memSettings(),
        env: {},
        // the real endpoints (no override); a free port for the receiver (1455 may be the person's own Codex CLI)
        callbackPorts: { chatgpt: [0], 'chatgpt-codex': [0], claude: [0], gemini: [0], openrouter: [0] },
        landingLingerMs: 0,
        openUrl: async (url) => {
          const u = new URL(url)
          const redirect = u.searchParams.get('redirect_uri') ?? u.searchParams.get('callback_url')
          if (!redirect) throw new Error('no redirect address in the sign-in page address')
          if (want.authorize === 'redirects') {
            const r = await fetch(url, { redirect: 'manual' })
            note = `authorize ${u.host}${u.pathname} -> ${r.status} ${new URL(r.headers.get('location') ?? 'x:', u).host}${new URL(r.headers.get('location') ?? 'x:', u).pathname}`
            expect([302, 307], `the provider's authorize endpoint must take our request (${note})`).toContain(r.status)
          }
          // the browser, after a sign-in: back to our receiver with a code (made up) and the state it was given
          const back = new URL(redirect)
          back.searchParams.set('code', 'rehearsal-' + 'x'.repeat(24))
          const state = u.searchParams.get('state')
          if (state) back.searchParams.set('state', state)
          if (id === 'chatgpt') back.searchParams.set('client_id', 'oaiapp_rehearsal0000000000000000')
          setTimeout(() => void fetch(back).catch(() => undefined), 50)
        },
      })
      services.push(svc)
      await svc.signIn(id)
      await svc.settled(id)
      const view = svc.view(id)
      const d = await svc.ipc['subscriptions.details']({ id })
      console.log(`[live-rehearsal] ${id}: ${note}\n${d.text}\nSettings would show: status=${view.status} error=${JSON.stringify(view.error)}`)
      expect(view.status).toBe('error')
      expect(d.text).toMatch(want.tokenPath)
      expect(d.text).toMatch(new RegExp(`HTTP ${want.token.status}\\s+${want.token.code ? `code=${want.token.code}` : want.token.words}`))
      expect(view.error ?? '').toMatch(/didn't finish|not accept|was not connected|sign-in|did not issue a key/i)
      // nothing of ours that is secret, and nothing the provider could have echoed
      expect(d.text).not.toMatch(/rehearsal-x{24}|oaiapp_rehearsal|state=|code_verifier/)
    })
  }
})
