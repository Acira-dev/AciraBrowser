// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest'
import type { Grant, GrantRequest, ProfileRef, RunEvent } from '@contracts'
import {
  allowLabel, choicesFromOps, consentStatus, displaySite, grantRow, isNotInRequest, opsFromChoices, opsSummary, parseSites, providerDisclosure, sitesToText,
} from './model'

const home: ProfileRef = { profileId: 'p-a', label: 'A', name: 'Personal', home: true, emailMasked: 'tes...@gmail.com' }
const work: ProfileRef = { profileId: 'p-b', label: 'B', name: 'Work', home: false, emailMasked: 'ran...@gmail.com' }
const request = (o: Partial<GrantRequest> = {}): GrantRequest => ({ requestId: 'grq-1', runId: 'r1', target: work, sites: ['https://mail.google.com'], ops: ['read'], flows: [], inUserRequest: true, source: 'agent', ...o })
const grant = (o: Partial<Grant> = {}): Grant => ({
  id: 'g1', revision: 1, createdAt: 0, expiresAt: 3_600_000, scope: 'task', runId: 'r1', home, target: work, sites: ['https://mail.google.com'], ops: ['read', 'interact', 'commit'], flows: [], maxTabs: 3, createdVia: 'consent_card', digest: 'd', ...o,
})

describe('ops <-> checkboxes', () => {
  it('read is always on; click-and-type means interact + commit (commits keep asking); sign-in is login_fill', () => {
    expect(opsFromChoices({ interact: false, login: false })).toEqual(['read'])
    expect(opsFromChoices({ interact: true, login: false })).toEqual(['read', 'interact', 'commit'])
    expect(opsFromChoices({ interact: true, login: true })).toEqual(['read', 'interact', 'commit', 'login_fill'])
    expect(opsFromChoices({ interact: false, login: true })).toEqual(['read', 'login_fill'])
  })
  it('reads the model’s proposal back', () => {
    expect(choicesFromOps(['read'])).toEqual({ interact: false, login: false })
    expect(choicesFromOps(['read', 'interact'])).toEqual({ interact: true, login: false })
    expect(choicesFromOps(['commit'])).toEqual({ interact: true, login: false })
    expect(choicesFromOps(['login_fill'])).toEqual({ interact: false, login: true })
  })
})

describe('sites', () => {
  it('shows hosts and keeps wildcards', () => {
    expect(displaySite('https://mail.google.com')).toBe('mail.google.com')
    expect(displaySite('https://*.example.com')).toBe('*.example.com')
    expect(displaySite('http://mail.localhost:4000')).toBe('mail.localhost:4000')
    expect(displaySite('http://mail.example')).toBe('http://mail.example') // S3 review: clear text is never shown as if it were https
    expect(displaySite('http://mail.example:8080')).toBe('http://mail.example:8080')
    expect(displaySite('http://192.168.1.20:3000')).toBe('192.168.1.20:3000')
    expect(sitesToText(['https://mail.google.com', 'https://accounts.google.com'])).toBe('mail.google.com, accounts.google.com')
  })
  it('parses what the user types: separators, dedupe, cap', () => {
    expect(parseSites('mail.google.com, accounts.google.com;  mail.google.com\nfoo.test')).toEqual(['mail.google.com', 'accounts.google.com', 'foo.test'])
    expect(parseSites('   ')).toEqual([])
    expect(parseSites(Array.from({ length: 20 }, (_, i) => `s${i}.test`).join(' '))).toHaveLength(10)
  })
})

describe('expiry and provider text', () => {
  it('button label follows the expiry', () => {
    expect(allowLabel('task')).toBe('Allow for this task')
    expect(allowLabel('1h')).toBe('Allow for 1 hour')
    expect(allowLabel('24h')).toBe('Allow for 24 hours')
  })
  it('discloses where page text goes, without claiming more than it knows', () => {
    expect(providerDisclosure('Work', { kind: 'anthropic', model: 'Claude Sonnet' })).toBe('Page text from Work will be sent to Anthropic (Claude Sonnet).')
    expect(providerDisclosure('Work', { kind: 'openrouter' })).toBe('Page text from Work will be sent to OpenRouter.')
    expect(providerDisclosure('Work', { kind: 'ollama', model: 'llama3' })).toBe('Page text from Work stays on this computer (llama3).')
    expect(providerDisclosure('Work', { kind: 'openai-compatible', label: 'My gateway' })).toBe('Page text from Work will be sent to My gateway.')
    expect(providerDisclosure('Work', undefined)).toBe('Page text from Work will be sent to your AI model.')
  })
})

