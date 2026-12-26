// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// Plan & usage hooks (P), the included Acira AI provider, over-limit notices with Upgrade, and C's rule-change card routing.
import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PermissionCard, ProfileRef, RunEvent } from '@contracts'
import { buildRegistry, setRegistryForTests, CANONICAL_SECTIONS } from '../app/registry'
import { ModelChip } from '../features/model/ModelChip'
import { ModelSection } from '../features/model/ModelSection'
import { providerName } from '../features/model/providerTemplates'
import { setIpcForTests } from '../ipc/client'
import type { ProviderInfo } from '../ipc/types'
import { appStore, defaultPrefs, loadProviders } from '../state/app'
import { ingestEvents, resetRunsForTests, runsStore } from '../state/runs'
import { RunBlock } from './RunBlock'
import { WorkLog } from './WorkLog'
import { planLimitOf, planLimitText } from './planNotice'

const HOME: ProfileRef = { profileId: 'p1', label: 'A', name: 'Personal', home: true }
const b = (seq: number) => ({ runId: 'r1', chatId: 'c1', seq, at: 1000 + seq })
const acira: ProviderInfo = { id: 'pa', kind: 'acira', model: 'acira-fast', hasKey: false }
const claude: ProviderInfo = { id: 'pc', kind: 'anthropic', model: 'claude-sonnet-4-5', hasKey: true, keyLast4: '3f9a' }
let invoke: ReturnType<typeof vi.fn>

beforeEach(() => {
  setRegistryForTests(buildRegistry({}))
  resetRunsForTests()
  invoke = vi.fn(async (name: string) => (name === 'providers.models' ? { models: ['acira-fast'] } : { ok: true }))
  setIpcForTests({ invoke: invoke as never })
  appStore.set(s => ({ ...s, providers: [], includedAiLost: undefined, settings: {}, view: 'chat', settingsSection: undefined }))
})
afterEach(() => { setRegistryForTests(undefined); setIpcForTests(undefined) })

describe('Plan & usage section', () => {
  it('sits right after Model in the canonical order', () => {
    const ids = CANONICAL_SECTIONS.map(s => s.id)
    expect(ids.slice(0, 3)).toEqual(['model', 'plan', 'rules'])
    expect(CANONICAL_SECTIONS.find(s => s.id === 'plan')!.title).toBe('Plan & usage')
    const Comp = () => null
    const reg = buildRegistry({ a: { feature: { settings: { id: 'rules', title: 'Rules', Component: Comp } } }, b: { feature: { settings: [{ id: 'plan', title: 'Plan & usage', Component: Comp }, { id: 'model', title: 'Model', Component: Comp }] } } })
    expect(reg.settings.map(s => s.id)).toEqual(['model', 'plan', 'rules'])
  })
})

