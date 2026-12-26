// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// Settings > Passwords & cards > Connected password managers on a fake `vault.bridges` IPC: all seven managers in their documented states, the install guide
// with a copyable command, connect with a session key / an account / nothing, test, copy, disconnect, errors. The panel never receives or shows a secret.
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setIpcForTests, type IpcClient } from '../../ipc/client'
import { applyReply, badgeFor, BRIDGES_PROMISE, foundText, normalizeBridgeCard, normalizeBridgeCopy, normalizeBridgeList, type BridgeCard } from './bridges-model'
import { BridgesSection } from './BridgesSection'
import { VaultSection } from './VaultSection'

const SESSION = 'FIXTURESESSIONKEY0123456789abcdefghijklmnopqrstuvwxyzABCDEF=='
const PASSWORD = 'pw-FIXTURE-do-not-leak-7731'
const SHOP = 'https://shop.example.test'

type Raw = Record<string, any>
const guide = (title: string, install: string | undefined, steps: string[]) => ({ title, ...(install ? { install } : {}), steps })
const describeOnly = {
  onepassword: { id: 'onepassword', name: '1Password', kind: 'cli', connectNeeds: 'nothing', setupGuide: guide('Connect 1Password', 'winget install AgileBits.1Password.CLI', ['Install the 1Password desktop app and sign in once.', 'In the 1Password app open Settings > Developer and turn on "Integrate with 1Password CLI".', 'Come back here and press Connect.']) },
  bitwarden: { id: 'bitwarden', name: 'Bitwarden', kind: 'cli', connectNeeds: 'session', setupGuide: guide('Connect Bitwarden', 'winget install Bitwarden.CLI', ['Log in once in your own terminal: bw login.', 'Run bw unlock --raw and paste the key here.']) },
  keepassxc: { id: 'keepassxc', name: 'KeePassXC', kind: 'native', connectNeeds: 'nothing', setupGuide: guide('Connect KeePassXC', 'winget install KeePassXCTeam.KeePassXC', ['Open your database and unlock it in KeePassXC.', 'Tools > Settings > Browser Integration > Enable browser integration.']) },
  protonpass: { id: 'protonpass', name: 'Proton Pass', kind: 'cli', connectNeeds: 'nothing', setupGuide: guide('Connect Proton Pass', 'winget install Proton.ProtonPass.CLI', ['Install the Proton Pass command line tool.', 'Sign in with pass-cli login in your own terminal.']) },
  dashlane: { id: 'dashlane', name: 'Dashlane', kind: 'cli', connectNeeds: 'nothing', setupGuide: guide('Connect Dashlane', 'winget install Dashlane.CLI', ['Install the Dashlane CLI.', 'Run dcli sync in your own terminal and sign in there.']) },
  lastpass: { id: 'lastpass', name: 'LastPass', kind: 'cli', connectNeeds: 'nothing', setupGuide: guide('Set up the LastPass command line tool (lpass) - advanced', undefined, ['LastPass has no native Windows command line tool.', 'Simpler and safer option: export a CSV from LastPass and import it.']) },
  keeper: { id: 'keeper', name: 'Keeper', kind: 'cli', connectNeeds: 'nothing', setupGuide: guide('Connect Keeper', 'pip install keepercommander', ['Install Keeper Commander.', 'Run keeper login in your own terminal.']) },
} satisfies Record<string, Raw>

const IDS = ['onepassword', 'bitwarden', 'keepassxc', 'protonpass', 'dashlane', 'lastpass', 'keeper'] as const
const states: Record<(typeof IDS)[number], Raw> = {
  onepassword: { installed: true, version: '2.30.0', state: 'locked', connected: false },
  bitwarden: { installed: true, version: '2024.9.0', state: 'locked', connected: false },
  keepassxc: { installed: true, version: '2.7.9', state: 'unlocked', connected: true },
  protonpass: { installed: false, state: 'not_installed', connected: false },
  dashlane: { installed: true, version: '6.2', state: 'needs_login', connected: false },
  lastpass: { installed: false, state: 'error', connected: false, message: 'The password manager could not complete the request.' },
  keeper: { installed: true, version: '17.1', state: 'unlocked', connected: true },
}

let world: Raw[]
let invoke: ReturnType<typeof vi.fn>
let handler: (payload: Raw) => unknown

