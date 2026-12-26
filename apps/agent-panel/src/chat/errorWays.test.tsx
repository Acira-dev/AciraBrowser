// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// Agent interface pass (area chat, 3 Dec 2026): the way forward on an error card must not depend on the language the words are in.
import { act, fireEvent, render, screen } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { setLocale } from '@browser/i18n'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { setIpcForTests } from '../ipc/client'
import { appStore } from '../state/app'
import { describeError, ChatError } from './ChatError'

const UNFINISHED = 'The model kept stopping before finishing the task (it said what it would do next, then did not do it). Nothing more was done. Press Resume to let it continue, or switch to another model in Settings.'

beforeEach(() => {
  setRegistryForTests(buildRegistry({}))
  setIpcForTests({ invoke: (async () => undefined) as never })
  appStore.set(s => ({ ...s, chatId: 'c1', providers: [{ id: 'p1', kind: 'anthropic', model: 'claude-sonnet-5-5', hasKey: true, keyLast4: '3f9a' } as never], providersLoaded: true, prefs: {}, settings: { defaultProviderId: 'p1' } }))
})
afterEach(async () => { setIpcForTests(undefined); setRegistryForTests(undefined); await setLocale('en') })

describe('Resume on "Acira didn’t finish" carries on in every language (C10)', () => {
  it.each(['en', 'de', 'ja', 'ar'] as const)('%s: the main button is the resume action, whatever its label says', async lang => {
    await setLocale(lang)
    const view = describeError(UNFINISHED)
    expect(view.actions[0]).toMatchObject({ id: 'resume', primary: true })
  })

  it.each(['en', 'de', 'ja', 'ar'] as const)('%s: pressing it sends the continue request, not the same message again', async lang => {
    await setLocale(lang)
    const onRetry = vi.fn(), onContinue = vi.fn()
    render(<ChatError error={new Error(UNFINISHED)} onRetry={onRetry} onContinue={onContinue} />)
    fireEvent.click(document.querySelector('button[data-kind="main"]')!) // the main key is the one that carries on
    expect(onContinue).toHaveBeenCalledTimes(1)
    expect(onRetry).not.toHaveBeenCalled()
  })
})

const ALL = ['en', 'de', 'fr', 'es', 'it', 'pt-BR', 'ru', 'tr', 'ja', 'ko', 'zh-CN', 'ar', 'hi'] as const
describe('card titles that carry the model’s name are in the person’s language (C05)', () => {
  it.each(ALL.filter(l => l !== 'en'))('%s: "isn’t responding" and "couldn’t finish" are not English', async lang => {
    await setLocale(lang)
    const timeout = describeError("the model isn't responding", 'Claude')
    expect(timeout.kind).toBe('timeout')
    expect(timeout.title).not.toMatch(/isn.t responding/)
    expect(timeout.title).toContain('Claude')
  })
  it('English keeps its own words', async () => {
    await setLocale('en')
    expect(describeError("the model isn't responding", 'Claude').title).toBe('Claude isn’t responding')
  })
})

describe('the rate-limit countdown reads in the person’s language, one sentence (C06)', () => {
  it.each(ALL.filter(l => l !== 'en'))('%s: the waiting button has no English fragment', async lang => {
    await setLocale(lang)
    render(<ChatError error={new Error('429 rate limit exceeded')} onRetry={() => undefined} />)
    const button = screen.getAllByRole('button').find(b => (b as HTMLButtonElement).disabled)!
    expect(button).toBeTruthy()
    expect(button.textContent).not.toMatch(/Try again/)
    expect(button.textContent).toMatch(/\d/)
  })
  it('English: "Try again in 60 s"', async () => {
    await setLocale('en')
    render(<ChatError error={new Error('429 rate limit exceeded')} onRetry={() => undefined} />)
    expect(screen.getByRole('button', { name: 'Try again in 60 s' })).toBeDisabled()
  })
})

