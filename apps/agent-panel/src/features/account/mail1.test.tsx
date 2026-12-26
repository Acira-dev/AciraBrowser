// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// MAIL1: the person's OWN address is shown in full on the panel's own account surfaces (chip menu, plan card, the sentences of the connect card, the first-link dialog), cut on one line with the whole address as
// its title; the masked form is the fallback; and the full address stays out of everything that is not the panel's own face (nothing in the core reads it, the panel sends no snapshot anywhere).
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { setIpcForTests } from '../../ipc/client'
import { AccountChip, chipLabel } from './AccountChip'
import { resetGateForTests, setGateSnapshot } from './gate'
import { initialSnapshot, normalizeSnapshot, shownEmail, type AccountSnapshot } from './model'
import { PlanSection } from './PlanSection'

const FULL = 'jordan.avery@example.com'
const LONG = 'a.very.long.address.that.would.run.out.of.the.menu.if.nothing.cut.it@subdomain.example.com'
const signedIn = (account: Partial<AccountSnapshot['account']> = {}): AccountSnapshot => {
  const base = initialSnapshot()
  return { ...base, account: { ...base.account, signedIn: true, userId: 'u1', emailMasked: 'j***@example.com', plan: 'free', status: 'none', ...account } }
}
beforeEach(() => { resetGateForTests(); setIpcForTests({ available: true, invoke: (async () => ({ ok: true })) as never, onShell: (() => () => undefined) as never, onEvent: (() => () => undefined) as never, onChunk: (() => () => undefined) as never }) })
afterEach(() => { cleanup(); setIpcForTests(undefined) })

describe('MAIL1 the person\'s own address', () => {
  it('the snapshot keeps a well-formed full address and drops junk; the masked one stays', () => {
    const raw = { ...signedIn({ email: FULL }) }
    expect(normalizeSnapshot(raw).account.email).toBe(FULL)
    expect(normalizeSnapshot(raw).account.emailMasked).toBe('j***@example.com')
    expect(normalizeSnapshot(signedIn({ email: 'not an address' })).account.email).toBeUndefined()
    expect(normalizeSnapshot(signedIn({ email: 'x@y' + 'z'.repeat(400) })).account.email).toBeUndefined()
    expect(shownEmail(signedIn({ email: FULL }).account)).toBe(FULL)
    expect(shownEmail(signedIn().account)).toBe('j***@example.com') // the device has no full address: the masked one, as before
    expect(shownEmail(undefined)).toBeUndefined()
  })

  it('the chip menu shows the full address with the whole address as its title; a long one is one cut line; the avatar letter and label still work', () => {
    setGateSnapshot(signedIn({ email: LONG, name: undefined }), true)
    const { container } = render(<AccountChip onSignIn={() => undefined} onSettings={() => undefined} />)
    fireEvent.click(screen.getByTestId('account-chip'))
    const line = screen.getByTestId('chip-email')
    expect(line).toHaveTextContent(LONG)
    expect(line).toHaveAttribute('title', LONG)
    expect(container.querySelector('.ap-acc-avatar')).toHaveTextContent('A')
    expect(chipLabel(undefined, LONG).length).toBeLessThanOrEqual(18)
    expect(chipLabel(undefined, FULL)).toBe('jordan.avery')
  })

  it('without a full address the surfaces show the masked one, as before', () => {
    setGateSnapshot(signedIn({ name: 'Jordan' }), true)
    render(<AccountChip onSignIn={() => undefined} onSettings={() => undefined} />)
    fireEvent.click(screen.getByTestId('account-chip'))
    expect(screen.getByTestId('chip-email')).toHaveTextContent('j***@example.com')
  })

  it('the plan card shows it on one line with a title', async () => {
    const paid = { ...signedIn({ email: FULL, plan: 'pro', status: 'active' }), entitlements: { includedAi: true, maxParallelWorkers: 3, schedules: true, phone: true, externalAgents: true }, billing: { subscribedPlan: 'pro', cancelAtPeriodEnd: false, canManageBilling: true, plansAvailable: ['pro', 'team'] }, fetchedAt: 1 }
    setIpcForTests({ available: true, invoke: (async (name: string) => (name === 'account.state' || name === 'account.refresh' ? paid : name === 'account.info' ? { configured: true } : { ok: true })) as never })
    render(<PlanSection />)
    expect(await screen.findByTestId('plan-email')).toHaveTextContent(FULL)
    expect(screen.getByTestId('plan-email')).toHaveAttribute('title', FULL)
  })

  it('only the panel\'s own account faces read the full address; the core and the run, chat and send code never do', () => {
    const walk = (d: string): string[] => readdirSync(d).flatMap(f => { const p = path.join(d, f); return statSync(p).isDirectory() ? (f === 'node_modules' ? [] : walk(p)) : /\.(ts|tsx)$/.test(p) && !/\.test\./.test(p) ? [p] : [] })
    const panelSrc = path.resolve(__dirname, '../..')
    const users = walk(panelSrc).filter(f => /shownEmail\(|account\??\.email\b|\.account\.email\b/.test(readFileSync(f, 'utf8'))).map(f => path.relative(panelSrc, f).replace(/\\/g, '/')).sort()
    expect(users).toEqual(['app/App.tsx', 'features/account/AccountChip.tsx', 'features/account/AccountConnect.tsx', 'features/account/InsiderLinkDialog.tsx', 'features/account/PlanSection.tsx', 'features/account/PlansPage.tsx']) // PlansPage (24 Dec 2026): whose plan it shows and whom a purchase is for
    // the address of this profile's OTHER account comes by `account.buyer` alone, and only what warns of a second plan asks for it
    const buyers = walk(panelSrc).filter(f => /\bbuyer\(\)|useBuyer\(/.test(readFileSync(f, 'utf8'))).map(f => path.relative(panelSrc, f).replace(/\\/g, '/')).sort()
    expect(buyers).toEqual(['features/account/PlansPage.tsx', 'features/account/actions.ts', 'features/account/api.ts', 'features/account/buyer.ts'])
    const core = path.resolve(__dirname, '../../../../../packages/agent-core/src')
    const leaks = walk(core).filter(f => /shownEmail|account\.email\b/.test(readFileSync(f, 'utf8'))).map(f => path.relative(core, f))
    expect(leaks).toEqual([]) // the core's account snapshot has no `email`: the model, the decision server, the logs and the records cannot get it from there
  })
})
