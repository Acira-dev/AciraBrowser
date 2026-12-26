// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// The design audit of 25 Dec, group S: how a sign-in that is still waiting behaves. The place that started it and was only swapped away by the opened tab comes back to it; every other
// place shows its normal list, with one quiet line in that plan's own row (Continue, Cancel).
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ConnectAI, entriesFrom, signInStartedAt, type ConnectApi, type PlanView } from '@browser/features/connect-ai'

const plan = (id: string, name: string, extra: Partial<PlanView> = {}): PlanView => ({ id, name, button: `Sign in with ${name}`, plans: 'Plus', method: 'browser', keyOnly: false, status: 'none', ...extra })
const PENDING: Partial<PlanView> = { status: 'pending', pending: { authUrl: 'https://auth.example/x' } }

/** A sign-in service of one plan: what every surface of the window asks. */
function service(first: Partial<PlanView> = {}) {
  let now: Partial<PlanView> = first
  const signIn = vi.fn(async () => { now = PENDING; return plan('chatgpt-codex', 'ChatGPT (Codex)', now) })
  const cancelSignIn = vi.fn(async () => { now = {} })
  const api: ConnectApi = {
    providers: async () => entriesFrom([]),
    plans: async () => [plan('chatgpt-codex', 'ChatGPT (Codex)', now), plan('claude', 'Claude')],
    signIn, cancelSignIn,
    pasteCode: async id => plan(id, id),
    finishPlan: async () => ({ ok: true }),
    openPage: () => undefined,
    connectProvider: async () => ({ ok: true }),
    useFound: async () => ({ ok: true }),
  }
  return { api, signIn, cancelSignIn, set: (p: Partial<PlanView>) => { now = p } }
}
const settle = () => act(async () => { await Promise.resolve(); await new Promise(r => setTimeout(r, 0)) })
const surface = (s?: string) => { if (s) document.documentElement.dataset.surface = s; else delete document.documentElement.dataset.surface }
const row = () => document.querySelector('.cai-prow[data-plan="chatgpt-codex"]') as HTMLElement
async function startFrom(place: 'auto' | 'fill', api: ConnectApi) {
  const view = render(<ConnectAI api={api} start="ways" layout={place} />)
  fireEvent.click(await screen.findByRole('button', { name: /^Sign in with a plan/ }))
  fireEvent.click(await screen.findByRole('button', { name: /^ChatGPT/ }))
  await screen.findByText('Waiting for you to sign in to ChatGPT')
  return view
}
afterEach(async () => { // nothing waits for the next test: the last place walks away from its sign-in
  surface('settings'); cleanup(); surface()
})