describe('included Acira AI provider', () => {
  it('is named "Acira AI (included)", has no key field, Replace or Remove, and links to credits and plan', () => {
    expect(providerName('acira')).toBe('Acira AI (included)')
    appStore.set(s => ({ ...s, providers: [acira, claude] }))
    render(<ModelSection />)
    const rows = document.querySelectorAll('.ap-provider')
    const row = rows[0] as HTMLElement
    expect(row).toHaveTextContent('Acira AI (included)')
    expect(row).toHaveTextContent('Included with your plan')
    expect(row.querySelector('input[type="password"]')).toBeNull()
    // the included AI has no "..." menu (nothing to replace or remove); Claude's menu has Replace key and Remove
    expect(row.querySelector('button.ap-provider__more')).toBeNull()
    fireEvent.click(rows[1]!.querySelector('button.ap-provider__more') as HTMLElement)
    expect(screen.getAllByRole('menuitem').map(e => e.textContent)).toEqual(['Rename', 'Replace key', 'Remove'])
    expect(screen.getByTestId('included-ai')).toHaveTextContent('Page text and screenshots go to Acira Cloud')
    fireEvent.click(screen.getByRole('button', { name: 'Credits and plan' }))
    // 98 D13: Settings is the browser's Settings › Acira page; "plan" lives on its Model page. No sheet opens over the chat.
    expect(appStore.get()).toMatchObject({ view: 'chat', settingsSection: 'plan' })
    expect(invoke).toHaveBeenCalledWith('shell.expand', { openSettings: 'model', at: 'plan' }) // RULED 2026-12-23: PAY2, the plan is not the first section of its page, so the section goes along
  })

  it('the model picker offers the credits link while the included AI is selected', () => {
    appStore.set(s => ({ ...s, chatId: 'c1', providers: [acira, claude], prefs: { c1: { ...defaultPrefs(), providerId: 'pa' } }, settings: {} }))
    render(<ModelChip chatId="c1" />)
    fireEvent.click(screen.getByRole('button', { name: /^Model: Acira Auto$/ }))
    fireEvent.click(screen.getByTestId('credits-link'))
    expect(appStore.get().settingsSection).toBe('plan')
  })

  it('remembers that the included AI went away (credits out, signed out) and clears it when it is back', async () => {
    const lists: ProviderInfo[][] = [[acira, claude], [claude], [acira, claude]]
    setIpcForTests({ invoke: (async (name: string) => (name === 'providers.list' ? lists.shift() : undefined)) as never }) // loadProviders also asks `acp.status` (ACP-1)
    await loadProviders()
    expect(appStore.get().includedAiLost).toBeFalsy()
    await loadProviders()
    expect(appStore.get().includedAiLost).toBe(true)
    expect(appStore.get().providers.map(p => p.id)).toEqual(['pc']) // the composer falls back to the next provider
    await loadProviders()
    expect(appStore.get().includedAiLost).toBe(false)
  })
})

// RULED 2026-12-23: PAY2 spec 3.3: one place to buy. A limit says what each plan holds and leads to the plans card ("See plans"); nothing is sold inside a run
describe('over-limit notices with See plans', () => {
  it('recognizes the plan-limit templates and their limit', () => {
    expect(planLimitOf('notice.plan_limit', { limit: 'workers', max: 1 })).toBe('workers')
    expect(planLimitOf('notice.plan_limit', { limit: 'schedules' })).toBe('schedules')
    expect(planLimitOf('plan.over_limit', { limit: 'included_ai' })).toBe('included_ai')
    // the shared daily ceiling (free_tier_busy / included_ai_busy): "try later", not "your credits are gone"
    expect(planLimitOf('notice.plan_limit', { limit: 'ai_busy' })).toBe('ai_busy')
    expect(planLimitText('ai_busy')).toMatch(/busy.*later/i)
    expect(planLimitOf('notice.plan_limit', {})).toBe('other')
    expect(planLimitOf('notice.budget', { limit: 'max_steps' })).toBeUndefined()
  })

  it('a worker cap notice in the work log says what the plans hold and sells nothing', async () => {
    ingestEvents([{ ...b(1), type: 'run.state', state: 'running' }, { ...b(2), type: 'notice', level: 'info', tpl: 'notice.plan_limit', values: { limit: 'workers', max: 1 } }])
    render(<WorkLog run={runsStore.get().runs.r1!} />)
    const note = document.querySelector('[data-plan-limit="workers"]') as HTMLElement
    expect(note).toHaveTextContent('This task used one helper. Plus runs 2 at once, Pro 3.')
    expect(screen.queryByRole('button', { name: /Upgrade|See plans/ })).toBeNull()
    expect(invoke).not.toHaveBeenCalledWith('account.upgrade', expect.anything())
  })

  it('a schedule cap notice names the limits and carries See plans and the safety line; other notices carry no key', () => {
    ingestEvents([{ ...b(1), type: 'run.state', state: 'running' }, { ...b(2), type: 'notice', level: 'info', tpl: 'notice.plan_limit', values: { limit: 'schedules' } }, { ...b(3), type: 'notice', level: 'warn', tpl: 'notice.stuck', values: {} }])
    const { container } = render(<WorkLog run={runsStore.get().runs.r1!} />)
    expect(container.querySelector('[data-plan-limit="schedules"]')).toHaveTextContent('Free includes 3 scheduled tasks. Plus and Pro have no limit.')
    expect(container.querySelector('[data-plan-limit="schedules"]')).toHaveTextContent('Safety checks, approvals and rules are the same on every plan.')
    expect(screen.getAllByRole('button', { name: 'See plans' })).toHaveLength(1)
  })

  it('See plans opens Settings at the plan (a failed checkout is said there: account/checkout and launch tests)', async () => {
    ingestEvents([{ ...b(1), type: 'run.state', state: 'running' }, { ...b(2), type: 'notice', level: 'info', tpl: 'notice.plan_limit', values: { limit: 'schedules' } }])
    render(<WorkLog run={runsStore.get().runs.r1!} />)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'See plans' })) })
    expect(appStore.get().settingsSection).toBe('plans') // PLANS (24 Dec 2026): See plans opens the Plans page
    expect(invoke).not.toHaveBeenCalledWith('account.upgrade', expect.anything())
  })
})

