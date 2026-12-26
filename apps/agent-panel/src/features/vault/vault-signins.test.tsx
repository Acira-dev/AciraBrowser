// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// VAULT2 feature 1: the sign-in list (Ask each time / Allow / Never per site, an end date, remove with one click, last used) and the list of where the vault signed in for the agent.
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { setIpcForTests, type IpcClient } from '../../ipc/client'
import { VaultSignIns } from './VaultSignIns'
import { buildRows, normalizeUses, originFromInput, writesFor } from './signins-model'

const NOW = Date.now()
const DAY = 24 * 60 * 60 * 1000
const rule = (id: string, origin: string, actionClass: string, decision: string, extra: Record<string, unknown> = {}) => ({ id, layer: 'user', scope: 'website', origin, actionClass, decision, ...extra })

function install(rules: unknown[], entries: unknown[] = [], settings: Record<string, unknown> = {}) {
  const calls: Array<{ name: string; payload: any }> = []
  const invoke = vi.fn(async (name: string, payload?: any) => {
    calls.push({ name, payload })
    if (name === 'rules.list') return { rules, defaults: [] }
    if (name === 'activity.list') return { entries, total: entries.length }
    if (name === 'settings.get') return settings[payload?.key] ?? null
    return { ok: true }
  })
  setIpcForTests({ available: true, invoke: invoke as unknown as IpcClient['invoke'] })
  return calls
}
afterEach(() => setIpcForTests(undefined))

describe('the model', () => {
  it('Never wins over Ask over Allow in a row, and an ended Allow says so', () => {
    const rows = buildRows({ rules: [rule('1', 'https://a.test', 'credential_fill', 'allow', { expiresAt: NOW - DAY }), rule('2', 'https://a.test', 'mail_code_fill', 'ask'), rule('3', 'https://b.test', 'credential_fill', 'block'), rule('4', 'https://b.test', 'mail_code_fill', 'allow')] }, [], NOW)
    expect(rows.map((r) => [r.host, r.choice])).toEqual([['a.test', 'ask'], ['b.test', 'never']])
    const ended = buildRows({ rules: [rule('1', 'https://c.test', 'credential_fill', 'allow', { expiresAt: NOW - DAY })] }, [], NOW)
    expect(ended[0]).toMatchObject({ choice: 'allow', ended: true })
  })
  it('only the person\'s own website rules for the sign-in classes are rows (a card rule, a task rule or a path rule is not)', () => {
    const rows = buildRows({ rules: [rule('1', 'https://a.test', 'card_fill', 'allow'), { ...rule('2', 'https://b.test', 'credential_fill', 'allow'), layer: 'task' }, rule('3', 'https://c.test', 'credential_fill', 'allow', { pathPrefix: '/x' }), rule('4', 'https://d.test', 'credential_fill', 'allow')] }, [], NOW)
    expect(rows.map((r) => r.host)).toEqual(['d.test'])
  })
  it('writes one rule per class: Never = block with no end, Allow ends after the days (0 = no end)', () => {
    const never = writesFor('https://a.test', { credential_fill: 'r1' }, 'never', 30, NOW)
    expect(never.map((w) => [w.actionClass, w.decision, w.expiresAt, w.id])).toEqual([['credential_fill', 'block', null, 'r1'], ['mail_code_fill', 'block', null, undefined]])
    const allow = writesFor('https://a.test', {}, 'allow', 30, NOW)
    expect(allow[0]!.expiresAt).toBe(NOW + 30 * DAY)
    expect(writesFor('https://a.test', {}, 'allow', 0, NOW)[0]!.expiresAt).toBeNull()
  })
  it('a typed address becomes an origin; a word is not an address', () => {
    expect(originFromInput('Example.com')).toBe('https://example.com')
    expect(originFromInput('http://localhost:3000/x')).toBe('http://localhost:3000')
    expect(originFromInput('hello')).toBeUndefined()
    expect(originFromInput('javascript:alert(1)')).toBeUndefined()
  })
  it('the use list carries the kind and how it was approved, never a value', () => {
    const uses = normalizeUses({ entries: [{ id: 'r:1', at: NOW, site: 'acme.test', taskTitle: 'Sign me in', vaultUse: { what: 'password', how: 'question' }, sentence: 'x' }, { id: 'r:2', at: NOW, site: 'x.test', taskTitle: 'No vault', decision: 'allowed' }] })
    expect(uses).toHaveLength(1)
    expect(uses[0]).toMatchObject({ what: 'password', how: 'question', site: 'acme.test', task: 'Sign me in' })
  })
})

