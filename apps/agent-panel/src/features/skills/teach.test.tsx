// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// "Teach Acira" in the panel: the disclosure, the recording bar (counts only), the review (typed values masked until Show;
// hand-offs have no value at all), saving what the user edited, and running / scheduling the taught skill (a normal run).
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setIpcForTests, type IpcClient } from '../../ipc/client'
import { appStore } from '../../state/app'
import { cardFromSkill } from './gallery-model'
import { SkillsGallery } from './SkillsGallery'
import { SkillsSection } from './SkillsSection'
import { TeachPanel } from './TeachPanel'
import { buildEdits, normalizeTeach, type TeachDraft, type TeachStatus } from './teach-model'
import type { SkillView } from './model'

const SECRET_VALUE = 'Ada Lovelace'

const draft: TeachDraft = {
  draftId: 'd1',
  name: 'Contact the shop',
  description: 'Taught on shop.example',
  startUrl: 'https://shop.example/contact',
  steps: [
    { id: 's1', kind: 'type', text: 'Type {{your_name}} into the "Your name" field', valueMode: 'param', paramKey: 'your_name', valueHint: '12 characters' },
    { id: 's2', kind: 'handoff', text: 'You enter your password (Acira never records it)', handoff: 'credential' },
    { id: 's3', kind: 'click', text: 'Click the "Send message" button', asks: true, actionClass: 'submit_form' },
  ],
  params: [{ key: 'your_name', stepId: 's1', label: 'Your name', kind: 'text', required: true, valueHint: '12 characters' }],
  rulesSummary: ['Asks you before: submitting forms.', 'On shop.example it can do without asking: clicking, typing.'],
  notes: ['Passwords, cards and codes are never recorded.'],
  hosts: ['shop.example'],
}

let teach: TeachStatus
let handlers: Record<string, (p: any) => unknown>
let invoke: ReturnType<typeof vi.fn>
let skillsList: SkillView[]

beforeEach(() => {
  teach = { state: 'idle' }
  skillsList = []
  handlers = {
    'skills.list': (p) => (p?.teach ? { ok: true, teach, disclosure: 'Acira watches this tab while you do the task once.' } : p?.library ? { ok: true, groups: [], cards: [] } : skillsList),
    'skills.save': (p) => {
      const t = p.teach
      if (!t) return { ok: true, skill: { id: 'copy-1', name: 'Copy' } }
      if (t.action === 'start') return (teach = { state: 'recording', steps: 0, host: 'shop.example' }), { ok: true, teach }
      if (t.action === 'stop') return (teach = { state: 'review', draft }), { ok: true, teach }
      if (t.action === 'discard') return (teach = { state: 'idle' }), { ok: true, teach }
      if (t.action === 'reveal') return t.stepId === 's1' ? { ok: true, value: SECRET_VALUE } : { ok: false, code: 'not_found', message: 'That value is not available.' }
      if (t.action === 'save') return (teach = { state: 'idle' }), { ok: true, skill: { id: 'k9', name: t.edits?.name || draft.name } }
      return { ok: false, code: 'invalid_payload', message: 'no' }
    },
  }
  invoke = vi.fn(async (name: string, payload: unknown) => {
    const h = handlers[name]
    if (!h) throw new Error(`no handler ${name}`)
    return h(payload)
  })
  setIpcForTests({ available: true, invoke: invoke as unknown as IpcClient['invoke'] })
  appStore.set((s) => ({ ...s, chatId: 'chat-1', view: 'chat', settingsSection: undefined, prefs: {} }))
})
afterEach(() => setIpcForTests(undefined))
const calls = (n: string) => invoke.mock.calls.filter((c) => c[0] === n).map((c) => c[1])
const teachCalls = () => calls('skills.save').map((p: any) => p.teach).filter(Boolean)

describe('teach model', () => {
  it('normalizes any answer into a status; garbage is idle', () => {
    expect(normalizeTeach(undefined)).toEqual({ state: 'idle' })
    expect(normalizeTeach({ ok: true, teach: { state: 'recording', steps: 3, host: 'a.test', startedAt: 5 } })).toEqual({ state: 'recording', steps: 3, host: 'a.test', startedAt: 5 })
    expect(normalizeTeach({ teach: { state: 'weird' } })).toEqual({ state: 'idle' })
  })
  it('buildEdits sends only what the user changed', () => {
    expect(buildEdits('  Name ', ' d ', {})).toEqual({ name: 'Name', description: 'd', steps: [] })
    expect(buildEdits('N', 'd', { s1: { removed: true }, s2: {} })).toEqual({ name: 'N', description: 'd', steps: [{ id: 's1', removed: true }] })
  })
})

