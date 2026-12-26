// SPDX-License-Identifier: AGPL-3.0-only
// RP-1 / RP-2: recording is opt-in, never covers banking / health sites or the person's own list, and the retention the person picked is the one that is applied.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProfileRef } from '../../src/contracts'
import { FlightRecorder, FRAME_RETENTION_MS, type FrameRow, type RecorderRun } from '../../src/replay'
import { hostInList, isSensitiveHost, isSensitiveUrl, normalizeExcludedSites, recordingAllowedFor } from '../../src/replay/sensitive-sites'
import { FakeHost, MemStore } from '../runtime/helpers'

const home: ProfileRef = { profileId: 'prof-a', label: 'A', name: 'Personal', home: true }
const run: RecorderRun = { id: 'run-1', chatId: 'chat-1', home, isLive: () => true, takeoverFor: () => undefined }
const DAY = 24 * 60 * 60 * 1000

beforeEach(() => vi.useFakeTimers({ now: 10_000 * DAY }))
afterEach(() => vi.useRealTimers())

describe('sensitive sites', () => {
  it('banking, payments, brokerage, crypto and health host names are caught', () => {
    for (const host of ['secure.chase.com', 'www.bankofamerica.com', 'online.wellsfargo.com', 'my-bank.example.co.uk', 'firstcitizensbank.com', 'netbanking.example.in', 'paypal.com', 'www.paypal.com',
      'wise.com', 'revolut.com', 'coinbase.com', 'robinhood.com', 'mychart.example-hospital.org', 'patientportal.example.com', 'patient.clinic.example', 'healthline.com', 'www.nhs.uk', 'doctolib.fr',
      'my.kaiserpermanente.org.kaiser.example', 'secure.bank-of-america.example']) expect(isSensitiveHost(host), host).toBe(true)
  })
  it('ordinary sites are not', () => {
    for (const host of ['example.com', 'shop.example.com', 'news.ycombinator.com', 'en.wikipedia.org', 'www.bestbuy.com', 'github.com', 'localhost', '127.0.0.1', 'bluebottle.com', 'banquet.example']) {
      expect(isSensitiveHost(host), host).toBe(false)
    }
    expect(isSensitiveHost('')).toBe(false)
  })
  it('urls: only web pages, unparseable is not sensitive', () => {
    expect(isSensitiveUrl('https://secure.chase.com/account')).toBe(true)
    expect(isSensitiveUrl('http://shop.example/')).toBe(false)
    expect(isSensitiveUrl('not a url')).toBe(false)
    expect(isSensitiveUrl(undefined)).toBe(false)
    expect(isSensitiveUrl('file:///C:/bank/statement.html')).toBe(false)
  })
  it('the person\'s list matches the host and its subdomains, not look-alikes', () => {
    expect(hostInList('pay.shop.example', ['shop.example'])).toBe(true)
    expect(hostInList('shop.example', ['*.shop.example'])).toBe(true)
    expect(hostInList('www.shop.example', ['shop.example'])).toBe(true)
    expect(hostInList('notshop.example', ['shop.example'])).toBe(false)
    expect(hostInList('shop.example.evil.com', ['shop.example'])).toBe(false)
    expect(hostInList('', ['shop.example'])).toBe(false)
  })
  it('normalizes what is typed: hosts, URLs and wildcards; junk and duplicates are dropped', () => {
    expect(normalizeExcludedSites('https://www.Shop.example/cart?x=1, *.mail.example  shop.example ftp://x   <script> , localhost')).toEqual(['shop.example', 'mail.example', 'x', 'localhost'])
    expect(normalizeExcludedSites(['A.example', 3, null, 'a.example'])).toEqual(['a.example'])
    expect(normalizeExcludedSites(undefined)).toEqual([])
    expect(normalizeExcludedSites(Array.from({ length: 300 }, (_, i) => `h${i}.example`))).toHaveLength(200)
  })
  it('recordingAllowedFor combines the built-in list and the person\'s list', () => {
    expect(recordingAllowedFor('https://news.example/', [])).toBe(true)
    expect(recordingAllowedFor('https://secure.chase.com/', [])).toBe(false)
    expect(recordingAllowedFor('https://news.example/', ['news.example'])).toBe(false)
    expect(recordingAllowedFor(undefined, [])).toBe(true)
    expect(recordingAllowedFor('about:blank', [])).toBe(true)
  })
})

function make(opts: { enabled?: () => boolean; excluded?: (tabId: string) => boolean | Promise<boolean>; days?: () => number } = {}) {
  const host = new FakeHost()
  const store = new MemStore()
  const recorder = new FlightRecorder({
    host,
    store,
    now: () => Date.now(),
    ...(opts.enabled ? { recordingEnabled: opts.enabled } : {}),
    ...(opts.excluded ? { isRecordingExcluded: opts.excluded } : {}),
    ...(opts.days ? { retentionDays: opts.days } : {}),
  })
  const rows = () => store.repo<FrameRow>('frames').list().sort((a, b) => a.seq - b.seq)
  return { host, store, recorder, rows }
}