describe('consent status', () => {
  const ev = (e: Partial<RunEvent> & { type: RunEvent['type'] }): RunEvent => ({ runId: 'r1', chatId: 'c1', seq: 2, at: 1, ...e }) as RunEvent
  it('pending while main waits', () => expect(consentStatus(request(), true, [])).toBe('pending'))
  it('allowed when a grant for the same account was created', () => {
    expect(consentStatus(request(), false, [ev({ type: 'grant.changed', grant: grant(), change: 'created' })])).toBe('allowed')
    expect(consentStatus(request(), false, [ev({ type: 'grant.changed', grant: grant({ target: { ...work, profileId: 'other' } }), change: 'created' })])).toBe('closed')
  })
  it('denied / closed from the closing notice of THIS request', () => {
    const notice = (outcome: string, requestId = 'grq-1') => ev({ type: 'notice', level: 'info', tpl: 'profile.request_closed', values: { requestId, outcome } })
    expect(consentStatus(request(), false, [notice('denied')])).toBe('denied')
    expect(consentStatus(request(), false, [notice('cancelled')])).toBe('closed')
    expect(consentStatus(request(), false, [notice('timeout')])).toBe('closed')
    expect(consentStatus(request(), false, [notice('denied', 'grq-other')])).toBe('closed')
  })
  it('"Not in your request" only for model-raised requests the user did not write', () => {
    expect(isNotInRequest(request({ inUserRequest: false }))).toBe(true)
    expect(isNotInRequest(request({ inUserRequest: true }))).toBe(false)
    expect(isNotInRequest(request({ inUserRequest: false, source: 'user' }))).toBe(false)
    expect(isNotInRequest(request({ inUserRequest: false, source: 'proposal' }))).toBe(false)
  })
})

describe('Account access rows', () => {
  it('summarises ops in plain words', () => {
    expect(opsSummary(['read'])).toBe('Read pages')
    expect(opsSummary(['read', 'interact', 'commit'])).toBe('Read pages, click and type (send, pay, delete still ask)')
    expect(opsSummary(['read', 'login_fill'])).toBe('Read pages, sign in with a saved password')
  })
  it('active task grant', () => {
    const r = grantRow({ grant: grant(), state: 'active' }, 600_000)
    expect(r).toMatchObject({ id: 'g1', sites: 'mail.google.com', scopeText: 'This task', canRevoke: true, state: 'active' })
    expect(r.expires).toBe('Until this task ends (at most 50 minutes)')
  })
  it('saved grants show the time left; expired and revoked can not be revoked again', () => {
    expect(grantRow({ grant: grant({ scope: 'saved', runId: undefined, expiresAt: 5 * 3_600_000 }), state: 'active' }, 0).expires).toBe('Expires in 5 hours')
    // access that is about to end never reads as a full minute more
    expect(grantRow({ grant: grant({ expiresAt: 10_000 }), state: 'active' }, 0).expires).toBe('Until this task ends (less than a minute left)')
    expect(grantRow({ grant: grant({ scope: 'saved', runId: undefined, expiresAt: 59_999 }), state: 'active' }, 0).expires).toBe('Expires in less than a minute')
    expect(grantRow({ grant: grant({ scope: 'saved', runId: undefined, expiresAt: 60_000 }), state: 'active' }, 0).expires).toBe('Expires in 1 minute')
    expect(grantRow({ grant: grant(), state: 'expired' }, 9_999_999)).toMatchObject({ expires: 'Expired', canRevoke: false })
    expect(grantRow({ grant: grant({ revokedAt: 1 }), state: 'revoked' }, 0)).toMatchObject({ expires: 'Turned off', canRevoke: false })
  })
  it('names the data flows with account names', () => {
    const r = grantRow({ grant: grant({ flows: [{ from: 'p-b', to: 'p-a', sites: [] }, { from: 'p-a', to: 'p-b', sites: [] }] }), state: 'active' }, 0)
    expect(r.flows).toEqual(['Copying data Work to Personal', 'Copying data Personal to Work'])
  })
})