describe('Teach panel', () => {
  it('idle: says plainly what it records, and starts only when the person presses the button', async () => {
    render(<TeachPanel />)
    expect(await screen.findByTestId('teach-idle')).toBeInTheDocument()
    expect(screen.getByText('What does Acira record?')).toBeInTheDocument()
    expect(screen.getByText('Acira watches this tab while you do the task once.')).toBeInTheDocument()
    expect(teachCalls()).toEqual([]) // nothing started by rendering
    fireEvent.click(screen.getByRole('button', { name: 'Teach by showing' }))
    expect(await screen.findByTestId('teach-recording')).toBeInTheDocument()
    expect(teachCalls()).toEqual([{ action: 'start' }])
  })

  it('recording: a prominent bar with the host and a live step count, never a value; Cancel discards', async () => {
    teach = { state: 'recording', steps: 1, host: 'shop.example' }
    render(<TeachPanel />)
    const bar = await screen.findByTestId('teach-recording')
    expect(within(bar).getByText('Acira is watching this tab (shop.example)')).toBeInTheDocument()
    expect(within(bar).getByText(/1 step so far/)).toBeInTheDocument()
    teach = { state: 'recording', steps: 4, host: 'shop.example' }
    expect(await within(bar).findByText(/4 steps so far/, {}, { timeout: 3000 })).toBeInTheDocument() // polls once a second
    fireEvent.click(within(bar).getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(teachCalls()).toContainEqual({ action: 'discard' }))
    expect(await screen.findByTestId('teach-idle')).toBeInTheDocument()
  })

  it('stop -> review: steps in plain words, hand-off marked, rules in words, and the typed value is masked until Show', async () => {
    teach = { state: 'recording', steps: 3, host: 'shop.example' }
    render(<TeachPanel />)
    fireEvent.click(await screen.findByRole('button', { name: 'Stop and review' }))
    const review = await screen.findByTestId('teach-review')
    expect(within(review).getByLabelText('Skill name')).toHaveValue('Contact the shop')
    expect(within(review).getByLabelText('Step text s1')).toHaveValue('Type {{your_name}} into the "Your name" field')
    expect(within(review).getByText('Acira asks you first')).toBeInTheDocument()
    expect(within(review).getByText('You take over (password)')).toBeInTheDocument()
    expect(within(review).getByText('Asks you before: submitting forms.')).toBeInTheDocument()
    expect(within(review).getByText('Passwords, cards and codes are never recorded.')).toBeInTheDocument()
    // the password hand-off has no value controls at all
    expect(within(review).getAllByRole('button', { name: 'Show' })).toHaveLength(1)
    // masked: only the hint
    expect(review.textContent).toContain('12 characters')
    expect(review.textContent).not.toContain(SECRET_VALUE)
    expect(teachCalls().filter((t: any) => t.action === 'reveal')).toEqual([])
    fireEvent.click(within(review).getByRole('button', { name: 'Show' }))
    expect(await within(review).findByText(SECRET_VALUE)).toBeInTheDocument()
    expect(teachCalls().filter((t: any) => t.action === 'reveal')).toEqual([{ action: 'reveal', stepId: 's1' }])
    fireEvent.click(within(review).getByRole('button', { name: 'Hide' }))
    expect(review.textContent).not.toContain(SECRET_VALUE)
  })

  it('save sends only the edits (name, a removed step, a value kept fixed with its label), and tells the person where it went', async () => {
    teach = { state: 'review', draft }
    const onSaved = vi.fn()
    render(<TeachPanel onSaved={onSaved} />)
    const review = await screen.findByTestId('teach-review')
    fireEvent.change(within(review).getByLabelText('Skill name'), { target: { value: 'Message the shop' } })
    fireEvent.click(within(review).getByLabelText(/Keep step: Click the "Send message" button/)) // remove the submit step
    fireEvent.change(within(review).getByLabelText('Value name s1'), { target: { value: 'Customer name' } })
    fireEvent.click(within(review).getByLabelText('Keep my example s1'))
    fireEvent.click(within(review).getByRole('button', { name: 'Save skill' }))
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith('Message the shop'))
    const save = teachCalls().find((t: any) => t.action === 'save') as any
    expect(save.edits).toEqual({
      name: 'Message the shop',
      description: 'Taught on shop.example',
      steps: [
        { id: 's3', removed: true },
        { id: 's1', label: 'Customer name', keepExample: true },
      ],
    })
    expect(JSON.stringify(save)).not.toContain(SECRET_VALUE) // the panel never had the value to send
    expect(await screen.findByText(/Saved “Message the shop”/)).toBeInTheDocument()
  })

  it('"Always the same" turns the step into a fixed value; Discard drops the draft', async () => {
    teach = { state: 'review', draft }
    render(<TeachPanel />)
    const review = await screen.findByTestId('teach-review')
    fireEvent.click(within(review).getByLabelText('Always the same'))
    expect(within(review).queryByLabelText('Value name s1')).toBeNull()
    expect(within(review).getByText(/0 values you fill in each time/)).toBeInTheDocument()
    fireEvent.click(within(review).getByRole('button', { name: 'Save skill' }))
    await waitFor(() => expect(teachCalls().find((t: any) => t.action === 'save')).toBeDefined())
    expect((teachCalls().find((t: any) => t.action === 'save') as any).edits.steps).toEqual([{ id: 's1', valueMode: 'fixed' }])

    teach = { state: 'review', draft }
    render(<TeachPanel />)
    fireEvent.click((await screen.findAllByRole('button', { name: 'Discard' }))[0]!)
    await waitFor(() => expect(teachCalls()).toContainEqual({ action: 'discard' }))
  })

  it('a refusal from main is shown in plain words and nothing is recorded', async () => {
    handlers['skills.save'] = () => ({ ok: false, code: 'busy', message: 'Another tool (such as the developer tools) is using this page. Close it and try again.' })
    render(<TeachPanel />)
    fireEvent.click(await screen.findByRole('button', { name: 'Teach by showing' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Another tool')
    expect(screen.queryByTestId('teach-recording')).toBeNull()
  })

  it('stays out of the way when teaching is not available in this build; compact is just the button', async () => {
    handlers['skills.list'] = () => ({ ok: false, code: 'unavailable', message: 'Teaching is not available in this build.' })
    const { container } = render(<TeachPanel />)
    await waitFor(() => expect(calls('skills.list')).toHaveLength(1))
    expect(container.textContent).toBe('')
  })

  it('compact: a single button when idle', async () => {
    render(<TeachPanel compact />)
    expect(await screen.findByRole('button', { name: 'Teach by showing' })).toBeInTheDocument()
    expect(screen.queryByTestId('teach-idle')).toBeNull()
  })

  it('Settings > Skills shows it above the tabs; saving opens My skills', async () => {
    teach = { state: 'review', draft }
    render(<SkillsGallery />)
    const review = await screen.findByTestId('teach-review')
    skillsList = [{ id: 'k9', name: 'Contact the shop', description: '', prompt: 'x', taskRules: [], createdAt: 1 }]
    fireEvent.click(within(review).getByRole('button', { name: 'Save skill' }))
    expect(await screen.findByRole('list', { name: 'Skills' })).toBeInTheDocument()
    expect(screen.getByText('Contact the shop')).toBeInTheDocument()
  })
})

const taught = (over: Partial<SkillView> = {}): SkillView => ({
  id: 'k1',
  name: 'Contact the shop',
  description: 'Taught on shop.example',
  prompt: 'Open https://shop.example/contact. Type [Your name] into the "Your name" field. Click "Send message".',
  template: 'Open https://shop.example/contact. Type {{your_name}} into the "Your name" field. Click "Send message".',
  startUrl: 'https://shop.example/contact',
  taskRules: [
    { id: 'r1', revision: 1, layer: 'task', scope: 'general', actionClass: 'submit_form', decision: 'ask', locked: false, source: 'skill', createdAt: 1 },
    { id: 'r2', revision: 1, layer: 'task', scope: 'website', origin: 'https://shop.example', actionClass: 'click', decision: 'allow', locked: false, source: 'skill', createdAt: 1 },
  ] as SkillView['taskRules'],
  posture: 'ask_first',
  createdAt: 1,
  taught: true,
  params: [{ key: 'your_name', label: 'Your name', kind: 'text', required: true }],
  ...over,
})

describe('a taught skill in My skills', () => {
  beforeEach(() => {
    skillsList = [taught()]
  })

  it('is tagged, shows the steps with the value as a placeholder, and Run asks for the value first', async () => {
    handlers['skills.run'] = () => ({ ok: true, runId: 'run-1', chatId: 'chat-7' })
    render(<SkillsSection />)
    const items = await screen.findByRole('list', { name: 'Skills' })
    expect(within(items).getByText('Taught by showing')).toBeInTheDocument()
    expect(within(items).getByText(/Type \[Your name\] into/)).toBeInTheDocument()
    fireEvent.click(within(items).getByRole('button', { name: 'Run' }))
    expect(calls('skills.run')).toEqual([]) // asks first
    const form = await screen.findByTestId('skill-form')
    expect(within(form).getByRole('button', { name: 'Run now' })).toBeDisabled() // required value missing
    expect(within(form).getByText('Asks you before: Submit a form.')).toBeInTheDocument()
    fireEvent.change(within(form).getByLabelText(/Your name/), { target: { value: 'Grace Hopper' } })
    fireEvent.click(within(form).getByRole('button', { name: 'Run now' }))
    await waitFor(() => expect(calls('skills.run')).toEqual([{ id: 'k1', params: { your_name: 'Grace Hopper' }, edited: ['your_name'] }]))
    expect(appStore.get().chatId).toBe('chat-7')
  })

  it('Schedule makes a filled-in copy first (a schedule is unattended), then schedules the copy, not the template', async () => {
    handlers['skills.save'] = () => ({ ok: true, skill: { id: 'copy-1', name: 'Contact the shop - Grace Hopper' } })
    handlers['schedules.upsert'] = () => ({ ok: true })
    render(<SkillsSection />)
    const items = await screen.findByRole('list', { name: 'Skills' })
    fireEvent.click(within(items).getByRole('button', { name: 'Schedule' }))
    const form = await screen.findByTestId('skill-form')
    fireEvent.change(within(form).getByLabelText(/Your name/), { target: { value: 'Grace Hopper' } })
    fireEvent.click(within(form).getByRole('button', { name: 'Save schedule' }))
    await waitFor(() => expect(calls('schedules.upsert')).toHaveLength(1))
    expect(calls('skills.save')).toEqual([{ instantiateId: 'k1', params: { your_name: 'Grace Hopper' } }])
    expect((calls('schedules.upsert')[0] as any).schedule.skillId).toBe('copy-1')
  })

  it('Edit changes the steps (the template with its markers), not the preview', async () => {
    handlers['skills.save'] = () => ({ ok: true, skill: { id: 'k1', name: 'Contact the shop' } })
    render(<SkillsSection />)
    const items = await screen.findByRole('list', { name: 'Skills' })
    fireEvent.click(within(items).getByRole('button', { name: 'Edit' }))
    const box = screen.getByLabelText('Task') as HTMLTextAreaElement
    expect(box.value).toContain('{{your_name}}')
    fireEvent.change(box, { target: { value: 'Open https://shop.example/contact. Type {{your_name}}. Click "Send".' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(calls('skills.save')).toHaveLength(1))
    const sent = calls('skills.save')[0] as any
    expect(sent.template).toContain('Click "Send".')
    expect(sent.prompt).toBeUndefined()
  })

  it('a skill taught without any value to enter still just runs', async () => {
    skillsList = [taught({ params: undefined, template: undefined, taught: true })]
    handlers['skills.run'] = () => ({ ok: true, runId: 'r', chatId: 'c' })
    render(<SkillsSection />)
    fireEvent.click(await screen.findByRole('button', { name: 'Run' }))
    await waitFor(() => expect(calls('skills.run')).toEqual([{ id: 'k1' }]))
  })

  it('cardFromSkill: the form shows what the saved rules do, from the rules themselves', () => {
    const c = cardFromSkill(taught())
    expect(c.mine).toBe(true)
    expect(c.writes).toBe(true)
    expect(c.rules.map((r) => `${r.scope}:${r.actionClass}:${r.decision}`)).toEqual(['general:submit_form:ask', 'website:click:allow'])
    expect(c.prompt).toContain('{{your_name}}')
  })
})