describe('Settings > Vault sign-in list', () => {
  it('shows each site with what it may do, when it ends and when it was last used', async () => {
    install([rule('1', 'https://a.test', 'credential_fill', 'allow', { expiresAt: NOW + 10 * DAY }), rule('2', 'https://b.test', 'credential_fill', 'block')], [{ id: 'r:1', at: NOW - 1000, site: 'a.test', taskTitle: 'Sign in', vaultUse: { what: 'password', how: 'saved_rule' } }])
    render(<VaultSignIns />)
    const a = await screen.findByLabelText('What Acira may do on a.test')
    expect((a as HTMLSelectElement).value).toBe('allow')
    expect((screen.getByLabelText('What Acira may do on b.test') as HTMLSelectElement).value).toBe('never')
    const row = document.querySelector('[data-host="a.test"]') as HTMLElement
    expect(within(row).getByText(/Allowed until/)).toBeTruthy()
    expect(within(row).getByText(/Last used/)).toBeTruthy()
    expect(within(document.querySelector('[data-host="b.test"]') as HTMLElement).getByText(/Not used yet/)).toBeTruthy()
  })
  it('an ended grant says the vault asks again', async () => {
    install([rule('1', 'https://a.test', 'credential_fill', 'allow', { expiresAt: NOW - DAY })])
    render(<VaultSignIns />)
    expect(await screen.findByText(/It ended, so Acira asks again/)).toBeTruthy()
  })
  it('choosing Never saves a Block for both classes at once', async () => {
    const calls = install([rule('1', 'https://a.test', 'credential_fill', 'allow')])
    render(<VaultSignIns />)
    const select = await screen.findByLabelText('What Acira may do on a.test')
    fireEvent.change(select, { target: { value: 'never' } })
    await waitFor(() => expect(calls.filter((c) => c.name === 'rules.upsert')).toHaveLength(2))
    const writes = calls.filter((c) => c.name === 'rules.upsert').map((c) => c.payload)
    expect(writes.map((w) => [w.actionClass, w.decision, w.origin])).toEqual([['credential_fill', 'block', 'https://a.test'], ['mail_code_fill', 'block', 'https://a.test']])
  })
  it('removing a site deletes its rules with one click', async () => {
    const calls = install([rule('r1', 'https://a.test', 'credential_fill', 'allow'), rule('r2', 'https://a.test', 'mail_code_fill', 'allow')])
    render(<VaultSignIns />)
    fireEvent.click(await screen.findByLabelText('Remove a.test from the list'))
    await waitFor(() => expect(calls.filter((c) => c.name === 'rules.delete').map((c) => c.payload.id).sort()).toEqual(['r1', 'r2']))
  })
  it('adding a site starts at Ask each time; a bad address says so and saves nothing', async () => {
    const calls = install([])
    render(<VaultSignIns />)
    const box = await screen.findByLabelText('Add a site, like example.com')
    fireEvent.change(box, { target: { value: 'hello' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add' }))
    expect(await screen.findByRole('alert')).toBeTruthy()
    expect(calls.filter((c) => c.name === 'rules.upsert')).toHaveLength(0)
    fireEvent.change(box, { target: { value: 'shop.example.com' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add' }))
    await waitFor(() => expect(calls.filter((c) => c.name === 'rules.upsert')).toHaveLength(2))
    expect(calls.find((c) => c.name === 'rules.upsert')!.payload).toMatchObject({ origin: 'https://shop.example.com', decision: 'ask' })
  })
  it('the default length of a grant is saved through settings.set', async () => {
    const calls = install([])
    render(<VaultSignIns />)
    const select = await screen.findByLabelText('A permission you give with “Always on this site” lasts')
    fireEvent.change(select, { target: { value: '90' } })
    await waitFor(() => expect(calls.find((c) => c.name === 'settings.set')?.payload).toEqual({ key: 'vaultGrantDays', value: 90 }))
  })
  it('lists where the vault signed in: what, site, task, how it was approved', async () => {
    install([], [{ id: 'r:1', at: NOW, site: 'acme.test', taskTitle: 'Sign me in to Acme', vaultUse: { what: 'mailcode', how: 'question' } }, { id: 'r:2', at: NOW - 5000, site: 'shop.test', taskTitle: 'Buy it', vaultUse: { what: 'card', how: 'task_rule' } }])
    render(<VaultSignIns />)
    expect(await screen.findByText(/Code from your mail · acme.test/)).toBeTruthy()
    expect(screen.getByText(/You answered the question/)).toBeTruthy()
    expect(screen.getByText(/Saved card · shop.test/)).toBeTruthy()
    expect(screen.getByText(/Allowed for the task/)).toBeTruthy()
  })
})
