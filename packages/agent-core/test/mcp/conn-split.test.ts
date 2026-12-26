// SPDX-License-Identifier: AGPL-3.0-only
// R101 CONN-SPLIT + CONN-ONLY (24 Nov 2026): a row in Connectors is a REAL direct connection and nothing else. Apps the assistant only uses in the person's own signed-in tab have no row
// at all (no catalog entry, no list, no count, no search hit, no Browse all, nothing to add), so they can never be offered, counted or told to the model as connected. A vendor that needs an
// app registered with it which this build does not have shows "Not available yet" instead of a Connect that would fail.
import { mkdtempSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { PathContext } from '../../src/mcp/config-writer'
import { CATALOG, catalogEntry, catalogIdPinned, isListed } from '../../src/mcp/connector-catalog'
import { CAN } from '../../src/mcp/connector-can'
import { COMPANY_CLIENT_IDS, companyClientId, isRegistered, setCompanyClientIdsForTest } from '../../src/mcp/connector-registrations'
import { createLocalRuntime } from '../../src/mcp/local-runtime'
import { DirectoryService } from '../../src/mcp/directory'
import { createPlatform, type Platform } from '../../src/mcp/platform'
import { toolKind } from '../../src/mcp/tool-kind'
import { FAKE_TOOLS, memoryStore } from './helpers'

const PANEL = { senderIsPanel: true }
const REMOVED = ['linkedin', 'onedrive', 'outlook', 'shopify', 'teams', 'whatsapp', 'zendesk']
const platforms: Platform[] = []
afterEach(async () => {
  setCompanyClientIdsForTest(undefined)
  for (const p of platforms.splice(0)) await p.dispose()
})

async function mk() {
  const home = mkdtempSync(path.join(os.tmpdir(), 'acira-split-'))
  const pathCtx: PathContext = { home, platform: 'win32', env: { APPDATA: path.join(home, 'AppData', 'Roaming') } }
  const store = memoryStore()
  const rt = createLocalRuntime({ store, onStartRun: () => ({ runId: 'run_s', chatId: 'chat_s' }) })
  const platform = createPlatform({ store, runtime: rt, browserTools: () => FAKE_TOOLS, activeProfileId: () => 'p-home', ports: [0], pathCtx })
  platforms.push(platform)
  await platform.start()
  const call = async (name: string, payload: unknown): Promise<any> => {
    const r = await platform.invoke(name, payload, PANEL)
    if (typeof r === 'symbol') throw new Error(`not handled: ${name}`)
    return r
  }
  return { call }
}

describe('the split: ready-made = real connections only', () => {
  it('the apps without a direct connection have no catalog row at all, and every remaining app row has a vendor address', () => {
    expect(CATALOG.filter((c) => REMOVED.includes(c.id)).map((c) => c.id)).toEqual([])
    for (const id of REMOVED) expect(catalogEntry(id), id).toBeUndefined()
    for (const c of CATALOG.filter((c) => c.category === 'app')) {
      expect(c.url, c.id).toMatch(/^https:\/\//)
      expect(['oauth', 'oauth_client', 'token']).toContain(c.auth)
      expect(c).not.toHaveProperty('tab')
      expect(c).not.toHaveProperty('site')
    }
    for (const c of CATALOG) expect(c.auth, c.id).not.toBe('browser')
  })

  it('the Google apps are real connections now (their own address, no tab flag)', () => {
    for (const id of ['gmail', 'google-calendar', 'google-drive', 'google-docs', 'google-sheets', 'google-slides']) {
      const e = catalogEntry(id)!
      expect(e.auth, id).toBe('oauth_client')
      expect(new URL(e.url!).host, id).toMatch(/\.googleapis\.com$/)
    }
  })

  it('the panel list never carries a removed app: not in the ready-made list, not with Connect, not counted, no side list', async () => {
    const { call } = await mk()
    const out = await call('connectors.list', { catalog: true })
    const ready: Array<{ id: string; auth: string; registered: boolean; url?: string }> = out.catalog
    expect(ready.map((c) => c.id).filter((id) => REMOVED.includes(id))).toEqual([])
    for (const c of ready) {
      expect(c.url, c.id).toMatch(/^https:\/\//)
    }
    expect(ready.length).toBeGreaterThanOrEqual(40)
    expect(out).not.toHaveProperty('noConnection')
    expect(out.connectors).toHaveLength(0) // nothing counts as a connector
  })

  it('Browse all (the directory) never lists them either', async () => {
    const dir = new DirectoryService({ baseUrl: 'http://127.0.0.1:1' }) // no search: nothing is fetched
    const all: string[] = []
    let cursor: string | undefined
    for (let i = 0; i < 10; i++) {
      const out = await dir.list({ ...(cursor ? { cursor } : {}) })
      for (const e of out.entries) all.push(e.catalogId ?? '')
      cursor = out.next
      if (!cursor) break
    }
    expect(all.filter((id) => REMOVED.includes(id))).toEqual([])
    expect(all).toContain('salesforce') // the real Salesforce is listed: the assertion above is not vacuous
    expect(all.length).toBeGreaterThan(40)
  })

  it('a search for one of them finds nothing from our catalog (search for WhatsApp in the ready-made list: nothing)', async () => {
    const dir = new DirectoryService({ baseUrl: 'http://127.0.0.1:1' })
    for (const word of ['WhatsApp', 'Outlook', 'LinkedIn', 'Zendesk', 'Shopify', 'OneDrive', 'Microsoft Teams']) {
      const out = await dir.list({ query: word })
      expect(out.entries.filter((e) => e.source === 'acira'), word).toEqual([])
    }
  })

  it('a removed app can never be added, so it is never "connected" and the model is never told it is', async () => {
    const { call } = await mk()
    for (const id of REMOVED) {
      const r = await call('connectors.add', { catalogId: id })
      expect(r.ok, id).toBe(false)
      expect(r.code ?? r.error, id).toMatch(/not_found/)
    }
    expect((await call('connectors.list', {})).connectors).toHaveLength(0)
  })
})

describe('an app that needs a registered app is honest about it', () => {
  const needing = CATALOG.filter((c) => c.auth === 'oauth_client').map((c) => c.id)

  it('lists the vendors that give no automatic registration, and this build has none registered (never an invented id)', () => {
    expect(needing.sort()).toEqual(['asana', 'box', 'discord', 'gmail', 'google-calendar', 'google-docs', 'google-drive', 'google-sheets', 'google-slides', 'hubspot', 'pagerduty', 'salesforce', 'slack', 'xero'])
    expect(Object.keys(COMPANY_CLIENT_IDS)).toEqual([])
    for (const id of needing) expect(companyClientId(id), id).toBeUndefined()
  })

  it('the panel list says registered=false for each of them and true for every row that signs in on its own', async () => {
    const { call } = await mk()
    const out = await call('connectors.list', { catalog: true })
    for (const c of out.catalog as Array<{ id: string; auth: string; registered: boolean }>) expect(c.registered, c.id).toBe(c.auth !== 'oauth_client')
  })

  it('Connect with nothing typed fails with a plain "not available yet"; the person\'s own app still connects', async () => {
    const { call } = await mk()
    const none = await call('connectors.add', { catalogId: 'slack' })
    expect(none.ok).toBe(false)
    expect(String(none.message)).toMatch(/not available yet/i)
    const own = await call('connectors.add', { catalogId: 'slack', oauthClientId: 'my-own-client-id' })
    expect(own.ok).toBe(true)
    expect(own.connector.catalogId).toBe('slack')
  })

  it('once the company registers an app, the row is ready and Connect needs nothing typed', async () => {
    setCompanyClientIdsForTest({ slack: 'company-test-id' })
    expect(isRegistered({ id: 'slack', auth: 'oauth_client' })).toBe(true)
    expect(isRegistered({ id: 'asana', auth: 'oauth_client' })).toBe(false)
    const { call } = await mk()
    const out = await call('connectors.list', { catalog: true })
    expect(out.catalog.find((c: any) => c.id === 'slack').registered).toBe(true)
    expect(out.catalog.find((c: any) => c.id === 'asana').registered).toBe(false)
    const added = await call('connectors.add', { catalogId: 'slack' })
    expect(added.ok).toBe(true)
  })
})

describe('Salesforce is a real connection now (vendor-hosted server)', () => {
  const sf = catalogEntry('salesforce')!
  it('pinned address, sign-in kind, vendor page, nothing trusted by default', () => {
    expect(sf.auth).toBe('oauth_client')
    expect(sf.urlStatus).toBe('verified')
    expect(isListed(sf)).toBe(true)
    const u = new URL(sf.url!)
    expect(u.protocol).toBe('https:')
    expect(u.host).toBe('api.salesforce.com')
    expect(u.pathname).toBe('/platform/mcp/v1/platform/sobject-all')
    expect(new URL(sf.docsUrl).host).toBe('developer.salesforce.com')
    expect(sf.trustReadsDefault).toBe(false)
    expect(catalogIdPinned('salesforce', sf.url)).toBe(true)
    expect(catalogIdPinned('salesforce', 'https://login.salesforce.com/mcp')).toBe(false) // another host never keeps the logo
  })
  it('its tools are classified by what they do (reads, changes, deletes), never a blanket allow', () => {
    expect(CAN.salesforce!.reads.length).toBeGreaterThan(0)
    expect(CAN.salesforce!.changes.join(' ')).toMatch(/delete/i)
    expect(toolKind({ name: 'soqlQuery', readOnlyHint: true })).toBe('read')
    expect(toolKind({ name: 'delete_record' })).toBe('delete')
    expect(toolKind({ name: 'update_record' })).toBe('write')
    expect(toolKind({ name: 'createSObjectRecord' })).not.toBe('read') // unknown without a read-only claim = a change
  })
})