const fresh = () => IDS.map((id) => ({ ...describeOnly[id], ...states[id] }))
const fake = (payload: Raw): unknown => {
  const entry = world.find((card) => card.id === payload.bridge)
  switch (payload.action) {
    case 'list':
      return { bridges: world.map((card) => ({ ...card })) }
    case 'connect':
      Object.assign(entry!, { state: 'unlocked', connected: true })
      return { ...entry }
    case 'disconnect':
      Object.assign(entry!, { state: 'locked', connected: false })
      return { ...entry }
    case 'test':
      return payload.url ? { ...entry, found: 2 } : { ...entry }
    case 'copy':
      return { copied: true, origin: payload.url }
    default:
      return {}
  }
}
function install(custom?: (payload: Raw) => unknown) {
  world = fresh()
  handler = (payload) => (custom ? (custom(payload) ?? fake(payload)) : fake(payload))
  invoke = vi.fn(async (name: string, payload?: Raw) => {
    if (name === 'vault.bridges') {
      const result = handler(payload ?? {})
      if (result instanceof Error) throw result
      return result
    }
    if (name === 'vault.meta') return { enabled: true, locked: true, available: true, helloEveryTime: true, counts: null, items: [] }
    if (name === 'rules.list') return []
    return { ok: true }
  })
  setIpcForTests({ available: true, invoke: invoke as unknown as IpcClient['invoke'], onChunk: () => () => undefined, onEvent: () => () => undefined, onShell: () => () => undefined })
}
beforeEach(() => install())
afterEach(() => setIpcForTests(undefined))

const calls = () => invoke.mock.calls.filter((call) => call[0] === 'vault.bridges').map((call) => call[1] as Raw)
const cardOf = (id: string) => screen.getByTestId(`bridge-${id}`)
async function open() {
  render(<BridgesSection />)
  await screen.findByTestId('bridge-keeper')
}

describe('bridges model', () => {
  it('reads list entries tolerantly: unknown states are never "connected"', () => {
    expect(normalizeBridgeList(undefined)).toEqual([])
    expect(normalizeBridgeList({ ok: true })).toEqual([])
    const cards = normalizeBridgeList({ bridges: [null, 7, { name: 'no id' }, { id: 'a', state: 'weird', connected: true }, { id: 'a' }, { id: 'b', installed: true, state: 'unlocked', connected: true, password: PASSWORD }] })
    expect(cards.map((card) => card.id)).toEqual(['a', 'b'])
    expect(cards[0]).toMatchObject({ state: 'not_installed', connected: false, setupGuide: null, connectNeeds: 'nothing', kind: 'cli' })
    expect(cards[1]).toMatchObject({ connected: true, state: 'unlocked' })
    expect(JSON.stringify(cards)).not.toContain(PASSWORD)
  })

  it('a reply keeps the list’s name and guide but never a stale state or message', () => {
    const [list] = normalizeBridgeList({ bridges: [{ ...describeOnly.bitwarden, ...states.bitwarden, message: 'old' }] })
    const next = applyReply(list!, { id: 'bitwarden', installed: true, state: 'unlocked', connected: true })
    expect(next).toMatchObject({ name: 'Bitwarden', connectNeeds: 'session', connected: true, state: 'unlocked', version: '2024.9.0' })
    expect(next.setupGuide?.install).toBe('winget install Bitwarden.CLI')
    expect(next.message).toBeUndefined()
    expect(applyReply(list!, { ok: true }).connected).toBe(false)
    expect(applyReply(list!, undefined)).toMatchObject({ connected: false, state: 'error' })
  })

  it('badges and counts in plain words', () => {
    const badge = (raw: Raw) => badgeFor(normalizeBridgeCard(raw) as BridgeCard).label
    expect(badge({ id: 'x', installed: false, state: 'not_installed' })).toBe('Not installed')
    expect(badge({ id: 'x', installed: true, state: 'needs_login' })).toBe('Sign in needed')
    expect(badge({ id: 'x', installed: true, state: 'locked' })).toBe('Locked')
    expect(badge({ id: 'x', installed: true, state: 'unlocked', connected: true })).toBe('Connected')
    expect(badge({ id: 'x', installed: true, state: 'unlocked' })).toBe('Not connected')
    expect(badge({ id: 'x', installed: false, state: 'error' })).toBe('Error')
    expect([foundText(0), foundText(1), foundText(3)]).toEqual(['No login was found for that site.', 'Found 1 login for that site.', 'Found 3 logins for that site.'])
    expect(normalizeBridgeCopy({ origin: SHOP, usernameMasked: 'car...@x.test', hasTotp: true, password: PASSWORD })).toEqual({ origin: SHOP, usernameMasked: 'car...@x.test', hasTotp: true })
  })
})

