// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// SKILL3: Run now tells the core which fields the person typed in (a value left at its default is the author's text).
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setIpcForTests, type IpcClient } from '../../ipc/client'
import { appStore } from '../../state/app'
import { SkillRunForm } from './SkillRunForm'
import type { GalleryCard } from './gallery-model'

const card: GalleryCard = {
  library: true, id: 'inbox-triage', group: 'inbox', title: 'Triage', tagline: 't', prompt: 'Open {{inbox}}.',
  params: [{ key: 'inbox', label: 'Inbox address', kind: 'url', default: 'https://mail.google.com' }], posture: 'ask_first', writes: false, rules: [],
}
let invoke: ReturnType<typeof vi.fn>
beforeEach(() => {
  invoke = vi.fn(async (name: string) => (name === 'skills.run' ? { ok: true, runId: 'r', chatId: 'c' } : { ok: true }))
  setIpcForTests({ available: true, invoke: invoke as unknown as IpcClient['invoke'] })
  appStore.set((s) => ({ ...s, surface: 'side', prefs: {} }))
})
afterEach(() => setIpcForTests(undefined))
const sent = () => invoke.mock.calls.find((c) => c[0] === 'skills.run')![1] as { params: Record<string, string>; edited?: string[] }

describe('which fields the person edited', () => {
  it('an untouched default is sent as not edited', async () => {
    render(<SkillRunForm card={card} mode="run" onClose={() => undefined} />)
    fireEvent.click(screen.getByRole('button', { name: 'Run now' }))
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('skills.run', expect.anything()))
    expect(sent().edited).toBeUndefined() // nothing edited: nothing marked
    expect(sent().params.inbox).toBe('https://mail.google.com')
  })
  it('a field the person typed in is sent as edited', async () => {
    render(<SkillRunForm card={card} mode="run" onClose={() => undefined} />)
    fireEvent.change(screen.getByLabelText(/Inbox address/), { target: { value: 'https://en.wikipedia.org/wiki/Sourdough' } })
    fireEvent.click(screen.getByRole('button', { name: 'Run now' }))
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('skills.run', expect.anything()))
    expect(sent().edited).toEqual(['inbox'])
  })
})