describe('a sign-in that is still waiting', () => {
  it('another place shows its normal list; only the plan\'s own row says it, with Continue and Cancel', async () => {
    const s = service(PENDING) // started somewhere else
    render(<ConnectAI api={s.api} start="ways" layout="auto" />)
    await settle()
    expect(document.querySelectorAll('.cai-tile').length).toBeGreaterThan(3)
    expect(screen.queryByText('Waiting for you to sign in to ChatGPT')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /^Sign in with a plan/ }))
    expect(await screen.findByText('Waiting for you to sign in')).toBeInTheDocument()
    expect(row()).toHaveAttribute('data-status', 'pending')
    fireEvent.click(within(row()).getByRole('button', { name: 'Continue' }))
    expect(await screen.findByText('Waiting for you to sign in to ChatGPT')).toBeInTheDocument()
    expect(s.signIn).not.toHaveBeenCalled() // the same sign-in, never a second one
  })

  it('Cancel in the row ends it and the row says its normal words again', async () => {
    const s = service(PENDING)
    render(<ConnectAI api={s.api} start="ways" layout="auto" />)
    fireEvent.click(await screen.findByRole('button', { name: /^Sign in with a plan/ }))
    await screen.findByText('Waiting for you to sign in')
    fireEvent.click(within(row()).getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByText('Waiting for you to sign in')).toBeNull())
    expect(s.cancelSignIn).toHaveBeenCalledWith('chatgpt-codex')
    expect(screen.getByRole('button', { name: /^ChatGPT/ })).toBeEnabled()
  })

  it('the side panel beside the sign-in tab keeps its own start; Settings, which started it, comes back to it', async () => {
    const s = service()
    surface('settings')
    const settings = await startFrom('auto', s.api)
    surface('side') // the opened tab takes the front: the app says the surface, then draws the side panel
    settings.unmount()
    const side = render(<ConnectAI api={s.api} start="entry" layout="fill" />)
    await settle()
    expect(screen.getByText('Connect your AI to start')).toBeInTheDocument()
    expect(screen.queryByText('Waiting for you to sign in to ChatGPT')).toBeNull()
    side.unmount()
    surface('settings')
    render(<ConnectAI api={s.api} start="ways" layout="auto" />)
    expect(await screen.findByText('Waiting for you to sign in to ChatGPT')).toBeInTheDocument()
    expect(s.signIn).toHaveBeenCalledTimes(1)
  })

  it('leaving for another page of Settings leaves the sign-in: the list stands there on the way back', async () => {
    const s = service()
    surface('settings')
    const settings = await startFrom('auto', s.api)
    settings.unmount() // Appearance, say: still Settings
    render(<ConnectAI api={s.api} start="ways" layout="auto" />)
    await settle()
    expect(document.querySelectorAll('.cai-tile').length).toBeGreaterThan(3)
    expect(s.cancelSignIn).not.toHaveBeenCalled()
  })

  it('a key beside this place (an expired AI in the list above it) can hand its sign-in over: the place shows it waiting, with the plans behind it', async () => {
    const s = service()
    surface('settings')
    const at = (run: number) => <ConnectAI key={run} api={s.api} start="ways" layout="auto" />
    const view = render(at(0))
    await settle()
    await s.signIn()
    signInStartedAt('auto', 'chatgpt-codex')
    view.rerender(at(1)) // drawn anew, still in Settings
    expect(await screen.findByText('Waiting for you to sign in to ChatGPT')).toBeInTheDocument()
    expect(s.signIn).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(document.querySelector('.cai-view:not(.cai-leaving) [data-cai-view="plan"]')).not.toBeNull())
  })

  it('Cancel after coming back lands on the list of plans, where the sign-in was started', async () => {
    const s = service()
    const first = await startFrom('auto', s.api)
    first.unmount()
    render(<ConnectAI api={s.api} start="entry" layout="auto" />)
    await screen.findByText('Waiting for you to sign in to ChatGPT')
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(document.querySelector('.cai-view:not(.cai-leaving) [data-cai-view="plan"]')).not.toBeNull())
  })

  it('a page that is closed, or whose time is over, while it waits: the place that started it goes back to the plans by itself (A1-05)', async () => {
    const s = service()
    await startFrom('auto', s.api)
    s.set({}) // the service keeps nothing of it
    await waitFor(() => expect(document.querySelector('.cai-view:not(.cai-leaving) [data-cai-view="plan"]')).not.toBeNull(), { timeout: 3000 })
    expect(screen.queryByText(/did not connect|closed before it finished/)).toBeNull()
  })

  it('the waiting line of a row goes by itself when the page is closed (A1-05)', async () => {
    const s = service(PENDING)
    render(<ConnectAI api={s.api} start="ways" layout="auto" />)
    fireEvent.click(await screen.findByRole('button', { name: /^Sign in with a plan/ }))
    await screen.findByText('Waiting for you to sign in')
    s.set({})
    await waitFor(() => expect(screen.queryByText('Waiting for you to sign in')).toBeNull(), { timeout: 3000 })
  })

  it('a real refusal while the place was swapped away still says why there, once (A1-05)', async () => {
    const s = service()
    const first = await startFrom('auto', s.api)
    first.unmount()
    s.set({ status: 'error', errorCode: 'denied', error: 'OpenAI refused the sign-in.' })
    const again = render(<ConnectAI api={s.api} start="ways" layout="auto" />)
    expect(await screen.findByText('OpenAI refused the sign-in.')).toBeInTheDocument()
    again.unmount()
    render(<ConnectAI api={s.api} start="ways" layout="auto" />)
    await settle()
    expect(screen.queryByText('OpenAI refused the sign-in.')).toBeNull()
  })

  it('"Try again" after a refusal is a sign-in like the first: the place comes back to it too (A1-05)', async () => {
    const s = service()
    const first = await startFrom('auto', s.api)
    s.set({ status: 'error', errorCode: 'denied', error: 'OpenAI refused the sign-in.' })
    fireEvent.click(await screen.findByRole('button', { name: 'Try again' }, { timeout: 3000 }))
    await screen.findByText('Waiting for you to sign in to ChatGPT')
    first.unmount()
    render(<ConnectAI api={s.api} start="ways" layout="auto" />)
    expect(await screen.findByText('Waiting for you to sign in to ChatGPT')).toBeInTheDocument()
  })

  it('"Use another browser" stays in the waiting view while the first page is closed (A1-05)', async () => {
    const s = service()
    const slow = { ...s.api, canSignInElsewhere: true, cancelSignIn: vi.fn(async () => { s.set({}); await new Promise(r => setTimeout(r, 1800)) }) }
    await startFrom('auto', slow)
    fireEvent.click(screen.getByRole('button', { name: 'Use another browser' }))
    await waitFor(() => expect(s.signIn).toHaveBeenCalledTimes(2), { timeout: 3000 })
    expect(await screen.findByText('Waiting for you to sign in to ChatGPT')).toBeInTheDocument()
  })
})