describe('the seven managers', () => {
  it('shows the shared promise and one card per manager with its state badge and version', async () => {
    await open()
    expect(screen.getByTestId('bridges-promise')).toHaveTextContent(BRIDGES_PROMISE)
    expect(BRIDGES_PROMISE).toBe('Connect a password manager and Acira can type its logins for you. Windows Hello confirms every single use, the AI is only told that it worked, and it never sees a password, a code or your master password. Nothing is copied into Acira unless you choose it.')
    expect(calls()).toEqual([{ action: 'list' }])
    const labels: Record<string, string> = { onepassword: 'Locked', bitwarden: 'Locked', keepassxc: 'Connected', protonpass: 'Not installed', dashlane: 'Sign in needed', lastpass: 'Error', keeper: 'Connected' }
    for (const id of IDS) expect(screen.getByTestId(`bridge-state-${id}`)).toHaveTextContent(labels[id]!)
    expect(within(cardOf('onepassword')).getByText('1Password')).toBeInTheDocument()
    expect(cardOf('onepassword')).toHaveTextContent('Version 2.30.0')
    expect(cardOf('keepassxc')).toHaveTextContent('Version 2.7.9')
    expect(cardOf('protonpass')).not.toHaveTextContent('Version')
    expect(cardOf('lastpass')).toHaveTextContent('The password manager could not complete the request.')
    expect(screen.getAllByRole('listitem').filter((el) => el.getAttribute('data-testid')?.startsWith('bridge-')).length).toBe(7)
  })

  it('works while Acira’s own vault is locked', async () => {
    render(<VaultSection />)
    expect(await screen.findByTestId('bridges-section')).toBeInTheDocument()
    expect(await screen.findByTestId('bridge-keeper')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Show my saved items' })).toBeInTheDocument()
  })

  it('says so plainly when this build has no such channel, and when it lists nothing', async () => {
    install(() => new Error('not available'))
    const first = render(<BridgesSection />)
    expect(await screen.findByText('Connecting a password manager is not available in this build.')).toBeInTheDocument()
    first.unmount()
    install(() => ({ bridges: [] }))
    render(<BridgesSection />)
    expect(await screen.findByText('No password managers are available in this build.')).toBeInTheDocument()
  })
})

describe('the setup guide', () => {
  it('shows the exact guide for a manager that is not installed: title, install command in a code box with Copy, numbered steps, Check again', async () => {
    await open()
    const proton = cardOf('protonpass')
    const box = within(proton).getByTestId('bridge-guide-protonpass')
    // 90 r1 review: install steps never open inline; the suggested guide is marked and opens from its row
    expect(box).toHaveAttribute('data-suggested')
    expect(box).toHaveTextContent('Connect Proton Pass')
    expect(within(proton).getByTestId('bridge-install-protonpass')).toHaveTextContent('winget install Proton.ProtonPass.CLI')
    const steps = within(within(box).getByRole('list')).getAllByRole('listitem')
    expect(steps.map((step) => step.textContent)).toEqual(describeOnly.protonpass.setupGuide.steps)
    expect(within(proton).queryByRole('button', { name: 'Connect' })).toBeNull() // nothing to connect before it is installed
    fireEvent.click(within(proton).getByRole('button', { name: 'Check again' }))
    await waitFor(() => expect(calls().filter((c) => c.action === 'list')).toHaveLength(2))
  })

  it('Copy puts the install command on the clipboard and says so', async () => {
    const writeText = vi.fn(async () => undefined)
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    await open()
    fireEvent.click(within(cardOf('protonpass')).getByRole('button', { name: 'Copy the install command for Proton Pass' }))
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('winget install Proton.ProtonPass.CLI'))
    expect(await within(cardOf('protonpass')).findByText('Copied')).toBeInTheDocument()
  })

  it('a clipboard that refuses falls back to a plain instruction', async () => {
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: vi.fn(async () => { throw new Error('denied') }) }, configurable: true })
    await open()
    fireEvent.click(within(cardOf('protonpass')).getByRole('button', { name: /Copy the install command/ }))
    expect(await within(cardOf('protonpass')).findByText('Select the command and press Ctrl+C.')).toBeInTheDocument()
  })

  it('the guide is also there for sign-in needed and locked, and a guide without an install command has no code box', async () => {
    await open()
    expect(within(cardOf('dashlane')).getByTestId('bridge-guide-dashlane')).toHaveAttribute('data-suggested')
    expect(within(cardOf('dashlane')).getByTestId('bridge-guide-dashlane')).toHaveTextContent('Run dcli sync in your own terminal')
    expect(within(cardOf('onepassword')).getByTestId('bridge-guide-onepassword')).not.toHaveAttribute('data-suggested') // locked: one click away
    expect(within(cardOf('onepassword')).getByTestId('bridge-guide-onepassword')).toHaveTextContent('Integrate with 1Password CLI')
    const lastpass = cardOf('lastpass')
    expect(within(lastpass).getByTestId('bridge-guide-lastpass')).toHaveTextContent('Set up the LastPass command line tool (lpass) - advanced')
    expect(within(lastpass).queryByTestId('bridge-install-lastpass')).toBeNull()
    expect(within(lastpass).queryByRole('button', { name: /Copy the install command/ })).toBeNull()
    expect(within(cardOf('keeper')).queryByTestId('bridge-guide-keeper')).toBeNull() // connected: no guide
  })
})

