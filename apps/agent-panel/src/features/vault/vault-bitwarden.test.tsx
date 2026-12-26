// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// Bitwarden in Settings > Passwords & cards on a fake IPC: setup guide, session box (cleared at once, never echoed), connect / disconnect, copy one site's
// login into the Acira vault. The panel never receives a login, a 2FA key or the session key back.
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setIpcForTests, type IpcClient } from '../../ipc/client'
import { BitwardenSection } from './BitwardenSection'
import { BITWARDEN_PROMISE, describeBitwarden, normalizeBitwardenStatus, normalizeCopyResult, siteOrigin } from './bitwarden-model'

const SESSION = 'FIXTURESESSIONKEY0123456789abcdefghijklmnopqrstuvwxyzABCDEF=='
const found = { found: true, version: '2024.9.0' }
const none = { found: false }

let invoke: ReturnType<typeof vi.fn>
let reply: (payload: any) => unknown

function install(handler: (payload: any) => unknown) {
  reply = handler
  invoke = vi.fn(async (name: string, payload?: any) => {
    if (name === 'vault.bitwarden') {
      const result = reply(payload)
      if (result instanceof Error) throw result
      return result
    }
    if (name === 'vault.meta') return { enabled: true, locked: true, available: true, helloEveryTime: true, counts: null, items: [] }
    if (name === 'rules.list') return []
    return { ok: true }
  })
  setIpcForTests({ available: true, invoke: invoke as unknown as IpcClient['invoke'], onChunk: () => () => undefined, onEvent: () => () => undefined, onShell: () => () => undefined })
}
afterEach(() => setIpcForTests(undefined))

const statusOf = (over: Record<string, unknown>) => ({ ok: true, cli: null, state: 'no_cli', bw: none, aac: none, aacConnected: false, ...over })
const bwCalls = () => invoke.mock.calls.filter((call) => call[0] === 'vault.bitwarden').map((call) => call[1])

describe('Bitwarden model', () => {
  it('reads any reply tolerantly and never as connected by accident', () => {
    expect(normalizeBitwardenStatus(undefined)).toMatchObject({ cli: null, state: 'no_cli', bw: { found: false }, aacConnected: false })
    expect(normalizeBitwardenStatus({ ok: true })).toMatchObject({ state: 'no_cli' })
    expect(normalizeBitwardenStatus({ state: 'hacked', cli: 'rm', bw: 7 })).toMatchObject({ state: 'no_cli', cli: null, bw: { found: false } })
    expect(normalizeBitwardenStatus({ state: 'unlocked', cli: 'bw', bw: { found: true, version: '2024.9.0', needsNative: false } })).toMatchObject({ state: 'unlocked', cli: 'bw', bw: { found: true, version: '2024.9.0' } })
    expect(normalizeCopyResult({ origin: 'https://a.test', usernameMasked: 'car...@a.test', hasTotp: true, password: 'leak' }, 'x')).toEqual({ origin: 'https://a.test', usernameMasked: 'car...@a.test', hasTotp: true })
    expect(normalizeCopyResult(undefined, 'https://fallback.test')).toEqual({ origin: 'https://fallback.test', usernameMasked: '', hasTotp: false })
  })

  it('turns what a person types into a site origin, or nothing', () => {
    expect(siteOrigin('shop.example.test/cart?token=1')).toBe('https://shop.example.test')
    expect(siteOrigin('  http://localhost:3000/x ')).toBe('http://localhost:3000')
    for (const bad of ['', 'ftp://x.test', 'javascript:alert(1)', 'a b', 'https://u:p@x.test', 'file:///etc/passwd']) expect(siteOrigin(bad)).toBeUndefined()
  })

  it('describes states in plain words', () => {
    const base = normalizeBitwardenStatus(statusOf({ cli: 'bw', state: 'locked', bw: found }))
    expect(describeBitwarden(base)).toEqual({ cliText: 'Bitwarden CLI found (2024.9.0)', stateText: 'Locked. Paste a session key to connect.', connected: false })
    expect(describeBitwarden({ ...base, state: 'unlocked' }).connected).toBe(true)
    expect(describeBitwarden(normalizeBitwardenStatus(statusOf({ needsNative: true, bw: { found: true, needsNative: true } }))).cliText).toMatch(/npm script/)
    expect(describeBitwarden(normalizeBitwardenStatus(statusOf({ cli: 'aac', state: 'unlocked', aac: found, aacConnected: true }))).stateText).toBe('Connected through Agent Access')
  })
})

