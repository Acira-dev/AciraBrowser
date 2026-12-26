// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// R101 W-GAPS-B2 (journey GB-4): a task handed to the person because of a guard says so in the THREAD (one plain line, outside the work log's fold that closes when the run ends); a task
// that stopped because no model on this computer was left for pages that stay on it has its own card with the engine's sentence.
import { render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { RunEvent } from '@contracts'
import { runErrorView } from '../chat/ChatError'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { ingestEvents, resetRunsForTests, runsStore } from '../state/runs'
import { RunBlock } from './RunBlock'

const b = (seq: number) => ({ runId: 'r1', chatId: 'c1', seq, at: 1000 + seq * 1000 })
const signin = (seq: number, site = 'bank.example'): RunEvent => ({ ...b(seq), type: 'notice', level: 'warn', tpl: 'notice.signin_limit', values: { site } } as RunEvent)
const stop = (seq: number): RunEvent => ({ ...b(seq), type: 'notice', level: 'warn', tpl: 'notice.content_stop', values: { site: 'bank.example' } } as RunEvent)
const state = (seq: number, s: string): RunEvent => ({ ...b(seq), type: 'run.state', state: s } as RunEvent)

beforeEach(() => { resetRunsForTests(); setRegistryForTests(buildRegistry({})) })
afterEach(() => setRegistryForTests(undefined))

describe('the sign-in hand-over is a line of the thread', () => {
  it('while the task waits for the person AND after it ended (the fold is closed): the sentence is on screen once', () => {
    for (const final of ['running', 'done']) {
      resetRunsForTests()
      ingestEvents([state(1, 'running'), signin(2), ...(final === 'done' ? [state(3, 'done')] : [])])
      const { container, unmount } = render(<RunBlock runId="r1" />)
      expect(screen.getByTestId('task-stop-line').textContent).toBe('Sign-in to bank.example failed twice. I stopped so your account is not locked.')
      expect(container.textContent!.split('failed twice').length - 1).toBe(1) // never twice (the fold's own row is not drawn)
      unmount()
    }
  })

  it('a second failed sign-in on another site is a second line; the same site twice reads once', () => {
    ingestEvents([state(1, 'running'), signin(2), signin(3), signin(4, 'mail.example'), state(5, 'done')])
    render(<RunBlock runId="r1" />)
    expect(screen.getByTestId('task-stop-line').querySelectorAll('p')).toHaveLength(2)
  })

  it('a site whose pages stayed on this computer is said in the thread too, after the run ended (journey GB-5)', () => {
    ingestEvents([state(1, 'running'), { ...b(2), type: 'notice', level: 'info', tpl: 'notice.content_local', values: { site: 'bank.example', model: 'anthropic/claude-sonnet-5-5', why: 'not_now' } } as RunEvent, state(3, 'done')])
    const { container } = render(<RunBlock runId="r1" />)
    expect(screen.getByTestId('task-stop-line').textContent).toMatch(/^Pages from bank\.example stayed on this computer\./)
    expect(container.textContent!.split('stayed on this computer').length - 1).toBe(1)
  })

  // SHOP1: a site that refuses the task is ONE plain line of the thread (the site and why, nothing the page said), after the run ended too
  it('a site that refuses the task is said once in the thread, by why: its own page was not allowed, its answer was a refusal, its check was not done', () => {
    const refusing = (seq: number, why: string, extra: Record<string, unknown> = {}, site = 'shop.example'): RunEvent => ({ ...b(seq), type: 'notice', level: 'warn', tpl: 'notice.site_refusing', values: { site, why, ...extra } } as RunEvent)
    ingestEvents([state(1, 'running'), refusing(2, 'status', { button: true }), refusing(3, 'status', { button: true })])
    const { container, unmount } = render(<RunBlock runId="r1" />)
    // at most two short sentences, the action last, under the very name the take-over bar shows
    expect(screen.getByTestId('task-stop-line').textContent).toBe('shop.example isn’t letting the agent in, so it continues with other sources. To include it, open shop.example, do its check yourself and press “Give back to agent” in the bar on that page.')
    expect(container.textContent!.split('letting the agent in').length - 1).toBe(1)
    unmount()
    resetRunsForTests()
    // the button is promised only where it is really there: no bar (a person who declined, a tab that is gone) is the plain line
    ingestEvents([state(1, 'running'), refusing(2, 'status'), state(3, 'done')])
    const plain = render(<RunBlock runId="r1" />)
    // SHOP6: after the end the line is in the past, with the person's way to the site (the two sentences, then "Open <site>")
    expect(screen.getByTestId('task-stop-line').textContent).toBe('shop.example didn’t let the agent in.Open shop.example')
    plain.unmount()
    resetRunsForTests()
    // a refusal that stood after the person's own Hand back: the line that promised the button is spent, only the later one stays
    ingestEvents([state(1, 'running'), refusing(2, 'status', { button: true }), refusing(3, 'status', { again: true }), state(4, 'done')])
    const again = render(<RunBlock runId="r1" />)
    expect(screen.getByTestId('task-stop-line').textContent).toBe('shop.example didn’t let the agent in.Open shop.example')
    expect(screen.getByTestId('task-stop-line').textContent).not.toContain('Hand back')
    again.unmount()
    resetRunsForTests()
    ingestEvents([state(1, 'running'), refusing(2, 'hop_denied'), state(3, 'done')])
    const hop = render(<RunBlock runId="r1" />)
    expect(screen.getByTestId('task-stop-line').textContent).toBe('shop.example sent the agent to a page that wasn’t allowed, so it continues without shop.example.')
    hop.unmount()
    resetRunsForTests()
    ingestEvents([state(1, 'running'), refusing(2, 'check', { button: true })])
    const live = render(<RunBlock runId="r1" />)
    expect(screen.getByTestId('task-stop-line').textContent).toBe('shop.example wants a check that only you can do, so the agent continues with other sources. To include it, open shop.example, do the check and press “Give back to agent” in the bar on that page.')
    live.unmount()
    resetRunsForTests()
    // the task is over: the bar is gone with it, so the line no longer promises the button: it is in the past and says what the person can do (SHOP6)
    ingestEvents([state(1, 'running'), refusing(2, 'check', { button: true }), state(3, 'done')])
    render(<RunBlock runId="r1" />)
    expect(screen.getByTestId('task-stop-line').textContent).toBe('shop.example didn’t let the agent in. You can open it and pass the check yourself.Open shop.example')
  })

  it('an ordinary run draws no such line', () => {
    ingestEvents([state(1, 'running'), state(2, 'done')])
    const { container } = render(<RunBlock runId="r1" />)
    expect(container.querySelector('[data-testid=task-stop-line]')).toBeNull()
  })
})

describe("a step the organisation's own rules blocked is said in the thread (ENT3)", () => {
  const HOME = { profileId: 'p1', label: 'A', name: 'Personal', home: true }
  const blockedStep = (seq: number, ruleIds: string[]): RunEvent => ({ ...b(seq), type: 'step', step: { workerId: 'w0', tool: 'act', kind: 'navigate', profile: HOME, summary: 'Went to forbidden.example', delivery: 'not_sent', verdict: 'block', decidedBy: 'rule', ruleIds } } as unknown as RunEvent)
  it('one plain line, once, whatever rule of the organisation it was (a site, a kind of action, a limit)', () => {
    ingestEvents([state(1, 'running'), blockedStep(2, ['managed.site_block']), blockedStep(3, ['managed.limit.sitesPerTask']), state(4, 'done')])
    const { container } = render(<RunBlock runId="r1" />)
    expect(screen.getByTestId('task-stop-line').textContent).toBe("Blocked by your organization’s rules.")
    expect(container.textContent!.split("Blocked by your organization’s rules").length - 1).toBe(1)
  })
  it('a block by the built-in rules, or an organisation rule that only asked, is not that line', () => {
    ingestEvents([state(1, 'running'), blockedStep(2, ['floor.payment_entry']), state(3, 'done')])
    const { container } = render(<RunBlock runId="r1" />)
    expect(container.querySelector('[data-testid=task-stop-line]')).toBeNull()
  })
})

describe('the first refused browser prompt of a task is a line of the thread (journey GAPC-I1)', () => {
  const prompt = (seq: number, tpl: string, first: boolean): RunEvent => ({ ...b(seq), type: 'notice', level: 'info', tpl, values: { site: 'login.example', first } } as RunEvent)
  it('the passkey sentence is in the thread once after the run ended; the later print / payment prompts stay out of it', () => {
    ingestEvents([state(1, 'running'), prompt(2, 'notice.prompt_passkey', true), prompt(3, 'notice.prompt_print', false), prompt(4, 'notice.prompt_payment', false), state(5, 'done')])
    const { container } = render(<RunBlock runId="r1" />)
    expect(screen.getByTestId('task-stop-line').textContent).toBe('login.example asked for a passkey. The agent did not answer it; you can do that step yourself.')
    expect(container.textContent!.split('asked for a passkey').length - 1).toBe(1) // never twice (the fold's row is not drawn)
    expect(container.textContent).not.toMatch(/print/i)
  })
})

describe('a task that stopped because no model on this computer was left', () => {
  it('its card carries the engine\'s own sentence, not "Something went wrong" or a provider error', () => {
    ingestEvents([state(1, 'running'), stop(2), state(3, 'error')])
    const view = runErrorView(runsStore.get().runs.r1!)
    expect(view.title).toBe('Stopped to keep pages on this computer')
    expect(view.text).toBe('The model stopped working, and this task holds pages that stay on this computer. I stopped instead of handing them to a model that is not on it.')
    expect(view.actions.map(a => a.id)).toEqual(['retry', 'change_model'])
  })
})

describe('a chat that holds pages that stay on this computer was continued with a model that is not on it (R101 SEC-L1)', () => {
  it('its card says so in the engine own words, with the model named, and Continue / Change model', () => {
    ingestEvents([state(1, 'running'), { ...b(2), type: 'notice', level: 'warn', tpl: 'notice.content_stop', values: { site: 'bank.example', why: 'held', model: 'anthropic/claude-sonnet-5-5' } } as RunEvent, state(3, 'error')])
    const view = runErrorView(runsStore.get().runs.r1!)
    expect(view.title).toBe('Stopped to keep pages on this computer')
    expect(view.text).toMatch(/^This chat holds pages that stay on this computer, and .+ is not a model that runs on it\. I stopped here instead of handing them over\./)
    expect(view.text).not.toContain('The model stopped working')
    expect(view.actions.map(a => a.id)).toEqual(['retry', 'change_model'])
  })
})