describe('connecting', () => {
  it('a session manager takes the key in a password box, sends ONLY input.session, clears the box at once, and never shows it', async () => {
    install((payload) => (payload.action === 'connect' ? { ...fake(payload) as Raw, session: SESSION, password: PASSWORD } : undefined))
    await open()
    const card = cardOf('bitwarden')
    const box = within(card).getByLabelText('Session key') as HTMLInputElement
    expect(box.type).toBe('password')
    expect(box.autocomplete).toBe('off')
    expect(within(card).getByText(/Acira never asks for your master password/)).toBeInTheDocument()
    const connect = within(card).getByRole('button', { name: 'Connect' })
    expect(connect).toBeDisabled()
    fireEvent.change(box, { target: { value: SESSION } })
    fireEvent.click(connect)
    expect(box.value).toBe('')
    await waitFor(() => expect(screen.getByTestId('bridge-state-bitwarden')).toHaveTextContent('Connected'))
    const sent = calls().find((c) => c.action === 'connect')!
    expect(sent).toEqual({ action: 'connect', bridge: 'bitwarden', input: { session: SESSION } })
    expect(Object.keys(sent.input)).toEqual(['session'])
    expect(document.body.innerHTML).not.toContain(SESSION)
    expect(document.body.innerHTML).not.toContain(PASSWORD)
    expect(within(card).queryByLabelText('Session key')).toBeNull()
    expect(within(card).getByRole('status')).toHaveTextContent('Bitwarden is connected.')
    for (const call of calls().filter((c) => c.action !== 'connect')) expect(JSON.stringify(call)).not.toContain(SESSION)
  })

  it('"nothing" managers get a Connect button and the request has no input at all', async () => {
    await open()
    const card = cardOf('protonpass')
    Object.assign(world.find((c) => c.id === 'protonpass')!, { installed: true, state: 'locked', version: '1.2.0' }) // installed now
    fireEvent.click(within(card).getByRole('button', { name: 'Check again' }))
    // installed now: the row moves up from "not installed" to the list of managers this computer has, so it is looked up again
    await waitFor(() => expect(within(cardOf('protonpass')).getByRole('button', { name: 'Connect' })).toBeInTheDocument())
    expect(cardOf('protonpass')).toHaveTextContent('Windows Hello asks before every login Acira types, and the AI never sees it.')
    fireEvent.click(within(cardOf('protonpass')).getByRole('button', { name: 'Connect' }))
    await waitFor(() => expect(screen.getByTestId('bridge-state-protonpass')).toHaveTextContent('Connected'))
    const sent = calls().find((c) => c.action === 'connect')!
    expect(Object.keys(sent).sort()).toEqual(['action', 'bridge'])
    expect(sent).toEqual({ action: 'connect', bridge: 'protonpass' })
  })

  it('Dashlane (sign in needed) can still press Connect once the person has signed in, and Dashlane’s request is plain', async () => {
    await open()
    fireEvent.click(within(cardOf('dashlane')).getByRole('button', { name: 'Connect' }))
    await waitFor(() => expect(screen.getByTestId('bridge-state-dashlane')).toHaveTextContent('Connected'))
    expect(calls().find((c) => c.action === 'connect')).toEqual({ action: 'connect', bridge: 'dashlane' })
  })

  it('1Password: optional Account field sent as input.account, plus what happens next', async () => {
    await open()
    const card = cardOf('onepassword')
    expect(card).toHaveTextContent('The 1Password app may ask you to approve too, and Windows Hello still confirms every login.')
    expect(card).toHaveTextContent('Windows Hello asks before every login Acira types, and the AI never sees it.')
    fireEvent.change(within(card).getByLabelText('Account (optional)'), { target: { value: ' my.1password.com ' } })
    fireEvent.click(within(card).getByRole('button', { name: 'Connect' }))
    await waitFor(() => expect(screen.getByTestId('bridge-state-onepassword')).toHaveTextContent('Connected'))
    expect(calls().find((c) => c.action === 'connect')).toEqual({ action: 'connect', bridge: 'onepassword', input: { account: 'my.1password.com' } })
  })

  it('1Password without an account sends no input; no other manager shows an Account field', async () => {
    await open()
    expect(screen.getAllByLabelText('Account (optional)')).toHaveLength(1)
    fireEvent.click(within(cardOf('onepassword')).getByRole('button', { name: 'Connect' }))
    await waitFor(() => expect(calls().some((c) => c.action === 'connect')).toBe(true))
    expect(Object.keys(calls().find((c) => c.action === 'connect')!)).toEqual(['action', 'bridge'])
  })

  it('Bitwarden keeps Agent Access: optional pairing token, sent as input.aac and input.token, then cleared', async () => {
    await open()
    const card = cardOf('bitwarden')
    expect(within(card).getByText('Use Agent Access instead (early preview)')).toBeInTheDocument()
    const token = within(card).getByLabelText('Agent Access pairing token (optional)') as HTMLInputElement
    expect(token.type).toBe('password')
    fireEvent.change(token, { target: { value: 'pairing-token-fixture' } })
    fireEvent.click(within(card).getByRole('button', { name: 'Connect Agent Access' }))
    expect(token.value).toBe('')
    await waitFor(() => expect(screen.getByTestId('bridge-state-bitwarden')).toHaveTextContent('Connected'))
    expect(calls().find((c) => c.action === 'connect')).toEqual({ action: 'connect', bridge: 'bitwarden', input: { aac: true, token: 'pairing-token-fixture' } })
  })

  it('Agent Access without a token sends input.aac only', async () => {
    await open()
    fireEvent.click(within(cardOf('bitwarden')).getByRole('button', { name: 'Connect Agent Access' }))
    await waitFor(() => expect(calls().some((c) => c.action === 'connect')).toBe(true))
    expect(calls().find((c) => c.action === 'connect')).toEqual({ action: 'connect', bridge: 'bitwarden', input: { aac: true } })
  })

  it('a failed connect shows the thrown message as an alert and leaves the box empty; other cards are untouched', async () => {
    install((payload) => (payload.action === 'connect' ? new Error('Bitwarden did not accept that session key.') : undefined))
    await open()
    const card = cardOf('bitwarden')
    const box = within(card).getByLabelText('Session key') as HTMLInputElement
    fireEvent.change(box, { target: { value: SESSION } })
    fireEvent.click(within(card).getByRole('button', { name: 'Connect' }))
    expect(await within(card).findByRole('alert')).toHaveTextContent('Bitwarden did not accept that session key.')
    expect(box.value).toBe('')
    expect(document.body.innerHTML).not.toContain(SESSION)
    expect(screen.getByTestId('bridge-state-bitwarden')).toHaveTextContent('Locked')
    expect(within(cardOf('keeper')).queryByRole('alert')).toBeNull()
  })

  it('a connect that comes back not connected says what to do next, without claiming success', async () => {
    install((payload) => (payload.action === 'connect' ? { ...world.find((c) => c.id === payload.bridge), state: 'needs_login', connected: false } : undefined))
    await open()
    fireEvent.click(within(cardOf('onepassword')).getByRole('button', { name: 'Connect' }))
    expect(await within(cardOf('onepassword')).findByRole('status')).toHaveTextContent('Not connected yet')
    expect(screen.getByTestId('bridge-state-onepassword')).toHaveTextContent('Sign in needed')
  })
})

