// Dogfood T11: "In my Work account, find the invoice email ..." never reached request_profile_access with a small local model. The grant card is
// now raised deterministically from the person's OWN words before the first model turn (profiles/providers.ts detectNamedAccounts +
// ProfileService.preflightAccounts, called from the runtime's promptContext).
import { describe, expect, it } from 'vitest'
import { detectNamedAccounts, sitesNamedInText, type PreflightProfile } from '../../src/profiles/providers'
import { FakeHost, makeHarness, PERSONAL, WORK } from './helpers'

const work: PreflightProfile = { profileId: 'prof-work', name: 'Work', emails: ['riley@acme.example'] }
const school: PreflightProfile = { profileId: 'prof-school', name: 'School', emails: [] }

describe('detectNamedAccounts (pure)', () => {
  const hit: Array<[string, string, string[]]> = [
    ['In my Work account, find the invoice email from Acme Billing', 'prof-work', []],
    ['Check my Work Gmail inbox and summarise it', 'prof-work', ['https://mail.google.com']],
    ['look in my work outlook for the invoice', 'prof-work', ['https://outlook.office.com', 'https://outlook.live.com']],
    ['what is in riley@acme.example inbox?', 'prof-work', []],
    ['open my Work calendar on Google Calendar and list tomorrow', 'prof-work', ['https://calendar.google.com']],
    ['using the Work profile, open https://mail.acme.example/inbox', 'prof-work', ['https://mail.acme.example']],
    ['from my school email, find the timetable', 'prof-school', []],
  ]
  it.each(hit)('"%s" names %s', (text, profileId, sites) => {
    const r = detectNamedAccounts(text, [work, school], (id) => (id === 'prof-work' ? ['https://mail.work.test'] : id === 'prof-school' ? ['https://mail.school.test'] : []))
    expect(r.map((x) => x.profileId)).toEqual([profileId])
    const expected = sites.length ? sites : profileId === 'prof-work' ? ['https://mail.work.test'] : ['https://mail.school.test']
    expect(r[0]!.sites).toEqual(expected)
  })

  const none: string[] = [
    'summarise my inbox',
    'work on the invoice in this tab',
    'I will work from home tomorrow',
    'the school of rock tickets on this page',
    'check my Personal gmail',
    'what is the weather',
    '',
  ]
  it.each(none)('"%s" names no other profile', (text) => {
    expect(detectNamedAccounts(text, [work, school])).toEqual([])
  })

  it('read only by default; an action verb adds interact; never commit', () => {
    expect(detectNamedAccounts('In my Work account, summarise the invoice amount', [work], () => ['https://a.test'])[0]!.ops).toEqual(['read'])
    // finding or opening an item in a web app needs a click (open the message, use the search box): interact, never commit (send / delete still ask)
    expect(detectNamedAccounts('In my Work account, find the invoice', [work], () => ['https://a.test'])[0]!.ops).toEqual(['read', 'interact'])
    expect(detectNamedAccounts('In my Work account, reply to the invoice', [work], () => ['https://a.test'])[0]!.ops).toEqual(['read', 'interact'])
  })

  it('an e-mail the person typed wins as the hint; the profile name is the hint otherwise', () => {
    expect(detectNamedAccounts('check riley@acme.example inbox', [work], () => ['https://a.test'])[0]).toMatchObject({ hint: 'riley@acme.example', why: 'email' })
    expect(detectNamedAccounts('check my Work inbox', [work], () => ['https://a.test'])[0]).toMatchObject({ hint: 'Work', why: 'name' })
  })

  it('sitesNamedInText: brands, provider addresses and written-out URLs, https only', () => {
    expect(sitesNamedInText('my gmail and my google drive')).toEqual(['https://mail.google.com', 'https://drive.google.com'])
    expect(sitesNamedInText('mail sam@outlook.com')).toContain('https://outlook.office.com')
    expect(sitesNamedInText('see http://shop.example:8080/x')).toEqual(['https://shop.example'])
    expect(sitesNamedInText('nothing here')).toEqual([])
  })
})

