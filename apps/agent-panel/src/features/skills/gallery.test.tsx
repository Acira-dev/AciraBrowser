// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// The Skills gallery: cards by group, Run / Schedule forms with editable parameters, "My skills", and the new-chat empty state.
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setIpcForTests, type IpcClient } from '../../ipc/client'
import { appStore } from '../../state/app'
import {
  FEATURED_IDS,
  initialValues,
  missingLabels,
  normalizeGallery,
  renderPrompt,
  ruleSummary,
  safetyBadge,
  type GalleryCard,
} from './gallery-model'
import { SkillRunForm } from './SkillRunForm'
import { SkillsEmptyState, SkillsGallery } from './SkillsGallery'
import { feature } from './index'

/** a date or time is taken when the field is left */
const typeIn = (field: HTMLElement, text: string) => { fireEvent.change(field, { target: { value: text } }); fireEvent.blur(field) }

const LOOK = [
  { scope: 'general', actionClass: 'purchase', decision: 'block' },
  { scope: 'general', actionClass: 'send_message', decision: 'block' },
  { scope: 'general', actionClass: 'submit_form', decision: 'block' },
] as const

const card = (over: Partial<GalleryCard> = {}): GalleryCard => ({
  library: true,
  id: 'summarize-article',
  group: 'research',
  title: 'Summarize a long article or PDF',
  tagline: 'The short version, the key numbers, and what is weakly supported.',
  prompt: 'Read {{url|the page I am on}} all the way through. Summarize it in {{length}}.',
  params: [
    { key: 'url', label: 'Address (leave empty for the page you are on)', kind: 'url' },
    { key: 'length', label: 'Length', default: 'about 200 words' },
  ],
  posture: 'read_only',
  writes: false,
  rules: [...LOOK],
  ...over,
})

const FORM: GalleryCard = card({
  id: 'form-fill',
  group: 'work',
  title: 'Fill a web form from data I paste',
  tagline: 'Every field matched and filled. It stops before Submit.',
  prompt: 'Open {{url|the page I am on}} and fill in the form using only this data:\n{{data}}',
  params: [
    { key: 'url', label: 'Form address', kind: 'url' },
    { key: 'data', label: 'Data to enter', kind: 'multiline', required: true },
  ],
  posture: 'ask_first',
  writes: true,
  rules: [
    { scope: 'general', actionClass: 'send_message', decision: 'ask' },
    { scope: 'general', actionClass: 'submit_form', decision: 'ask' },
    { scope: 'general', actionClass: 'delete', decision: 'block' },
    { scope: 'website', actionClass: 'input_text', decision: 'allow', originFrom: 'url' },
  ],
})

const MONITOR: GalleryCard = card({
  id: 'monitor-page',
  group: 'research',
  title: 'Watch a page and tell me what changed',
  tagline: 'A daily check. You only hear about it when something is different.',
  params: [{ key: 'url', label: 'Page to watch', kind: 'url', required: true }],
  schedule: { frequency: 'daily', time: '09:00', label: 'Every day at 9:00' },
  usesPreviousResult: true,
})

const DEV: GalleryCard = card({
  id: 'staging-status',
  group: 'dev',
  title: 'Check my staging admin',
  tagline: 'Is it up, what build, any warnings. Two lines on whether to worry.',
  params: [{ key: 'url', label: 'Staging admin address', kind: 'url', required: true, default: 'https://staging.example.com/admin' }],
  externalPrompt: 'Open the staging admin at {{url}} and check its status. Read only.',
})

const GROUPS = [
  { id: 'research', title: 'Research', blurb: 'Tables and short answers.' },
  { id: 'work', title: 'Work admin', blurb: 'Forms and rows.' },
  { id: 'dev', title: 'Dev', blurb: 'Staging checks.' },
]

let handlers: Record<string, (p: any) => unknown>
let invoke: ReturnType<typeof vi.fn>
beforeEach(() => {
  handlers = {
    'skills.list': (p) => (p?.library ? { ok: true, groups: GROUPS, cards: [card(), FORM, MONITOR, DEV] } : []),
    'shell.expand': () => ({ ok: true }),
  }
  invoke = vi.fn(async (name: string, payload: unknown) => {
    const h = handlers[name]
    if (!h) throw new Error(`no handler ${name}`)
    return h(payload)
  })
  setIpcForTests({ available: true, invoke: invoke as unknown as IpcClient['invoke'] })
  appStore.set((s) => ({ ...s, chatId: 'chat-start', view: 'chat', settingsSection: undefined, prefs: {} }))
})
afterEach(() => setIpcForTests(undefined))
const calls = (n: string) => invoke.mock.calls.filter((c) => c[0] === n).map((c) => c[1])