describe("C’s rule-change card replaces the task permission card for target 'saved'", () => {
  const card = (cardId: string, target?: 'task' | 'saved'): PermissionCard => ({ cardId, runId: 'r1', revision: 1, sites: [], profiles: [], rows: [], hiddenDefaults: 0, state: 'draft', ...(target ? { target } : {}) } as PermissionCard)
  const RuleChange = ({ card: c, interactive }: { card: PermissionCard; interactive?: boolean }) => <div data-testid="rule-change" data-card={c.cardId} data-interactive={String(!!interactive)}><button type="button">Apply</button><button type="button">Edit</button><button type="button">Cancel</button></div>
  const load = (c: PermissionCard, state: 'awaiting_rules' | 'running' = 'running') => ingestEvents([{ ...b(1), type: 'run.state', state }, { ...b(2), type: 'card', card: c } as RunEvent])

  it('renders Apply / Edit / Cancel and no "Run task" when card.target is saved', () => {
    setRegistryForTests(buildRegistry({ rules: { feature: {}, RuleChangeCard: RuleChange } }))
    load(card('k-chat', 'saved'))
    render(<RunBlock runId="r1" />)
    expect(screen.getByTestId('rule-change')).toHaveAttribute('data-interactive', 'true')
    for (const name of ['Apply', 'Edit', 'Cancel']) expect(screen.getByRole('button', { name })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Run' })).toBeNull()
    expect(document.querySelector('[data-coach="permission-card"]')).toBeNull()
  })

  it('falls back to the rulechange_ id prefix, and keeps the task card for ordinary cards', () => {
    setRegistryForTests(buildRegistry({ rules: { feature: {}, RuleChangeCard: RuleChange } }))
    load(card('rulechange_9'))
    const first = render(<RunBlock runId="r1" />)
    expect(screen.getByTestId('rule-change')).toHaveAttribute('data-card', 'rulechange_9')
    first.unmount()
    resetRunsForTests()
    load(card('k-task', 'task'), 'awaiting_rules')
    render(<RunBlock runId="r1" />)
    expect(screen.queryByTestId('rule-change')).toBeNull()
    expect(screen.getByRole('button', { name: 'Run' })).toBeInTheDocument()
  })

  it('without C registered a rule-change card still renders as a card (nothing breaks)', () => {
    load(card('k-chat', 'saved'))
    expect(() => render(<RunBlock runId="r1" />)).not.toThrow()
  })

  it("the Rules chip count comes from C’s useRulesChipCount when registered", async () => {
    const { Dock } = await import('../chat/Dock')
    const calls: Array<[string, string | undefined]> = []
    setRegistryForTests(buildRegistry({ rules: { feature: {}, useRulesChipCount: (chatId: string, runId?: string) => { calls.push([chatId, runId]); return 7 } } }))
    appStore.set(s => ({ ...s, providers: [claude], prefs: {} }))
    render(<Dock chatId="c1" busy={false} stopping={false} noModel={false} submit={async () => undefined} retry={() => undefined} />)
    expect(screen.getByTestId('rules-button')).toHaveAccessibleName(/Rules · 7/)
    expect(calls[0]).toEqual(['c1', undefined])
  })
})