// A2-11 (the design audit of 25 Dec): the key said 54 s; after a visit to another chat it said 59 s again, minutes after the error, because the wait was counted from the moment the card was drawn.
// "Change model" beside it was 32 high with 10 px corners and 500 words, the key 36, 12 and 600. And while it counts, the key's words were the half ink of a key that is off: 3.03:1 in Light.
describe('"Try again in ..." (A2-11)', () => {
  const LIMIT = new Error('429 rate limit exceeded'), AT = 1_700_000_000_000
  const card = () => render(<ChatError error={LIMIT} onRetry={() => undefined} errorAt={AT} />)
  afterEach(() => { vi.useRealTimers() })
  it('counts from the moment of the error: drawn again 20 s later it has 20 s less to go, it goes on counting, and after the wait Try again is there at once', async () => {
    await setLocale('en')
    vi.useFakeTimers({ now: AT })
    const first = card()
    expect(screen.getByRole('button', { name: 'Try again in 60 s' })).toBeDisabled()
    first.unmount() // the person opens another chat
    vi.setSystemTime(AT + 20_000)
    const back = card()
    expect(screen.getByRole('button', { name: 'Try again in 40 s' })).toBeDisabled()
    act(() => { vi.advanceTimersByTime(1000) }); act(() => { vi.advanceTimersByTime(1000) }); act(() => { vi.advanceTimersByTime(1000) })
    expect(screen.getByRole('button', { name: 'Try again in 37 s' })).toBeDisabled()
    back.unmount()
    vi.setSystemTime(AT + 180_000) // minutes later
    card()
    expect(screen.getByRole('button', { name: 'Try again' })).toBeEnabled()
  })
  it('a card that does not know when its error came counts from when it is drawn, as before; a time ahead of the clock never makes the wait longer than it is', async () => {
    await setLocale('en')
    vi.useFakeTimers({ now: AT })
    const plain = render(<ChatError error={LIMIT} onRetry={() => undefined} />)
    expect(screen.getByRole('button', { name: 'Try again in 60 s' })).toBeDisabled()
    plain.unmount()
    render(<ChatError error={LIMIT} onRetry={() => undefined} errorAt={AT + 30_000} />)
    expect(screen.getByRole('button', { name: 'Try again in 60 s' })).toBeDisabled()
  })
  it('the two keys are one kind: "Change model" has the height, the room, the corners and the weight of the key beside it', () => {
    const bare = (file: string): string => readFileSync(join(__dirname, file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    const key = /\n\.au-key \{([^}]*)\}/.exec(bare('../../../../src/features/agent-ui/parts.css'))?.[1] ?? '', chip = /#root\.app \.ac \.ap-btn\[data-model-chip\] \{([^}]*)\}/.exec(bare('../approvals/askCard.css'))?.[1] ?? ''
    const said = (rule: string, name: string): string => new RegExp(`(?:^|[;\\s])${name}: ([^;]+);`).exec(rule)?.[1] ?? `no ${name}`
    for (const name of ['min-height', 'padding', 'border-radius', 'font']) expect(said(chip, name), name).toBe(said(key, name))
    expect(said(key, 'min-height')).toBe('36px')
  })
  it('while it counts its words are the quiet ink (4.5:1 and more), not the half ink of a key that is off', () => {
    expect(readFileSync(join(__dirname, '..', 'ui', 'look.css'), 'utf8')).toContain('.app .ap-error .au-key.au-key:disabled { color: var(--au-2); }')
  })
})

describe('a task an outside agent wrote cannot be sent again, and the card says so in the person’s language (C04)', () => {
  it.each(ALL)('%s: no Try again (it can only fail the same way), plain words', async lang => {
    await setLocale(lang)
    const v = describeError('outside_agent')
    expect(v.actions).toHaveLength(0)
    expect(v.canRetry).toBe(false)
    if (lang !== 'en') { expect(v.text).not.toMatch(/outside agent/i); expect(v.title).not.toMatch(/sent again/i) }
  })
  it('the resend path refuses with the code, not an English sentence', async () => {
    const { IpcChatTransport } = await import('./transport')
    const transport = new IpcChatTransport({ ipc: { invoke: vi.fn() } as never, router: {} as never, getSendContext: () => ({}) as never } as never)
    const outside = [{ id: 'u1', role: 'user', metadata: { aciraUntrustedSource: 'external_agent' }, parts: [{ type: 'text', text: 'x' }] }]
    await expect(transport.sendMessages({ chatId: 'c1', messages: outside, abortSignal: undefined, trigger: 'regenerate-message' } as never)).rejects.toThrow(/^outside_agent$/)
  })
})

// the core's own refusals (agent-core providers/failure-decisions.ts), as the panel receives them. The panel never imports agent-core at run time (ipc/channels.test.ts), so the sentences are copied here
const DECISION_BY_REASON: Record<string, { code: string; title: string; message: string; retryable: boolean }> = {
  auth: { code: 'auth_failed', title: 'Authentication failed', message: 'The provider rejected your credentials. Check your API key in AI settings.', retryable: false },
  billing: { code: 'rate_limited', title: 'Out of credit', message: 'The model provider says your credit or plan limit is used up. Switch to another model, or try again later.', retryable: false },
  rate_limit: { code: 'rate_limited', title: 'Rate limited', message: 'The provider is rate limiting requests. Wait a moment and try again.', retryable: true },
  upstream_rate_limit: { code: 'rate_limited', title: 'Rate limited', message: 'The model behind your provider is rate limiting requests. Wait a moment and try again.', retryable: true },
  upstream_blocked: { code: 'connection_failed', title: 'Blocked on the way', message: 'A security service in front of the model provider refused the request. This is not a problem with your key.', retryable: false },
  overloaded: { code: 'provider_unavailable', title: 'Provider unavailable', message: 'The model provider is busy or unavailable. This is usually temporary.', retryable: true },
  server_error: { code: 'provider_unavailable', title: 'Provider unavailable', message: 'The model provider returned a server error. This is usually temporary.', retryable: true },
  timeout: { code: 'connection_failed', title: 'Connection failed', message: 'Could not reach the model provider. Check your network connection and any local provider URL.', retryable: true },
  ssl_cert_verification: { code: 'connection_failed', title: 'Connection not trusted', message: "The provider's security certificate could not be verified, so nothing was sent. Check the provider address and any network filter.", retryable: false },
  context_overflow: { code: 'context_length', title: 'Conversation too long', message: 'This conversation exceeded the model context window. Start a new chat or pick a model with a larger window.', retryable: false },
  payload_too_large: { code: 'context_length', title: 'Conversation too long', message: 'This conversation exceeded the model context window. Start a new chat or pick a model with a larger window.', retryable: false },
  long_context_tier: { code: 'context_length', title: 'Conversation too long', message: 'This conversation exceeded the model context window. Start a new chat or pick a model with a larger window.', retryable: false },
  image_too_large: { code: 'unknown', title: 'Picture too large', message: 'The model provider refused a picture because it is too large. Try again with a smaller page or another model.', retryable: false },
  image_corrupt: { code: 'unknown', title: 'Picture not readable', message: 'The model provider could not read a picture it was sent. Try again, or pick another model.', retryable: false },
  multimodal_tool_content_unsupported: { code: 'unknown', title: 'Not supported by this model', message: 'This model cannot take pictures inside tool results. Pick a model that can see pictures.', retryable: false },
  model_not_found: { code: 'provider_config', title: 'Model not available', message: 'This model is not available from the provider. Pick another model in AI settings.', retryable: false },
  model_entitlement: { code: 'provider_config', title: 'Model not available', message: 'Your account cannot use this model. Pick another model in AI settings.', retryable: false },
  provider_policy_blocked: { code: 'provider_config', title: 'Blocked by account settings', message: "The provider's account settings rule out every endpoint for this model. Change that setting at the provider, or pick another model.", retryable: false },
  data_policy_denied: { code: 'content_filter', title: 'Blocked by a data policy', message: 'The provider refused to process this content under its data policy.', retryable: false },
  content_policy_blocked: { code: 'content_filter', title: 'Content was rejected', message: 'The provider rejected the content being sent or generated. Try rephrasing and send it again.', retryable: false },
  guardrail_blocked: { code: 'content_filter', title: 'Content was rejected', message: "The provider's safety guard refused this request. That is an account setting at the provider, not a problem with your key.", retryable: false },
  format_error: { code: 'unknown', title: 'Request refused', message: 'The model provider did not accept the request.', retryable: false },
  role_alternation: { code: 'unknown', title: 'Request refused', message: 'This model needs the messages to alternate between you and the assistant, and it refused the request.', retryable: false },
  invalid_encrypted_content: { code: 'unknown', title: 'Earlier reasoning refused', message: 'The model refused the earlier reasoning steps of this conversation. Start a new chat or pick another model.', retryable: false },
  thinking_signature: { code: 'unknown', title: 'Earlier reasoning refused', message: 'The model refused the earlier reasoning steps of this conversation. Start a new chat or pick another model.', retryable: false },
  reasoning_mandatory: { code: 'unknown', title: 'Thinking setting refused', message: 'This model does not accept the thinking level that was chosen. Pick another level in the model menu.', retryable: false },
  oauth_long_context_beta_forbidden: { code: 'unknown', title: 'Request refused', message: 'The model provider did not accept the request.', retryable: false },
  grammar_pattern: { code: 'unknown', title: 'Request refused', message: "This model's server could not read the tool descriptions and refused the request.", retryable: false },
  unknown: { code: 'unknown', title: 'Something went wrong', message: 'The model request failed.', retryable: true },
}
const sentenceOf = (reason: keyof typeof DECISION_BY_REASON): string => { const d = DECISION_BY_REASON[reason]; return JSON.stringify({ error: { code: d.code, title: d.title, message: d.message, retryable: d.retryable } }) }

describe('a refusal that is not about the content does not read as "declined, try rewording" (C02)', () => {
  const NOT_CONTENT = ['format_error', 'role_alternation', 'invalid_encrypted_content', 'thinking_signature', 'reasoning_mandatory', 'oauth_long_context_beta_forbidden', 'grammar_pattern', 'image_too_large'] as const
  it.each(NOT_CONTENT)('%s: not the content-refusal card', reason => {
    const v = describeError(sentenceOf(reason), 'Claude')
    expect(v.kind).not.toBe('filtered')
    expect(v.text).not.toMatch(/rewording/i)
  })
  it('an earlier-reasoning refusal says to start a new chat, and that is the main button', () => {
    const v = describeError(sentenceOf('thinking_signature'))
    expect(v.actions[0]).toMatchObject({ id: 'new_chat', primary: true })
  })
  it('a refused thinking level says to pick another level, and the main button is Change model', () => {
    const v = describeError(sentenceOf('reasoning_mandatory'))
    expect(v.actions[0]).toMatchObject({ id: 'change_model', primary: true })
  })
  it('a picture that is too large says to try a smaller page', async () => {
    await setLocale('en')
    expect(describeError(sentenceOf('image_too_large')).text).toMatch(/smaller page/)
  })
  it('a real content refusal still reads as one', () => {
    expect(describeError(sentenceOf('content_policy_blocked')).kind).toBe('filtered')
    expect(describeError(sentenceOf('guardrail_blocked')).kind).toBe('filtered')
  })
  it.each(ALL.filter(l => l !== 'en'))('%s: the new cards are not English', async lang => {
    await setLocale(lang)
    for (const reason of ['thinking_signature', 'reasoning_mandatory', 'image_too_large', 'format_error'] as const) {
      const v = describeError(sentenceOf(reason))
      expect(v.title + ' ' + v.text, reason).not.toMatch(/\b(the model|your account|try again|switch model|pick another)\b/i)
    }
  })
})

describe('a model the account cannot use (and the other plain core refusals) says what to do, in the person’s language, and its main button can work (C03)', () => {
  const CHANGE_MAIN = ['model_not_found', 'model_entitlement', 'provider_policy_blocked', 'multimodal_tool_content_unsupported', 'ssl_cert_verification', 'upstream_blocked'] as const
  const TRY_MAIN = ['image_corrupt', 'unknown'] as const
  it.each(CHANGE_MAIN)('%s: Change model is the main button (Try again cannot cure it)', reason => {
    const v = describeError(sentenceOf(reason), 'Claude')
    expect(v.actions[0]).toMatchObject({ id: 'change_model', primary: true })
    expect(v.actions.some(a => a.id === 'retry')).toBe(false)
  })
  it.each(TRY_MAIN)('%s: Try again, then Change model', reason => {
    expect(describeError(sentenceOf(reason), 'Claude').actions.map(a => a.id)).toEqual(['retry', 'change_model'])
  })
  it('a blocked connection or certificate is not "check that it is running"', () => {
    for (const reason of ['ssl_cert_verification', 'upstream_blocked'] as const) expect(describeError(sentenceOf(reason), 'Claude').text).not.toMatch(/running/i)
  })
  it.each(ALL.filter(l => l !== 'en'))('%s: none of these cards is English', async lang => {
    await setLocale(lang)
    for (const reason of [...CHANGE_MAIN, ...TRY_MAIN] as const) {
      const v = describeError(sentenceOf(reason), 'Claude')
      expect(v.title + ' ' + v.text, reason).not.toMatch(/\b(the model|your account|the service|try again|switch model|pick another|nothing was sent)\b/i)
    }
  })
})

describe('network gone: the advice fits a model on the internet (C07)', () => {
  it('names the internet connection, not only "that it is running"', async () => {
    await setLocale('en')
    const v = describeError(sentenceOf('timeout'), 'Claude')
    expect(v.kind).toBe('unreachable')
    expect(v.text).toMatch(/internet connection/i)
  })
  it.each(ALL.filter(l => l !== 'en'))('%s: translated', async lang => {
    await setLocale('en'); const english = describeError('the model provider could not be reached', 'Claude').text
    await setLocale(lang)
    expect(describeError('the model provider could not be reached', 'Claude').text).not.toBe(english)
  })
})

describe('a plan limit is said in the person’s language, with the wait in their units (C09)', () => {
  const plan = 'Your ChatGPT plan’s usage limit is reached. It resets in about 3 hr 12 min. You can switch to another model in Settings > Model.'
  it('English: the wait in words, then what to do', async () => {
    await setLocale('en')
    const v = describeError(plan)
    expect(v.kind).toBe('plan')
    expect(v.text).toMatch(/about 3 hours?,? 12 minutes?/i)
    expect(v.text).toMatch(/switch to another model/)
    expect(v.text).not.toMatch(/Settings > Model|\bhr\b/)
  })
  it('the envelope’s own wait is used when the sentence has none', async () => {
    await setLocale('en')
    const v = describeError(JSON.stringify({ error: { code: 'rate_limited', title: 'Plan limit reached', message: 'Your ChatGPT plan’s limit is reached.', retryable: false, retryAfterSeconds: 7200 } }))
    expect(v.text).toMatch(/about 2 hours/)
  })
  it('no wait named: no invented time', async () => {
    await setLocale('en')
    expect(describeError('Your ChatGPT plan’s limit is reached.').text).not.toMatch(/\d/)
  })
  it.each(ALL.filter(l => l !== 'en'))('%s: nothing of the provider’s English is left', async lang => {
    await setLocale(lang)
    const v = describeError(plan)
    expect(v.text).not.toMatch(/resets|plan’s|Settings|switch to/i)
    expect(v.text).toMatch(/\d/)
  })
})

describe('two sentences on a card are two sentences (C11)', () => {
  it('the core’s reason without a full stop gets one before what was and was not changed', async () => {
    const { ingestEvents, resetRunsForTests, runsStore } = await import('../state/runs')
    const { runErrorView } = await import('./ChatError')
    await setLocale('en')
    resetRunsForTests()
    ingestEvents([{ runId: 'r9', chatId: 'c1', seq: 1, at: 1000, type: 'run.state', state: 'running' }, { runId: 'r9', chatId: 'c1', seq: 2, at: 2000, type: 'run.state', state: 'error', reason: 'Acira could not open that page' }] as never)
    const v = runErrorView(runsStore.get().runs.r9!)
    expect(v.text).not.toMatch(/page Nothing/)
    expect(v.text).toMatch(/page\. Nothing/)
  })
})

describe('the "press Resume" sentence is not passed through in English (C10)', () => {
  it.each(ALL.filter(l => l !== 'en'))('%s: the card’s words are the language’s', async lang => {
    await setLocale(lang)
    const v = describeError(UNFINISHED)
    expect(v.text).not.toMatch(/Press Resume|The model kept stopping|switch to another model in Settings/)
  })
})

describe('a failure never shows a code or a developer sentence (C19)', () => {
  const GENERIC = /could not get past|did not get past/i
  it.each([
    ['TypeError: Cannot read properties of undefined (reading \'x\')'],
    ['Error: An error occurred.'],
    ['ReferenceError: foo is not defined'],
    ['invalid_args: Which message?'],
    ['not_available: testing the search provider is not available here'],
  ])('%s -> the plain "hit a problem" card', async raw => {
    await setLocale('en')
    const v = describeError(raw)
    expect(v.text).toMatch(GENERIC)
    expect(v.text).not.toMatch(/TypeError|ReferenceError|invalid_args|not_available|Cannot read/)
  })
  it('a chat deleted somewhere else says so and offers a new chat', async () => {
    await setLocale('en')
    const v = describeError('not_found: That chat does not exist.')
    expect(v.title).toBe('This chat is gone')
    expect(v.actions[0]).toMatchObject({ id: 'new_chat', primary: true })
    expect(v.actions.some(a => a.id === 'retry')).toBe(false)
  })
  it('a read-only imported chat says so and offers a new chat', async () => {
    await setLocale('en')
    const v = describeError('read_only: This chat was imported from another app and is read-only. Start a new chat to ask Acira.')
    expect(v.title).toBe('This chat is read-only')
    expect(v.actions[0]).toMatchObject({ id: 'new_chat', primary: true })
  })
  it.each(ALL.filter(l => l !== 'en'))('%s: translated', async lang => {
    await setLocale(lang)
    const v = describeError('not_found: That chat does not exist.')
    expect(v.title + v.text).not.toMatch(/This chat is gone|deleted somewhere/)
  })
})

describe('no status code in a sentence for a person (C08)', () => {
  it('a 503 reads as a problem on the service’s side, without the number', async () => {
    await setLocale('en')
    const v = describeError(JSON.stringify({ error: { code: 'provider_unavailable', title: 'Provider unavailable', message: 'The model provider returned a server error. This is usually temporary.', statusCode: 503 } }), 'Claude')
    expect(v.kind).toBe('server')
    expect(v.text).not.toMatch(/\d{3}/)
    expect(v.text).not.toMatch(/\(\s*\)/)
  })
})

// Round 3 (real built app, stand-in AI forced each failure): what the core and the model service really send
describe('failures forced in the built app read as plain sentences with a way forward (C23 to C26)', () => {
  const EN_TITLE = 'Something went wrong'
  it.each(ALL)('%s: a connection that breaks in the middle of the answer is a connection card, not the engine’s sentence', async lang => {
    await setLocale(lang)
    const v = describeError('Failed to process successful response')
    expect(v.kind).toBe('unreachable')
    expect(v.text).not.toMatch(/Failed to process/)
    expect(v.actions.map(a => a.id)).toContain('retry')
    if (lang !== 'en') expect(v.title).not.toBe('The connection dropped')
  })
  it.each(ALL)('%s: "the model does not exist or you have no access" offers Change model, never Try again', async lang => {
    await setLocale(lang)
    const v = describeError('The model `qa-model` does not exist or you do not have access to it.')
    expect(v.actions[0]).toMatchObject({ id: 'change_model', primary: true })
    expect(v.actions.map(a => a.id)).not.toContain('retry')
    expect(v.text).not.toMatch(/`|qa-model/)
  })
  it('a provider’s developer sentence (field names, brackets, backticks) is not printed on the card', () => {
    const v = describeError('Invalid request: messages[3].content must be a string, `thinking` is not accepted')
    expect(v.title).toBe(EN_TITLE)
    expect(v.text).not.toMatch(/messages\[3\]|`thinking`/)
    expect(v.text).toMatch(/hit a problem/i)
  })
  it('a content rejection says the model declined, not "something went wrong"', () => {
    const v = describeError('The provider rejected the content being sent or generated. Try rephrasing and send it again.')
    expect(v.kind).toBe('filtered')
  })
})

// FIX14 (item 5 of the real-app tester's E2E3 report), RULED 10 Dec 2026 by the team: a task that could not START because Acira's own safety server is away says only what is true for everyone (it did not start),
// and does not offer "Change model" for a problem of the server.
describe('the card for a task that could not start because the safety server is away (FIX14)', () => {
  const NEW = "Acira's safety server can't be reached, so this task did not start. Wait for the connection."
  const NOT_READY = "Acira's safety server isn't ready, so the task did not start." // FIX15: the start refused while the server is down or its certificate is revoked (guard_unavailable)
  const OLD = "Acira's safety server can't be reached, and the few tasks that may start without it have started. Wait for the connection."
  it.each([['the core\'s sentence', NEW], ['the sentence of a run stored before this fix', OLD], ['the sentence of a start refused while the server is not ready (FIX15)', NOT_READY]])('%s: no claim that a task "has started", and the only way forward is Try again', (_n, sentence) => {
    const v = describeError(sentence)
    expect(v.kind).toBe('unreachable')
    expect(v.title).toBe("Acira’s safety server can’t be reached")
    expect(v.text).toBe('This task did not start. Acira keeps trying to reconnect; try again in a moment.')
    expect(v.text).not.toMatch(/have started|few tasks/i)
    expect(v.actions.map(a => a.id)).toEqual(['retry'])
    expect(v.modelProblem).toBe(false)
  })
  it('the same card, rendered: Try again, and no Change model', () => {
    render(<ChatError error={new Error(NEW)} onRetry={vi.fn()} />)
    expect(screen.getByRole('button', { name: /try again/i })).toBeTruthy()
    expect(screen.queryByText(/change model/i)).toBeNull()
  })
  it.each(ALL.filter(l => l !== 'en'))('%s: the card is in the person\'s language, not the core\'s English', async lang => {
    await setLocale(lang)
    const v = describeError(NEW)
    expect(v.title).not.toBe("Acira’s safety server can’t be reached")
    expect(v.text).not.toMatch(/did not start/)
  })
  it('a model problem keeps its own cards: an unreachable AI service still offers Change model', () => {
    const v = describeError('fetch failed')
    expect(v.actions.map(a => a.id)).toContain('change_model')
  })
})
