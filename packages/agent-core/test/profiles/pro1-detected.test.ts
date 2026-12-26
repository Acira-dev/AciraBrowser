// PRO-1 (profiles audit): account detection used to be "whatever was typed into the profile record once". A profile "Work" created by hand has no
// e-mail, so "use my work gmail randomdude@gmail.com" matched nothing and the agent offered a DUPLICATE profile for an account that is already
// signed in. Accounts seen signed in on a profile's pages now count like its recorded e-mail.
import { describe, expect, it } from 'vitest'
import { FakeAdmin, FakeHost, makeHarness, PERSONAL, WORK } from './helpers'

const PANEL = { senderIsPanel: true }
const EMAIL = 'randomdude@gmail.com'

async function world(opts: { detect: boolean }) {
  const host = new FakeHost()
  host.profiles = host.profiles.filter((p) => p.profileId === PERSONAL.profileId)
  host.profiles.push({ profileId: WORK.profileId, name: 'Work', isDefault: false, restricted: false }) // created by hand: NO e-mail
  const admin = new FakeAdmin(host)
  const h = makeHarness({ host, deps: { profileAdmin: admin } })
  await h.svc.startRun('run1', PERSONAL.profileId)
  await h.svc.accounts.refresh()
  if (opts.detect) h.svc.multiAccount.observe(WORK.profileId, 'https://mail.google.com', EMAIL)
  return { h, admin }
}

describe('PRO-1: detected sign-ins count like a recorded e-mail', () => {
  it('findCandidate: the account seen signed in on the Work profile resolves to it (nothing recorded in the profile)', async () => {
    const { h } = await world({ detect: true })
    expect(h.svc.accounts.findCandidate('run1', EMAIL)?.profileId).toBe(WORK.profileId)
    expect(h.svc.accounts.findCandidate('run1', 'someone.else@gmail.com')).toBeUndefined()
  })

  it('without a detection the same hint finds nothing (the old behaviour: this is what produced the duplicate offer)', async () => {
    const { h } = await world({ detect: false })
    expect(h.svc.accounts.findCandidate('run1', EMAIL)).toBeUndefined()
  })

  it('Settings > add account: an account that is already signed in on a profile is refused with the profile named (no duplicate profile)', async () => {
    const { h, admin } = await world({ detect: true })
    const r = await h.svc.answerGrant('add-account', { addAccount: { email: EMAIL } }, true, PANEL)
    expect(r).toMatchObject({ ok: false, code: 'exists' })
    expect((r as { message: string }).message).toContain('"Work"')
    expect(admin.created).toEqual([])
  })

  it('a new e-mail still creates a profile', async () => {
    const { h, admin } = await world({ detect: true })
    const r = await h.svc.answerGrant('add-account', { addAccount: { email: 'new.person@gmail.com' } }, true, PANEL)
    expect(r).toMatchObject({ ok: true })
    expect(admin.created).toHaveLength(1)
  })

  it('the profile list shows the detected account (masked) next to the recorded one', async () => {
    const { h } = await world({ detect: true })
    const listing = await h.svc.listForPanel()
    const work = listing.profiles.find((p) => p.profileId === WORK.profileId)!
    expect(work.detectedMasked).toHaveLength(1)
    expect(work.detectedMasked![0]).toMatch(/^ran/)
    expect(work.detectedMasked![0]).not.toContain(EMAIL)
  })
})