describe('Bitwarden section', () => {
  beforeEach(() => install(() => statusOf({})))

  it('shows a short setup guide and the plain promise when neither CLI is installed', async () => {
    render(<BitwardenSection />)
    const guide = await screen.findByTestId('bitwarden-setup')
    expect(guide).toHaveTextContent('winget install Bitwarden.CLI')
    expect(guide).toHaveTextContent('bw unlock --raw')
    expect(guide).toHaveTextContent('Agent Access')
    expect(screen.getByTestId('bitwarden-cli')).toHaveTextContent('Bitwarden CLI not found')
    expect(screen.getByTestId('bitwarden-promise')).toHaveTextContent(BITWARDEN_PROMISE)
    expect(BITWARDEN_PROMISE).toBe('Acira asks Windows Hello before it fetches the one login for the site you are on, types it itself, and the AI never sees it. Nothing is copied into Acira unless you choose Copy into Passwords & cards.')
    expect(screen.queryByLabelText('Session key')).toBeNull()
    install(() => statusOf({ cli: 'bw', state: 'locked', bw: found }))
    fireEvent.click(screen.getByRole('button', { name: 'Check again' }))
    await screen.findByLabelText('Session key')
    expect(bwCalls()).toContainEqual({ action: 'status', refresh: true })
  })

  it('a found npm shim is explained, not run', async () => {
    install(() => statusOf({ needsNative: true, bw: { found: true, needsNative: true }, hint: 'Install the native Bitwarden CLI (winget install Bitwarden.CLI): the npm .cmd shim cannot be run safely without a shell.' }))
    render(<BitwardenSection />)
    const guide = await screen.findByTestId('bitwarden-setup')
    expect(guide).toHaveTextContent('npm .cmd shim cannot be run safely')
    expect(screen.getByTestId('bitwarden-cli')).toHaveTextContent('Only an npm script was found')
  })

  it('connects with the pasted session key, clears the box at once, and never shows the key again', async () => {
    let state = 'locked'
    install((payload) => {
      if (payload.action === 'connect') { state = 'unlocked'; return statusOf({ cli: 'bw', state, bw: found, session: 'pasted' }) }
      return statusOf({ cli: 'bw', state, bw: found })
    })
    render(<BitwardenSection />)
    const box = (await screen.findByLabelText('Session key')) as HTMLInputElement
    expect(box.type).toBe('password')
    expect(screen.getByTestId('bitwarden-cli')).toHaveTextContent('Bitwarden CLI found (2024.9.0)')
    const connect = screen.getByRole('button', { name: 'Connect' })
    expect(connect).toBeDisabled()
    fireEvent.change(box, { target: { value: SESSION } })
    expect(connect).toBeEnabled()
    fireEvent.click(connect)
    expect(box.value).toBe('') // cleared before the reply arrives
    await waitFor(() => expect(screen.getByTestId('bitwarden-state')).toHaveTextContent('Connected (unlocked)'))
    expect(bwCalls()).toContainEqual({ action: 'connect', session: SESSION })
    expect(document.body.innerHTML).not.toContain(SESSION)
    expect(screen.queryByLabelText('Session key')).toBeNull()
    expect(screen.getByRole('button', { name: 'Disconnect' })).toBeInTheDocument()
  })

  it('a rejected key shows the fixed message and leaves the box empty', async () => {
    install((payload) => (payload.action === 'connect' ? new Error('Bitwarden did not accept that session key. Run bw unlock --raw in your own terminal and paste the key again.') : statusOf({ cli: 'bw', state: 'locked', bw: found })))
    render(<BitwardenSection />)
    const box = (await screen.findByLabelText('Session key')) as HTMLInputElement
    fireEvent.change(box, { target: { value: SESSION } })
    fireEvent.click(screen.getByRole('button', { name: 'Connect' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('did not accept that session key')
    expect(box.value).toBe('')
    expect(document.body.innerHTML).not.toContain(SESSION)
  })

  it('disconnect forgets the key; "Disconnect and lock" also locks Bitwarden', async () => {
    let state = 'unlocked'
    install((payload) => {
      if (payload.action === 'disconnect') { state = 'locked'; return statusOf({ cli: 'bw', state, bw: found, locked: payload.lock === true }) }
      return statusOf({ cli: 'bw', state, bw: found, session: 'pasted' })
    })
    render(<BitwardenSection />)
    fireEvent.click(await screen.findByRole('button', { name: 'Disconnect and lock Bitwarden' }))
    await waitFor(() => expect(screen.getByTestId('bitwarden-state')).toHaveTextContent('Locked'))
    expect(bwCalls()).toContainEqual({ action: 'disconnect', lock: true })
    expect(screen.getByRole('status')).toHaveTextContent('Bitwarden was locked')
    expect(await screen.findByLabelText('Session key')).toBeInTheDocument()
    state = 'unlocked'
    fireEvent.click(screen.getByRole('button', { name: 'Check again' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Disconnect' }))
    await waitFor(() => expect(bwCalls()).toContainEqual({ action: 'disconnect' }))
  })

  it('copies one site’s login into the Acira vault and reports masked metadata only', async () => {
    install((payload) => {
      if (payload.action === 'copy') return { ok: true, saved: true, origin: payload.url, usernameMasked: 'car...@example.test', hasTotp: true }
      return statusOf({ cli: 'bw', state: 'unlocked', bw: found, session: 'pasted' })
    })
    render(<BitwardenSection />)
    const input = (await screen.findByLabelText("Copy this site’s login into Passwords & cards")) as HTMLInputElement
    const button = screen.getByRole('button', { name: 'Copy into Passwords & cards' })
    expect(button).toBeDisabled()
    fireEvent.change(input, { target: { value: 'shop.example.test/cart?token=abc' } })
    fireEvent.click(button)
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Copied the login for https://shop.example.test (car...@example.test) into Passwords & cards, with its 2FA key.'))
    expect(bwCalls()).toContainEqual({ action: 'copy', url: 'https://shop.example.test' })
    expect(JSON.stringify(bwCalls())).not.toContain('token=abc') // only the origin leaves the panel
    expect(input.value).toBe('')
  })

  it('refuses a site that is not a web address, and shows a failed copy as plain text', async () => {
    install((payload) => (payload.action === 'copy' ? new Error('No Bitwarden login matches this site exactly.') : statusOf({ cli: 'bw', state: 'unlocked', bw: found })))
    render(<BitwardenSection />)
    const input = await screen.findByLabelText("Copy this site’s login into Passwords & cards")
    fireEvent.change(input, { target: { value: 'javascript:alert(1)' } })
    fireEvent.click(screen.getByRole('button', { name: 'Copy into Passwords & cards' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Enter the site as https://example.com.')
    expect(bwCalls().some((payload) => payload.action === 'copy')).toBe(false)
    fireEvent.change(input, { target: { value: 'nowhere.example.test' } })
    fireEvent.click(screen.getByRole('button', { name: 'Copy into Passwords & cards' }))
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('No Bitwarden login matches this site exactly.'))
  })

  it('Agent Access: optional pairing token, sent once and cleared', async () => {
    let connected = false
    install((payload) => {
      if (payload.action === 'connect') { connected = true }
      return statusOf({ cli: 'aac', state: connected ? 'unlocked' : 'locked', aac: { found: true, version: '0.1.0' }, aacConnected: connected })
    })
    render(<BitwardenSection />)
    const token = (await screen.findByLabelText('Agent Access pairing token (optional)')) as HTMLInputElement
    expect(token.type).toBe('password')
    expect(screen.getByTestId('bitwarden-cli')).toHaveTextContent('Agent Access CLI found (0.1.0)')
    expect(screen.queryByLabelText('Session key')).toBeNull()
    fireEvent.change(token, { target: { value: 'pairing-token-fixture' } })
    fireEvent.click(screen.getByRole('button', { name: 'Connect Agent Access' }))
    expect(token.value).toBe('')
    await waitFor(() => expect(screen.getByTestId('bitwarden-state')).toHaveTextContent('Connected through Agent Access'))
    expect(bwCalls()).toContainEqual({ action: 'connect', aac: true, token: 'pairing-token-fixture' })
    expect(screen.queryByRole('button', { name: 'Disconnect and lock Bitwarden' })).toBeNull()
  })

  it('says so plainly when this build has no Bitwarden channel', async () => {
    install(() => new Error('not available'))
    render(<BitwardenSection />)
    expect(await screen.findByText('Connecting Bitwarden is not available in this build.')).toBeInTheDocument()
  })
})

// The vault section now renders the generic BridgesSection (vault-bridges.test.tsx); BitwardenSection still works on its own `vault.bitwarden` channel.