describe('a connected manager', () => {
  it('Test without a site sends no url; with a site it sends the origin only and reports a count', async () => {
    await open()
    const card = cardOf('keeper')
    fireEvent.click(within(card).getByRole('button', { name: 'Test' }))
    await waitFor(() => expect(within(card).getByRole('status')).toHaveTextContent('Keeper is connected.'))
    expect(calls().find((c) => c.action === 'test')).toEqual({ action: 'test', bridge: 'keeper' })
    expect(Object.keys(calls().find((c) => c.action === 'test')!)).toEqual(['action', 'bridge'])
    fireEvent.change(within(card).getByLabelText('Site to check (optional)'), { target: { value: 'shop.example.test/cart?token=abc' } })
    fireEvent.click(within(card).getByRole('button', { name: 'Test' }))
    await waitFor(() => expect(within(card).getByRole('status')).toHaveTextContent('Found 2 logins for that site.'))
    expect(calls().filter((c) => c.action === 'test')[1]).toEqual({ action: 'test', bridge: 'keeper', url: SHOP })
    expect(JSON.stringify(calls())).not.toContain('token=abc')
    expect(screen.getByTestId('bridge-state-keeper')).toHaveTextContent('Connected') // the count is not stored on the card
  })

  it('Test refuses a site that is not a web address; Test shows a manager that dropped out', async () => {
    install((payload) => (payload.action === 'test' && !payload.url ? { ...world.find((c) => c.id === 'keeper'), state: 'locked', connected: false } : undefined))
    await open()
    const card = cardOf('keeper')
    fireEvent.change(within(card).getByLabelText('Site to check (optional)'), { target: { value: 'javascript:alert(1)' } })
    fireEvent.click(within(card).getByRole('button', { name: 'Test' }))
    expect(await within(card).findByRole('alert')).toHaveTextContent('Enter the site as https://example.com.')
    expect(calls().some((c) => c.action === 'test')).toBe(false)
    fireEvent.change(within(card).getByLabelText('Site to check (optional)'), { target: { value: '' } })
    fireEvent.click(within(card).getByRole('button', { name: 'Test' }))
    await waitFor(() => expect(screen.getByTestId('bridge-state-keeper')).toHaveTextContent('Locked'))
  })

  it('Test shows the manager’s message when it could not check the site', async () => {
    install((payload) => (payload.action === 'test' ? { ...world.find((c) => c.id === 'keeper'), message: 'The password manager did not answer in time.' } : undefined))
    await open()
    const card = cardOf('keeper')
    fireEvent.change(within(card).getByLabelText('Site to check (optional)'), { target: { value: SHOP } })
    fireEvent.click(within(card).getByRole('button', { name: 'Test' }))
    expect(await within(card).findByRole('alert')).toHaveTextContent('The password manager did not answer in time.')
  })

  it('Copy this site’s login: sends the origin only, says it asks Windows Hello, shows a plain result, clears the box', async () => {
    await open()
    const card = cardOf('keeper')
    expect(card).toHaveTextContent('Copying asks Windows Hello. Nothing is copied into Acira unless you press the button.')
    const input = within(card).getByLabelText("Copy this site’s login into Passwords & cards") as HTMLInputElement
    const button = within(card).getByRole('button', { name: 'Copy into Passwords & cards' })
    expect(button).toBeDisabled()
    fireEvent.change(input, { target: { value: 'shop.example.test/checkout?x=1' } })
    fireEvent.click(button)
    await waitFor(() => expect(within(card).getByRole('status')).toHaveTextContent(`Copied the login for ${SHOP} into Passwords & cards.`))
    expect(calls().find((c) => c.action === 'copy')).toEqual({ action: 'copy', bridge: 'keeper', url: SHOP })
    expect(input.value).toBe('')
  })

  it('Copy shows masked metadata when the browser sends it, and refuses a bad site without asking', async () => {
    install((payload) => (payload.action === 'copy' ? { copied: true, origin: SHOP, usernameMasked: 'car...@example.test', hasTotp: true, itemId: 'f'.repeat(32), password: PASSWORD } : undefined))
    await open()
    const card = cardOf('keeper')
    const input = within(card).getByLabelText("Copy this site’s login into Passwords & cards")
    fireEvent.change(input, { target: { value: 'ftp://nope.test' } })
    fireEvent.click(within(card).getByRole('button', { name: 'Copy into Passwords & cards' }))
    expect(await within(card).findByRole('alert')).toHaveTextContent('Enter the site as https://example.com.')
    expect(calls().some((c) => c.action === 'copy')).toBe(false)
    fireEvent.change(input, { target: { value: SHOP } })
    fireEvent.click(within(card).getByRole('button', { name: 'Copy into Passwords & cards' }))
    await waitFor(() => expect(within(card).getByRole('status')).toHaveTextContent(`Copied the login for ${SHOP} (car...@example.test) into Passwords & cards, with its 2FA key.`))
    expect(document.body.innerHTML).not.toContain(PASSWORD)
  })

  it('a failed copy shows the thrown fixed text as an alert', async () => {
    install((payload) => (payload.action === 'copy' ? new Error('No saved login for this exact website was found there.') : undefined))
    await open()
    const card = cardOf('keeper')
    fireEvent.change(within(card).getByLabelText("Copy this site’s login into Passwords & cards"), { target: { value: SHOP } })
    fireEvent.click(within(card).getByRole('button', { name: 'Copy into Passwords & cards' }))
    expect(await within(card).findByRole('alert')).toHaveTextContent('No saved login for this exact website was found there.')
  })

  it('Disconnect sends the plain request and the card goes back to a connect state', async () => {
    await open()
    const card = cardOf('keeper')
    expect(within(card).queryByRole('checkbox')).toBeNull()
    fireEvent.click(within(card).getByRole('button', { name: 'Disconnect' }))
    await waitFor(() => expect(screen.getByTestId('bridge-state-keeper')).toHaveTextContent('Locked'))
    expect(calls().find((c) => c.action === 'disconnect')).toEqual({ action: 'disconnect', bridge: 'keeper' })
    expect(Object.keys(calls().find((c) => c.action === 'disconnect')!)).toEqual(['action', 'bridge'])
    expect(within(card).getByRole('status')).toHaveTextContent('Keeper was disconnected.')
    expect(within(card).getByRole('button', { name: 'Connect' })).toBeInTheDocument()
  })

  it('KeePassXC: "Also forget the saved connection" is passed on, only when ticked; KeePassXC also explains Confirm Access', async () => {
    await open()
    const card = cardOf('keepassxc')
    expect(card).toHaveTextContent('KeePassXC itself asks you to Confirm Access the first time a site is used.')
    fireEvent.click(within(card).getByRole('button', { name: 'Disconnect' }))
    await waitFor(() => expect(screen.getByTestId('bridge-state-keepassxc')).toHaveTextContent('Locked'))
    expect(calls().find((c) => c.action === 'disconnect')).toEqual({ action: 'disconnect', bridge: 'keepassxc' })
    Object.assign(world.find((c) => c.id === 'keepassxc')!, { state: 'unlocked', connected: true })
    fireEvent.click(within(card).getByRole('button', { name: 'Check again' }))
    await waitFor(() => expect(within(card).getByRole('checkbox', { name: 'Also forget the saved connection' })).toBeInTheDocument())
    fireEvent.click(within(card).getByRole('checkbox', { name: 'Also forget the saved connection' }))
    fireEvent.click(within(card).getByRole('button', { name: 'Disconnect' }))
    await waitFor(() => expect(calls().filter((c) => c.action === 'disconnect')).toHaveLength(2))
    expect(calls().filter((c) => c.action === 'disconnect')[1]).toEqual({ action: 'disconnect', bridge: 'keepassxc', forgetAssociations: true, input: { forgetAssociations: true } })
    expect(await within(card).findByText(/saved connection was forgotten/)).toBeInTheDocument()
  })

  it('only KeePassXC gets the forget box and only Bitwarden the lock box', async () => {
    await open()
    expect(within(cardOf('keeper')).queryByRole('checkbox')).toBeNull()
    expect(within(cardOf('keepassxc')).getAllByRole('checkbox')).toHaveLength(1)
    // connect Bitwarden to see its box
    const bw = cardOf('bitwarden')
    fireEvent.click(within(bw).getByRole('button', { name: 'Connect Agent Access' }))
    await waitFor(() => expect(within(bw).getByRole('checkbox', { name: 'Also lock Bitwarden' })).toBeInTheDocument())
    fireEvent.click(within(bw).getByRole('checkbox', { name: 'Also lock Bitwarden' }))
    fireEvent.click(within(bw).getByRole('button', { name: 'Disconnect' }))
    await waitFor(() => expect(calls().some((c) => c.action === 'disconnect')).toBe(true))
    expect(calls().find((c) => c.action === 'disconnect')).toEqual({ action: 'disconnect', bridge: 'bitwarden', lock: true, input: { lock: true } })
  })
})