describe('opt-in recording and exclusions in the recorder', () => {
  it('nothing is recorded while recording is off, even a tick; an approval frame is ephemeral', async () => {
    const { recorder, rows, host } = make({ enabled: () => false })
    expect(await recorder.frame(run, { tabId: 'tab-1', kind: 'tick' })).toBeUndefined()
    expect(host.captureCount).toBe(0)
    const approval = await recorder.frame(run, { tabId: 'tab-1', kind: 'pre', forApproval: true })
    expect(approval?.ephemeral).toBe(true)
    expect(rows()).toHaveLength(1)
    expect(recorder.dropEphemeral('run-1')).toBe(1)
  })

  it('a failing setting hook means off (recording is opt-in), never on', async () => {
    const { recorder } = make({ enabled: () => { throw new Error('settings unavailable') } })
    expect(recorder.enabled).toBe(false)
    expect(await recorder.frame(run, { tabId: 'tab-1', kind: 'tick' })).toBeUndefined()
  })

  it('an excluded site is not recorded: ticks and post frames are skipped, the approval frame is kept only until the run ends', async () => {
    const { recorder, rows } = make({ enabled: () => true, excluded: (tabId) => tabId === 'bank-tab' })
    expect(await recorder.frame(run, { tabId: 'bank-tab', kind: 'tick' })).toBeUndefined()
    expect(await recorder.frame(run, { tabId: 'bank-tab', kind: 'post' })).toBeUndefined()
    const ask = await recorder.frame(run, { tabId: 'bank-tab', kind: 'pre', forApproval: true })
    expect(ask?.ephemeral).toBe(true)
    const ok = await recorder.frame(run, { tabId: 'news-tab', kind: 'tick' })
    expect(ok && !ok.ephemeral).toBe(true)
    expect(rows().map((r) => [r.tabId, !!r.ephemeral])).toEqual([['bank-tab', true], ['news-tab', false]])
    expect(recorder.dropEphemeral('run-1')).toBe(1)
    expect(rows().map((r) => r.tabId)).toEqual(['news-tab'])
  })

  it('a failing exclusion check is treated as excluded', async () => {
    const { recorder } = make({ enabled: () => true, excluded: () => { throw new Error('no tab info') } })
    expect(await recorder.frame(run, { tabId: 'tab-1', kind: 'tick' })).toBeUndefined()
  })

  it('the 1 fps loop records nothing for an excluded tab', async () => {
    const { recorder, rows, host } = make({ enabled: () => true, excluded: async () => true })
    recorder.watchTab(run, 'tab-1')
    await vi.advanceTimersByTimeAsync(3500)
    expect(rows()).toHaveLength(0)
    expect(host.captureCount).toBe(0)
    recorder.dispose()
  })
})

describe('retention: the picker decides', () => {
  const seed = (store: MemStore, ageDays: number[]) => {
    const repo = store.repo<FrameRow>('frames')
    ageDays.forEach((age, i) => repo.put({ id: `r:${i}`, runId: 'r', chatId: 'c', seq: i + 1, tabId: 't', at: Date.now() - age * DAY, kind: 'tick', path: `mem://r/${i}`, bytes: 1 }))
  }

  it('1 day removes everything older than a day; the default stays 14 days', () => {
    const one = make({ days: () => 1 })
    seed(one.store, [0.5, 2, 10, 20])
    expect(one.recorder.retentionMs()).toBe(DAY)
    expect(one.recorder.sweep()).toBe(3)
    expect(one.rows().map((r) => r.seq)).toEqual([1])

    const dflt = make()
    seed(dflt.store, [0.5, 2, 10, 20])
    expect(dflt.recorder.retentionMs()).toBe(FRAME_RETENTION_MS)
    expect(dflt.recorder.sweep()).toBe(1)
    expect(dflt.rows()).toHaveLength(3)
  })

  it('30 and 90 days keep more; a garbage setting falls back to 14 days; an explicit argument still wins', () => {
    const thirty = make({ days: () => 30 })
    seed(thirty.store, [10, 20, 40])
    expect(thirty.recorder.sweep()).toBe(1)
    const junk = make({ days: () => Number.NaN })
    expect(junk.recorder.retentionMs()).toBe(FRAME_RETENTION_MS)
    const broken = make({ days: () => { throw new Error('x') } })
    expect(broken.recorder.retentionMs()).toBe(FRAME_RETENTION_MS)
    const explicit = make({ days: () => 90 })
    seed(explicit.store, [3])
    expect(explicit.recorder.sweep(2 * DAY)).toBe(1)
  })
})