describe('gallery model', () => {
  it('fills placeholders like main does, with fallbacks', () => {
    expect(renderPrompt('Read {{url|the page I am on}} now', { url: '' })).toBe('Read the page I am on now')
    expect(renderPrompt('Read {{url|the page I am on}} now', { url: ' https://a.test ' })).toBe('Read https://a.test now')
    expect(renderPrompt('A {{x}} B', { x: 'q' })).toBe('A q B')
    expect(initialValues(card().params)).toEqual({ url: '', length: 'about 200 words' })
    expect(missingLabels(FORM.params, { url: '', data: '  ' })).toEqual(['Data to enter'])
    expect(missingLabels(FORM.params, { data: 'a' })).toEqual([])
  })
  it('the badge and the summary come from the rules', () => {
    expect(safetyBadge(card())).toEqual({ text: 'Only reads: never buys, sends or posts', tone: 'reads' })
    expect(safetyBadge(FORM).tone).toBe('asks')
    expect(ruleSummary(card().rules)).toEqual(['Never: Pay or buy, Send a message, Submit a form.'])
    expect(ruleSummary(FORM.rules)).toEqual(['Never: Delete or cancel.', 'Asks you before: Send a message, Submit a form.', 'On the site you enter it can do without asking: Type into a field.'])
  })
  it('normalizes garbage into an empty gallery', () => {
    expect(normalizeGallery(undefined)).toEqual({ groups: [], cards: [] })
    expect(normalizeGallery({ groups: 'x', cards: 1 })).toEqual({ groups: [], cards: [] })
  })
})