describe('ProfileService.preflightAccounts: the grant card is raised before the model acts', () => {
  async function world(message: string, deps: Record<string, unknown> = {}) {
    const host = new FakeHost()
    host.profiles.push({ profileId: WORK.profileId, name: 'Work', email: WORK.email, isDefault: false, restricted: false })
    const h = makeHarness({ host, deps })
    await h.svc.startRun('run1', PERSONAL.profileId)
    h.userMessages.push(message)
    return h
  }
  const requests = (h: Awaited<ReturnType<typeof world>>) => h.events.filter((e) => e.type === 'grant.requested')

  it('"In my Work account ... Gmail": one card for the Work account and mail.google.com, in the person\'s request, nothing asked of the model', async () => {
    const h = await world('Check my Work Gmail inbox and tell me the invoice amount')
    const done = h.svc.preflightAccounts('run1', { interactive: true })
    await new Promise((r) => setTimeout(r, 0))
    const cards = requests(h) as Array<{ request: { requestId: string; sites: string[]; ops: string[]; inUserRequest: boolean; target: { name: string } } }>
    expect(cards).toHaveLength(1)
    expect(cards[0]!.request).toMatchObject({ sites: ['https://mail.google.com'], ops: ['read', 'interact'], inUserRequest: true })
    expect(cards[0]!.request.target.name).toBe('Work')
    // the run waits for the person; answering grants and the model's prompt then lists the account
    expect(h.svc.promptSlot('run1')).not.toContain('[B]')
    await h.svc.answerGrant(cards[0]!.request.requestId, undefined, true, { senderIsPanel: true })
    await done
    expect(h.svc.promptSlot('run1')).toContain('[B] Work (granted: mail.google.com, read+interact)')
  })

  it('denying the card leaves the account closed; the pre-flight never raises it twice for the same message', async () => {
    const h = await world('Check my Work Gmail inbox')
    const first = h.svc.preflightAccounts('run1', { interactive: true })
    await new Promise((r) => setTimeout(r, 0))
    const id = (requests(h)[0] as { request: { requestId: string } }).request.requestId
    await h.svc.answerGrant(id, undefined, false, { senderIsPanel: true })
    await first
    expect(h.svc.promptSlot('run1')).not.toContain('[B]')
    await h.svc.preflightAccounts('run1', { interactive: true })
    expect(requests(h)).toHaveLength(1)
    // a NEW message that names the account again is checked again
    h.userMessages.push('Check my Work Gmail inbox again')
    const second = h.svc.preflightAccounts('run1', { interactive: true })
    await new Promise((r) => setTimeout(r, 0))
    expect(requests(h)).toHaveLength(2)
    h.svc.stopRun('run1')
    await second
  })

  it('no card when the message names no other account, when it is a schedule / external run, or when the run is suspicious', async () => {
    const plain = await world('summarise my inbox and the news')
    await plain.svc.preflightAccounts('run1', { interactive: true })
    expect(requests(plain)).toHaveLength(0)
    const sched = await world('Check my Work Gmail inbox')
    await sched.svc.preflightAccounts('run1', { interactive: false })
    expect(requests(sched)).toHaveLength(0)
    const sus = await world('Check my Work Gmail inbox')
    sus.suspicious.add('run1')
    await sus.svc.preflightAccounts('run1', { interactive: true })
    expect(requests(sus)).toHaveLength(0)
  })

  it('a named account with no derivable site raises no card (the model asks in the normal way)', async () => {
    const h = await world('In my Work account, find the invoice email')
    await h.svc.preflightAccounts('run1', { interactive: true })
    expect(requests(h)).toHaveLength(0)
  })

  it('the system\'s card does not use up the model\'s three request allowance', async () => {
    const h = await world('Check my Work Gmail inbox')
    const p = h.svc.preflightAccounts('run1', { interactive: true })
    await new Promise((r) => setTimeout(r, 0))
    const id = (requests(h)[0] as { request: { requestId: string } }).request.requestId
    await h.svc.answerGrant(id, undefined, false, { senderIsPanel: true })
    await p
    for (let i = 0; i < 3; i++) {
      const pending = h.svc.requestAccess('run1', { accountHint: 'Work', sites: ['mail.google.com'], ops: ['read'] }, new AbortController().signal)
      await new Promise((r) => setTimeout(r, 0))
      const cards = requests(h) as Array<{ request: { requestId: string } }>
      await h.svc.answerGrant(cards[cards.length - 1]!.request.requestId, undefined, false, { senderIsPanel: true })
      expect((await pending).granted, `model request ${i}`).toBe(false)
    }
    // the fourth is over the allowance
    expect(await h.svc.requestAccess('run1', { accountHint: 'Work', sites: ['mail.google.com'], ops: ['read'] }, new AbortController().signal)).toMatchObject({ granted: false, reason: 'limit' })
  })
})