describe('refreshing and errors', () => {
  it('a failing refresh is an alert with the thrown message, and the cards stay', async () => {
    await open()
    handler = () => new Error('Settings could not reach the browser.')
    fireEvent.click(within(cardOf('protonpass')).getByRole('button', { name: 'Check again' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Settings could not reach the browser.')
    expect(cardOf('keeper')).toBeInTheDocument()
  })

  it('nothing secret is ever rendered, even if a reply carries it', async () => {
    install((payload) => (payload.action === 'list' ? { bridges: world.map((card) => ({ ...card, password: PASSWORD, session: SESSION, token: 'tok-FIXTURE', username: 'carol@example.test', code: '123456', masterPassword: 'hunter2' })) } : undefined))
    await open()
    const html = document.body.innerHTML
    for (const secret of [PASSWORD, SESSION, 'tok-FIXTURE', 'carol@example.test', '123456', 'hunter2']) expect(html).not.toContain(secret)
  })

  it('every action goes to vault.bridges and nowhere else', async () => {
    await open()
    fireEvent.click(within(cardOf('keeper')).getByRole('button', { name: 'Test' }))
    await waitFor(() => expect(calls().some((c) => c.action === 'test')).toBe(true))
    const names = new Set(invoke.mock.calls.map((call) => call[0]))
    expect([...names]).toEqual(['vault.bridges'])
  })
})

describe('a manager remembered from before the restart', () => {
  it('says "Connected, unlock to use" and still offers the way to unlock', async () => {
    const { badgeFor, normalizeBridgeCard } = await import('./bridges-model')
    const card = normalizeBridgeCard({ id: 'bitwarden', name: 'Bitwarden', installed: true, state: 'locked', connected: false, remembered: true, message: 'Connected - unlock to use', connectNeeds: 'session' })!
    expect(badgeFor(card)).toEqual({ label: 'Connected, unlock to use', tone: 'warn' })
    expect(card.message).toBe('Connected - unlock to use')
    expect(badgeFor({ ...card, connected: true })).toEqual({ label: 'Connected', tone: 'on' })
  })
})

describe('beta honesty (NEW-A): no manager has run against a real install yet', () => {
  it('every one of the seven cards says "Beta: not yet tested with a real <Manager> install", and the section says why', async () => {
    await open()
    expect(screen.getByTestId('bridges-beta').textContent).toMatch(/Beta: .*stand-ins, not yet with the real apps/)
    const names: Record<string, string> = { onepassword: '1Password', bitwarden: 'Bitwarden', keepassxc: 'KeePassXC', protonpass: 'Proton Pass', dashlane: 'Dashlane', lastpass: 'LastPass', keeper: 'Keeper' }
    for (const id of IDS) {
      expect(within(cardOf(id)).getByTestId(`bridge-beta-${id}`).textContent).toBe('Beta')
      expect(within(cardOf(id)).getByTestId(`bridge-beta-text-${id}`).textContent).toBe(`Beta: not yet tested with a real ${names[id]} install`)
    }
  })

  it('LastPass says it needs the native lpass.exe and how rare that is on Windows; no other card says it', async () => {
    await open()
    const note = within(cardOf('lastpass')).getByTestId('bridge-lastpass-native').textContent ?? ''
    expect(note).toMatch(/native lpass\.exe/)
    expect(note).toMatch(/Very few Windows PCs/)
    expect(note).toMatch(/import a LastPass CSV/)
    for (const id of IDS.filter((x) => x !== 'lastpass')) expect(within(cardOf(id)).queryByTestId('bridge-lastpass-native')).toBeNull()
  })
})