describe('Skills gallery (Settings > Skills)', () => {
  it('groups cards, shows what each one may do, and filters by group and search', async () => {
    render(<SkillsGallery />)
    expect(await screen.findByTestId('skillcard-summarize-article')).toBeInTheDocument()
    expect(screen.getByRole('region', { name: 'Research' })).toBeInTheDocument()
    expect(screen.getByRole('region', { name: 'Work admin' })).toBeInTheDocument()
    const readCard = screen.getByTestId('skillcard-summarize-article')
    expect(within(readCard).getByText('Only reads: never buys, sends or posts')).toBeInTheDocument()
    expect(within(screen.getByTestId('skillcard-form-fill')).getByText('Asks before it changes anything')).toBeInTheDocument()
    // group filter
    fireEvent.change(screen.getByRole('combobox', { name: 'Group' }), { target: { value: 'dev' } }) // a category menu since 90 r1
    expect(screen.queryByTestId('skillcard-summarize-article')).toBeNull()
    expect(screen.getByTestId('skillcard-staging-status')).toBeInTheDocument()
    fireEvent.change(screen.getByRole('combobox', { name: 'Group' }), { target: { value: 'all' } })
    // search
    fireEvent.change(screen.getByLabelText('Search skills'), { target: { value: 'watch' } })
    expect(screen.getByTestId('skillcard-monitor-page')).toBeInTheDocument()
    expect(screen.queryByTestId('skillcard-form-fill')).toBeNull()
    fireEvent.change(screen.getByLabelText('Search skills'), { target: { value: 'zzzz' } })
    expect(screen.getByText('Nothing matches.')).toBeInTheDocument()
  })

  it('Run opens the form with the defaults filled in; required fields gate the button; Run now sends only what was typed and opens the chat', async () => {
    handlers['skills.run'] = () => ({ ok: true, runId: 'run-9', chatId: 'chat-9' })
    render(<SkillsGallery />)
    const c = await screen.findByTestId('skillcard-form-fill')
    fireEvent.click(within(c).getByRole('button', { name: 'Run' }))
    const form = within(c).getByTestId('skill-form')
    expect(within(form).getByLabelText('Form address')).toHaveValue('')
    const runBtn = within(form).getByRole('button', { name: 'Run now' })
    expect(runBtn).toBeDisabled()
    expect(runBtn).toHaveAttribute('title', 'Fill in: Data to enter')
    expect(within(form).getByLabelText('Data to enter *')).toBeInTheDocument()
    // what it may do, in words
    expect(within(form).getByRole('list', { name: 'What it may do' })).toHaveTextContent('Asks you before: Send a message, Submit a form.')
    fireEvent.change(within(form).getByLabelText('Data to enter *'), { target: { value: 'Name: Ada' } })
    fireEvent.change(within(form).getByLabelText('Form address'), { target: { value: 'https://forms.example.com/apply' } })
    expect(runBtn).toBeEnabled()
    fireEvent.click(runBtn)
    await waitFor(() => expect(calls('skills.run')).toHaveLength(1))
    expect(calls('skills.run')[0]).toEqual({ libraryId: 'form-fill', params: { url: 'https://forms.example.com/apply', data: 'Name: Ada' }, edited: ['data', 'url'] })
    await waitFor(() => expect(appStore.get().chatId).toBe('chat-9'))
    expect(await screen.findByRole('status')).toHaveTextContent('Started “Fill a web form from data I paste”.')
  })

  it('defaults are sent as typed values only when non-empty; main’s refusal shows in plain words', async () => {
    handlers['skills.run'] = () => ({ ok: false, code: 'needs_params', message: 'Fill in: Data to enter.' })
    render(<SkillsGallery />)
    const c = await screen.findByTestId('skillcard-summarize-article')
    fireEvent.click(within(c).getByRole('button', { name: 'Run' }))
    fireEvent.click(within(c).getByRole('button', { name: 'Run now' }))
    expect(await within(c).findByRole('alert')).toHaveTextContent('Fill in: Data to enter.')
    expect(calls('skills.run')[0]).toEqual({ libraryId: 'summarize-article', params: { length: 'about 200 words' } })
    expect(appStore.get().chatId).toBe('chat-start')
  })

  it('Schedule shows the suggestion, installs a copy with the values, then saves a schedule that points at it', async () => {
    handlers['skills.save'] = () => ({ ok: true, skill: { id: 'skill_1', name: 'Watch a page and tell me what changed' } })
    handlers['schedules.upsert'] = () => ({ ok: true })
    render(<SkillsGallery />)
    const c = await screen.findByTestId('skillcard-monitor-page')
    expect(within(c).getByRole('button', { name: /Schedule \(Every day at 9:00 AM\)/ })).toBeInTheDocument()
    fireEvent.click(within(c).getByRole('button', { name: /^Schedule/ }))
    const form = within(c).getByTestId('skill-form')
    expect(within(form).getByRole('button', { name: 'Repeat: Daily' })).toHaveAttribute('data-value', 'daily')
    expect(within(form).getByLabelText('Time')).toHaveValue('9:00 AM')
    expect(within(form).getByText(/Each run compares with what the last run found/)).toBeInTheDocument()
    const save = within(form).getByRole('button', { name: 'Save schedule' })
    expect(save).toBeDisabled()
    fireEvent.change(within(form).getByLabelText('Page to watch *'), { target: { value: 'https://competitor.example/pricing' } })
    typeIn(within(form).getByLabelText('Time'), '7:30')
    fireEvent.click(save)
    await waitFor(() => expect(calls('schedules.upsert')).toHaveLength(1))
    expect(calls('skills.save')[0]).toEqual({ libraryId: 'monitor-page', params: { url: 'https://competitor.example/pricing' } })
    expect(calls('schedules.upsert')[0]).toEqual({ schedule: { title: 'Watch a page and tell me what changed', prompt: '', skillId: 'skill_1', spec: { kind: 'daily', hour: 7, minute: 30 } } })
    expect(await screen.findByRole('status')).toHaveTextContent('Scheduled.')
  })

  it('a failed install shows why and never saves a schedule', async () => {
    handlers['skills.save'] = () => ({ ok: false, code: 'needs_params', message: 'Fill in: Page to watch.' })
    render(<SkillsGallery />)
    const c = await screen.findByTestId('skillcard-monitor-page')
    fireEvent.click(within(c).getByRole('button', { name: /^Schedule/ }))
    fireEvent.change(within(c).getByLabelText('Page to watch *'), { target: { value: 'x' } })
    fireEvent.click(within(c).getByRole('button', { name: 'Save schedule' }))
    expect(await within(c).findByRole('alert')).toHaveTextContent('Fill in: Page to watch.')
    expect(calls('schedules.upsert')).toHaveLength(0)
  })

  it('dev skills can be copied for Claude Code, with the prompt filled in', async () => {
    const writeText = vi.fn(async () => undefined)
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    render(<SkillsGallery />)
    const c = await screen.findByTestId('skillcard-staging-status')
    fireEvent.click(within(c).getByRole('button', { name: 'Copy for Claude Code' }))
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('Open the staging admin at https://staging.example.com/admin and check its status. Read only.'))
    expect(await screen.findByRole('status')).toHaveTextContent('Let other apps control Acira')
  })

  it('"My skills" shows what you saved with Save as skill', async () => {
    handlers['skills.list'] = (p) => (p?.library ? { ok: true, groups: GROUPS, cards: [card()] } : [{ id: 'k1', name: 'Order status', description: 'Look up my order', prompt: 'Check my order', taskRules: [], posture: 'ask_first', createdAt: 1 }])
    render(<SkillsGallery />)
    await screen.findByTestId('skillcard-summarize-article')
    fireEvent.click(screen.getByRole('tab', { name: 'My skills' }))
    expect(await screen.findByRole('list', { name: 'Skills' })).toHaveTextContent('Order status')
    expect(screen.queryByText(/A skill is a task you saved/)).toBeNull() // embedded: no second intro
  })

  it('says so when the gallery cannot load', async () => {
    handlers['skills.list'] = () => ({ ok: false, code: 'internal', message: 'x' })
    render(<SkillsGallery />)
    expect(await screen.findByRole('alert')).toHaveTextContent('not available')
  })
})