describe('the sign-in view in Settings, with an AI already connected (A1-04)', () => {
  it('keeps its title: only the start\'s own "Connect your AI to start" is not drawn there', async () => {
    const { readFileSync } = await import('node:fs')
    const sheet = document.createElement('style')
    sheet.textContent = readFileSync('src/features/model/modelpage.css', 'utf8').split('\n').filter(l => l.startsWith('.ap-model__connect')).join('\n')
    document.head.append(sheet)
    const s = service()
    const { container } = render(<div className="ap-model__connect" data-has=""><ConnectAI api={s.api} start="entry" layout="auto" /></div>)
    expect(getComputedStyle(container.querySelector('.cai-entry-title')!).display).toBe('none')
    fireEvent.click(screen.getByRole('button', { name: 'Connect' }))
    fireEvent.click(await screen.findByRole('button', { name: /^Sign in with a plan/ }))
    fireEvent.click(await screen.findByRole('button', { name: /^ChatGPT/ }))
    expect(getComputedStyle(await screen.findByText('Waiting for you to sign in to ChatGPT')).display).not.toBe('none')
    sheet.remove()
  })

  it('is brought into view when the place comes back to it', async () => {
    const s = service()
    const first = await startFrom('auto', s.api)
    first.unmount()
    const seen: Array<{ kind: string | undefined; opts: unknown }> = []
    Element.prototype.scrollIntoView = function (this: HTMLElement, opts) { seen.push({ kind: this.dataset.kind, opts }) }
    render(<ConnectAI api={s.api} start="ways" layout="auto" />)
    await screen.findByText('Waiting for you to sign in to ChatGPT')
    expect(seen).toEqual([{ kind: 'signin', opts: { block: 'nearest' } }])
  })
})

describe('Other server', () => {
  it('the closed "Extra headers" field takes no focus; opened, it does (A1-42)', async () => {
    const s = service()
    const entries = entriesFrom([{ id: 'custom', name: 'Other server', recipient: 'the server', needsKey: false, local: false, fields: [{ key: 'baseUrl', label: 'Address', kind: 'url', required: true }, { key: 'headers', label: 'Extra headers', kind: 'secret-text' }], hasCatalog: false, liveModels: true }] as never)
    render(<ConnectAI api={{ ...s.api, providers: async () => entries }} start="ways" layout="auto" />)
    fireEvent.click(await screen.findByRole('button', { name: /^Other server/ }))
    const more = await screen.findByRole('button', { name: 'Extra headers' })
    const area = document.querySelector('.cai-expand textarea, .cai-expand input') as HTMLElement
    expect(area.closest('[inert]')).not.toBeNull()
    fireEvent.click(more)
    expect(area.closest('[inert]')).toBeNull()
  })
})

describe('the waiting and the refused view are laid out like every other way (A3-02, A1-21, A1-23)', () => {
  const view = () => document.querySelector('.cai-view:not(.cai-leaving) [data-cai-view="signin"]') as HTMLElement
  it('a head row with the way back, which leaves the sign-in running; the keys in one row; the quiet link in its own', async () => {
    const s = service()
    await startFrom('auto', { ...s.api, canSignInElsewhere: true })
    expect(view().querySelector('.cai-head .cai-head-name')!.textContent).toBe('Sign in to ChatGPT')
    expect([...view().querySelectorAll('.cai-actions button')].map(b => b.textContent)).toEqual(['Open the page again', 'Cancel'])
    expect([...view().querySelectorAll('.cai-links button')].map(b => b.textContent)).toEqual(['Use another browser'])
    fireEvent.click(within(view()).getByRole('button', { name: 'Back' }))
    expect(await screen.findByText('Waiting for you to sign in')).toBeInTheDocument() // the plan's own row
    expect(s.cancelSignIn).not.toHaveBeenCalled()
  })

  it('a refusal: Try again (and an API key where one can stand in), no "Back" key beside the arrow, no status code in the sentence, the details in the link row', async () => {
    const s = service()
    const signIn = async () => plan('chatgpt-codex', 'ChatGPT (Codex)', { status: 'error', errorCode: 'unknown', error: "ChatGPT didn't finish the sign-in (HTTP 400, invalid_grant: the code was already used). Try again." })
    render(<ConnectAI api={{ ...s.api, signIn, failedExtra: () => <button type="button">Sign-in details</button> }} start="ways" layout="auto" />)
    fireEvent.click(await screen.findByRole('button', { name: /^Sign in with a plan/ }))
    fireEvent.click(await screen.findByRole('button', { name: /^ChatGPT/ }))
    expect(await screen.findByText("ChatGPT didn't finish the sign-in: the code was already used. Try again.")).toBeInTheDocument()
    expect([...view().querySelectorAll('.cai-actions button')].map(b => b.textContent)).toEqual(['Try again', 'Use an API key'])
    expect(view().querySelector('.cai-links')!.textContent).toBe('Sign-in details')
  })

  it('a refusal that carries only a code and a path says the sentence without them', async () => {
    const s = service()
    const signIn = async () => plan('chatgpt-codex', 'ChatGPT (Codex)', { status: 'error', errorCode: 'unknown', error: "ChatGPT didn't finish the sign-in (HTTP 404: not found /openai/token). Try again." })
    render(<ConnectAI api={{ ...s.api, signIn }} start="ways" layout="auto" />)
    fireEvent.click(await screen.findByRole('button', { name: /^Sign in with a plan/ }))
    fireEvent.click(await screen.findByRole('button', { name: /^ChatGPT/ }))
    expect(await screen.findByText("ChatGPT didn't finish the sign-in. Try again.")).toBeInTheDocument()
  })
})
