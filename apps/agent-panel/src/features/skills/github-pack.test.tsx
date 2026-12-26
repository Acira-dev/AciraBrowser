// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// Skills from GitHub (panel): paste an address, see what is in the pack (commit, skills, what was skipped), review ONE skill on the usual
// review card (with where it came from and what was removed), and nothing is saved until Save.
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setIpcForTests, type IpcClient } from '../../ipc/client'
import { normalizePack } from './GithubPack'
import { ImportSkill } from './ImportSkill'

const SHA = 'a'.repeat(40)
const pack = (over: Record<string, unknown> = {}) => ({
  ok: true,
  pack: {
    packId: 'pack_1',
    source: { owner: 'acme', repo: 'skills', ref: 'default branch', sha: SHA },
    skills: [
      { path: 'packs/orders/order-status.acira-skill.json', kind: 'acira', name: 'Order status', description: 'Look up an order', bytes: 400 },
      { path: 'agent-skills/price-check/SKILL.md', kind: 'skill_md', name: 'price-check', description: 'Compare prices across shops', bytes: 300 },
    ],
    skipped: 2,
    notes: ['Only the SKILL.md text is used: scripts and other files next to an Agent Skill are never read, saved or run.'],
    ...over,
  },
})
const reviewReply = {
  ok: true,
  source: { owner: 'acme', repo: 'skills', sha: SHA, path: 'packs/orders/order-status.acira-skill.json' },
  review: {
    reviewId: 'import_1',
    name: 'Order status',
    description: 'Look up an order',
    prompt: 'Open the orders page and read the status.',
    taught: false,
    params: [],
    rules: [{ index: 0, scope: 'general', actionClass: 'purchase', decision: 'block' }],
    droppedRules: 2,
    notes: [`From github.com/acme/skills at commit ${SHA.slice(0, 12)}, file packs/orders/order-status.acira-skill.json. Anyone can publish a pack: read it before you save it.`, '2 pre-approvals were removed: a pack from the internet never pre-approves anything. Acira asks as usual.'],
    suspicious: false,
    hosts: [],
  },
}

let handlers: Record<string, (p: any) => unknown>
let invoke: ReturnType<typeof vi.fn>
beforeEach(() => {
  handlers = {}
  invoke = vi.fn(async (name: string, payload: unknown) => {
    const h = handlers[name]
    if (!h) throw new Error(`no handler ${name}`)
    return h(payload)
  })
  setIpcForTests({ available: true, invoke: invoke as unknown as IpcClient['invoke'] })
})
afterEach(() => setIpcForTests(undefined))
const calls = () => invoke.mock.calls.filter((c) => c[0] === 'skills.save').map((c) => c[1].import)

describe('skills from GitHub', () => {
  it('normalizePack accepts a pack and drops garbage', () => {
    expect(normalizePack(pack())?.skills).toHaveLength(2)
    expect(normalizePack({ pack: { packId: 1 } })).toBeUndefined()
    expect(normalizePack(undefined)).toBeUndefined()
  })

  it('find -> list with commit and what was skipped -> Review one -> review card with its source -> Save; nothing is saved before Save', async () => {
    handlers['skills.save'] = (p) => (p.import.action === 'pack_fetch' ? pack() : p.import.action === 'pack_review' ? reviewReply : { ok: true, skill: { name: 'Order status' } })
    const onSaved = vi.fn()
    render(<ImportSkill onSaved={onSaved} />)
    fireEvent.click(screen.getByRole('button', { name: 'Get skills from GitHub' }))
    const card = await screen.findByTestId('github-pack')
    fireEvent.change(within(card).getByLabelText('GitHub repository address'), { target: { value: 'https://github.com/acme/skills' } })
    fireEvent.click(within(card).getByRole('button', { name: 'Find skills' }))
    expect(await within(card).findByTestId('pack-source')).toHaveTextContent(`github.com/acme/skills at commit ${SHA.slice(0, 12)}: 2 skills, 2 files skipped`)
    expect(within(card).getByText('Agent Skill (SKILL.md)')).toBeInTheDocument()
    expect(within(card).getByText('Compare prices across shops')).toBeInTheDocument()
    expect(within(card).getByText(/scripts and other files next to an Agent Skill are never read/)).toBeInTheDocument()
    expect(calls()).toEqual([{ action: 'pack_fetch', url: 'https://github.com/acme/skills' }])

    fireEvent.click(within(card).getByRole('button', { name: 'Review Order status' }))
    const rev = await screen.findByTestId('import-review')
    expect(calls().at(-1)).toEqual({ action: 'pack_review', packId: 'pack_1', path: 'packs/orders/order-status.acira-skill.json' })
    expect(screen.getByTestId('import-source')).toHaveTextContent(`From github.com/acme/skills at commit ${SHA.slice(0, 12)}, packs/orders/order-status.acira-skill.json`)
    expect(within(rev).getByText(/2 pre-approvals were removed/)).toBeInTheDocument()
    expect(within(rev).getByRole('checkbox', { name: /^From import:/ })).toBeChecked()
    // nothing was saved by reviewing
    expect(calls().map((c: any) => c.action)).toEqual(['pack_fetch', 'pack_review'])
    fireEvent.click(within(rev).getByRole('button', { name: 'Save skill' }))
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith('Order status'))
    expect(calls().at(-1)).toEqual({ action: 'save', reviewId: 'import_1' })
  })

  it('Discard returns to the same pack list; Close hides it', async () => {
    handlers['skills.save'] = (p) => (p.import.action === 'pack_fetch' ? pack() : p.import.action === 'pack_review' ? reviewReply : { ok: true })
    render(<ImportSkill onSaved={() => undefined} />)
    fireEvent.click(screen.getByRole('button', { name: 'Get skills from GitHub' }))
    fireEvent.change(await screen.findByLabelText('GitHub repository address'), { target: { value: 'acme/skills' } })
    fireEvent.click(screen.getByRole('button', { name: 'Find skills' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Review Order status' }))
    fireEvent.click(within(await screen.findByTestId('import-review')).getByRole('button', { name: 'Discard' }))
    expect(calls().at(-1)).toEqual({ action: 'discard', reviewId: 'import_1' })
    expect(await screen.findByRole('button', { name: 'Review price-check' })).toBeInTheDocument() // the list is still there
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(screen.queryByTestId('github-pack')).toBeNull()
  })

  it('an address Acira refuses and a pack with nothing in it show the plain message', async () => {
    handlers['skills.save'] = () => ({ ok: false, code: 'bad_url', message: 'Only github.com addresses work here.' })
    render(<ImportSkill onSaved={() => undefined} />)
    fireEvent.click(screen.getByRole('button', { name: 'Get skills from GitHub' }))
    fireEvent.change(await screen.findByLabelText('GitHub repository address'), { target: { value: 'https://evil.example/a/b' } })
    fireEvent.click(screen.getByRole('button', { name: 'Find skills' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Only github.com addresses work here.')
    expect(screen.queryByRole('list', { name: 'Skills in this pack' })).toBeNull()
    handlers['skills.save'] = () => ({ ok: false, code: 'empty', message: 'No skills were found in that repository.' })
    fireEvent.click(screen.getByRole('button', { name: 'Find skills' }))
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('No skills were found'))
  })

  it('the Find button needs an address', async () => {
    render(<ImportSkill onSaved={() => undefined} />)
    fireEvent.click(screen.getByRole('button', { name: 'Get skills from GitHub' }))
    expect(await screen.findByRole('button', { name: 'Find skills' })).toBeDisabled()
    expect(invoke).not.toHaveBeenCalled()
  })
})