describe('new-chat empty state', () => {
  it('shows the featured ready-made tasks only, and starts one in THIS chat with one click after the details', async () => {
    handlers['skills.list'] = (p) => (p?.library ? { ok: true, groups: GROUPS, cards: [card(), FORM, MONITOR, DEV] } : [])
    handlers['skills.run'] = () => ({ ok: true, runId: 'r', chatId: 'chat-start' })
    render(<SkillsEmptyState chatId="chat-start" />)
    const list = await screen.findByRole('region', { name: 'Ready-made tasks' })
    // featured ones that exist in this gallery (summarize, monitor, form-fill); the dev skill is not featured
    const featured = FEATURED_IDS.filter((id) => ['summarize-article', 'monitor-page', 'form-fill'].includes(id))
    for (const id of featured) expect(within(list).getByTestId(`skillcard-${id}`)).toBeInTheDocument()
    expect(within(list).queryByTestId('skillcard-staging-status')).toBeNull()
    // compact: no Schedule buttons here
    expect(within(list).queryByRole('button', { name: /^Schedule/ })).toBeNull()
    const c = within(list).getByTestId('skillcard-summarize-article')
    fireEvent.click(within(c).getByRole('button', { name: 'Run' }))
    fireEvent.click(within(c).getByRole('button', { name: 'Run now' }))
    await waitFor(() => expect(calls('skills.run')).toHaveLength(1))
    expect(calls('skills.run')[0]).toEqual({ libraryId: 'summarize-article', params: { length: 'about 200 words' }, chatId: 'chat-start' })
  })

  it('"Edit in the message box" puts the rendered words in this chat’s draft instead of running', async () => {
    render(<SkillsEmptyState chatId="chat-start" />)
    const c = await screen.findByTestId('skillcard-summarize-article')
    fireEvent.click(within(c).getByRole('button', { name: 'Run' }))
    fireEvent.change(within(c).getByLabelText('Length'), { target: { value: 'three bullets' } })
    fireEvent.click(within(c).getByRole('button', { name: 'Edit in the message box' }))
    expect(appStore.get().prefs['chat-start']?.draft).toBe('Read the page I am on all the way through. Summarize it in three bullets.')
    expect(calls('skills.run')).toHaveLength(0)
  })

  it('"See all" opens Settings > Skills; nothing renders when there is no gallery', async () => {
    const { unmount } = render(<SkillsEmptyState chatId="chat-start" />)
    fireEvent.click(await screen.findByRole('button', { name: /See all 4 ready-made tasks/ }))
    // 98 D13: Settings is the browser's Settings › Acira page; "skills" is its Skills page. No sheet opens over the chat.
    expect(appStore.get()).toMatchObject({ view: 'chat', settingsSection: 'skills' })
    expect(invoke).toHaveBeenCalledWith('shell.expand', { openSettings: 'skills' })
    unmount()
    handlers['skills.list'] = () => ({ ok: false, code: 'x', message: 'x' })
    const { container } = render(<SkillsEmptyState chatId="chat-start" />)
    await waitFor(() => expect(calls('skills.list').length).toBeGreaterThan(1))
    expect(container).toBeEmptyDOMElement()
  })
})

describe('SkillRunForm and the feature registration', () => {
  it('can be used on its own by the "/" menu: Cancel closes without calling main', () => {
    const onClose = vi.fn()
    render(<SkillRunForm card={card()} mode="run" onClose={onClose} />)
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(onClose).toHaveBeenCalled()
    expect(invoke).not.toHaveBeenCalled()
    expect(screen.queryByRole('button', { name: 'Edit in the message box' })).toBeNull() // no chat to fill
  })

  it('registers the gallery as Settings > Skills, the Save as skill action and an emptyState slot', () => {
    const f = feature as any
    expect(f.settings.id).toBe('skills')
    expect(f.settings.Component).toBe(SkillsGallery)
    expect(f.emptyState).toBe(SkillsEmptyState)
    expect(f.resultActions).toHaveLength(1)
  })
})