describe('pre-flight site follows the topic of the request', () => {
  it('"the invoice email" picks the profile\'s mail tab even when another tab is the visible one', async () => {
    const host = new FakeHost()
    host.profiles.push({ profileId: WORK.profileId, name: 'Work', email: WORK.email, isDefault: false, restricted: false })
    const mk = (tabId: string, url: string, title: string, visible: boolean) => ({ tabId, profileId: WORK.profileId, url, title, visible })
    ;(host as unknown as { listTabs: () => Promise<unknown[]> }).listTabs = async () => [mk('t1', 'https://mail.work.test/inbox', 'Inbox (Work)', false), mk('t2', 'https://docs.work.test/news', 'News', true)]
    const h = makeHarness({ host })
    await h.svc.startRun('run1', PERSONAL.profileId)
    h.userMessages.push('In my Work account, find the invoice email from Acme Billing')
    const done = h.svc.preflightAccounts('run1', { interactive: true })
    await new Promise((r) => setTimeout(r, 0))
    const card = h.events.find((e) => e.type === 'grant.requested') as { request: { sites: string[] } }
    expect(card.request.sites).toEqual(['https://mail.work.test'])
    h.svc.stopRun('run1')
    await done
  })
  it('a tab that never loaded (its title is its own address) or a left-over sign-in page does not win over the live inbox', async () => {
    const host = new FakeHost()
    host.profiles.push({ profileId: WORK.profileId, name: 'Work', email: WORK.email, isDefault: false, restricted: false })
    const mk = (tabId: string, url: string, title: string, visible: boolean) => ({ tabId, profileId: WORK.profileId, url, title, visible })
    ;(host as unknown as { listTabs: () => Promise<unknown[]> }).listTabs = async () => [
      mk('t1', 'http://mail-fx.test:64479/inbox', 'Inbox (Work)', false),
      mk('t2', 'https://mail.acme.example/inbox', 'mail.acme.example/inbox', false), // the error page of an address that does not resolve, newest
      mk('t3', 'https://acme.example/', 'acme.example', false),
    ]
    const h = makeHarness({ host })
    await h.svc.startRun('run1', PERSONAL.profileId)
    h.userMessages.push('In my Work account, find the invoice email from Acme Billing')
    const done = h.svc.preflightAccounts('run1', { interactive: true })
    await new Promise((r) => setTimeout(r, 0))
    const card = h.events.find((e) => e.type === 'grant.requested') as { request: { sites: string[] } }
    expect(card.request.sites).toEqual(['http://mail-fx.test:64479'])
    h.svc.stopRun('run1')
    await done
  })
  it('a request with no topic keeps the visible tab', async () => {
    const host = new FakeHost()
    host.profiles.push({ profileId: WORK.profileId, name: 'Work', email: WORK.email, isDefault: false, restricted: false })
    const mk = (tabId: string, url: string, title: string, visible: boolean) => ({ tabId, profileId: WORK.profileId, url, title, visible })
    ;(host as unknown as { listTabs: () => Promise<unknown[]> }).listTabs = async () => [mk('t1', 'https://mail.work.test/inbox', 'Inbox (Work)', false), mk('t2', 'https://docs.work.test/news', 'News', true)]
    const h = makeHarness({ host })
    await h.svc.startRun('run1', PERSONAL.profileId)
    h.userMessages.push('In my Work account, find the headline of the top story')
    const done = h.svc.preflightAccounts('run1', { interactive: true })
    await new Promise((r) => setTimeout(r, 0))
    const card = h.events.find((e) => e.type === 'grant.requested') as { request: { sites: string[] } }
    expect(card.request.sites).toEqual(['https://docs.work.test'])
    h.svc.stopRun('run1')
    await done
  })
})

describe('pre-flight sites when the person named no site', () => {
  it('uses the ONE site that profile is on (visible tab, else the newest), never every open tab; the card says the request is the person\'s own', async () => {
    const host = new FakeHost()
    host.profiles.push({ profileId: WORK.profileId, name: 'Work', email: WORK.email, isDefault: false, restricted: false })
    const mk = (tabId: string, url: string, visible: boolean) => ({ tabId, profileId: WORK.profileId, url, title: 't', visible })
    ;(host as unknown as { listTabs: () => Promise<unknown[]> }).listTabs = async () => [mk('t1', 'https://bank.example/accounts', false), mk('t2', 'https://mail.work.test/inbox', true), mk('t3', 'https://news.example/', false)]
    const h = makeHarness({ host })
    await h.svc.startRun('run1', PERSONAL.profileId)
    h.userMessages.push('In my Work account, find the invoice email from Acme Billing')
    const done = h.svc.preflightAccounts('run1', { interactive: true })
    await new Promise((r) => setTimeout(r, 0))
    const card = h.events.find((e) => e.type === 'grant.requested') as { request: { requestId: string; sites: string[]; inUserRequest: boolean } }
    expect(card.request.sites).toEqual(['https://mail.work.test'])
    expect(card.request.inUserRequest).toBe(true)
    h.svc.stopRun('run1')
    await done
  })
})
