// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// Settings > Phone on a fake IPC: opt-in toggle with the chosen private address, QR that is drawn (never shown as text) and expires, devices, Revoke.
import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setIpcForTests, type IpcClient } from '../../ipc/client'
import { feature } from './index'
import { countdown, normalizeRelay, normalizeStatus, relayReasonText, relayStateText, seenText } from './model'
import { PhoneSection } from './PhoneSection'

const URL_OK = 'http://192.168.1.20:47822/p/#k=SECRETSECRETSECRETSECRETSECRETSECRETSECRET1&d=device0123456'
const off = { enabled: false, ip: null, port: 47822, candidates: [{ ip: '192.168.1.20', name: 'Wi-Fi' }, { ip: '10.0.0.5', name: 'Ethernet' }], devices: [], pairing: null }

let invoke: ReturnType<typeof vi.fn>
let status: Record<string, unknown>
beforeEach(() => {
  vi.useFakeTimers()
  status = { ...off }
  invoke = vi.fn(async (name: string, payload?: any) => {
    if (name === 'phone.status') return status
    if (name === 'phone.pair') {
      if (payload.action === 'enable') status = { ...status, enabled: true, ip: payload.ip }
      else if (payload.action === 'disable') status = { ...off, devices: status.devices }
      else status = { ...status, pairing: { deviceId: 'device0123456', expiresAt: Date.now() + 5 * 60 * 1000, url: URL_OK } }
      return status
    }
    if (name === 'phone.revoke') { status = { ...status, devices: [] }; return { ok: true, status } }
    return { ok: true }
  })
  setIpcForTests({ available: true, invoke: invoke as unknown as IpcClient['invoke'], onChunk: () => () => undefined, onEvent: () => () => undefined, onShell: () => () => undefined })
})
afterEach(() => {
  vi.useRealTimers()
  setIpcForTests(undefined)
})

const flush = async () => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(10)
  })
}

describe('model', () => {
  it('accepts only an http LAN pairing url and well-formed rows', () => {
    expect(normalizeStatus({ ...off, pairing: { deviceId: 'd', expiresAt: 5, url: 'javascript:alert(1)' } }).pairing).toBeNull()
    expect(normalizeStatus({ ...off, pairing: { deviceId: 'd', expiresAt: 5, url: 'https://evil.test/p/#k=1' } }).pairing).toBeNull()
    expect(normalizeStatus({ ...off, pairing: { deviceId: 'd', expiresAt: 5, url: URL_OK } }).pairing).toMatchObject({ deviceId: 'd' })
    expect(normalizeStatus(undefined)).toMatchObject({ enabled: false, port: 47822, devices: [], candidates: [] })
    expect(normalizeStatus({ devices: [{ deviceId: 'x', name: '' }, { name: 'no id' }] }).devices).toEqual([{ deviceId: 'x', name: 'Phone', pairedAt: null, lastSeenAt: null, pairedVia: 'lan' }])
  })
  it('countdown and last seen', () => {
    expect(countdown(10_000 + 252_000, 10_000)).toBe('4:12')
    expect(countdown(10_000, 10_000)).toBeNull()
    expect(seenText({ deviceId: 'a', name: 'P', pairedAt: 0, lastSeenAt: 100_000 }, 130_000)).toBe('Seen just now')
    expect(seenText({ deviceId: 'a', name: 'P', pairedAt: 0, lastSeenAt: 0 }, 5 * 60_000 + 1)).toBe('Seen 5 min ago')
    expect(seenText({ deviceId: 'a', name: 'P', pairedAt: null, lastSeenAt: null }, 1)).toBe('Paired')
  })
})

describe('PhoneSection', () => {
  it('registers Settings > Phone', () => {
    expect(feature.settings).toMatchObject({ id: 'phone', title: 'Phone' })
  })

  it('says nothing about the Windows firewall on a Mac or on Linux', async () => {
    const platform = vi.spyOn(window.navigator, 'platform', 'get').mockReturnValue('MacIntel')
    try {
      render(<PhoneSection />)
      await flush()
      expect(screen.queryByText(/choose Private networks/)).toBeNull()
    } finally { platform.mockRestore() }
  })

  it('is off until turned on, with the chosen private address and the firewall note', async () => {
    render(<PhoneSection />)
    await flush()
    const toggle = screen.getByRole('checkbox', { name: /Let a paired phone/ }) as HTMLInputElement
    expect(toggle.checked).toBe(false)
    expect(screen.getByText(/choose Private networks/)).toBeInTheDocument()
    const select = screen.getByLabelText('Address your phone should use') as HTMLSelectElement
    expect(select.options).toHaveLength(2)
    expect(select.value).toBe('192.168.1.20')
    fireEvent.change(select, { target: { value: '10.0.0.5' } })
    fireEvent.click(toggle)
    await flush()
    expect(invoke).toHaveBeenCalledWith('phone.pair', { action: 'enable', ip: '10.0.0.5' })
    expect(screen.getByText(/Listening on 10\.0\.0\.5:47822/)).toBeInTheDocument()
  })

  it('draws the QR code as an image, never as text, and it expires', async () => {
    status = { ...off, enabled: true, ip: '192.168.1.20' }
    render(<PhoneSection />)
    await flush()
    fireEvent.click(screen.getByRole('button', { name: 'Show QR code' }))
    await flush()
    const qr = screen.getByRole('img', { name: 'QR code to pair a phone' })
    expect(qr.querySelectorAll('path')).toHaveLength(1)
    expect(qr.querySelector('path')?.getAttribute('d')?.length).toBeGreaterThan(200)
    expect(document.body.textContent).not.toContain('SECRETSECRET')
    expect(document.body.textContent).not.toContain('#k=')
    expect(screen.getByText(/works once and expires in [45]:\d\d/)).toBeInTheDocument()
    // five minutes later the code is gone and a new one can be asked for
    status = { ...status, pairing: { deviceId: 'device0123456', expiresAt: Date.now() + 5 * 60 * 1000, url: URL_OK } }
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5 * 60 * 1000 + 4000)
    })
    expect(screen.queryByRole('img', { name: 'QR code to pair a phone' })).toBeNull()
    expect(screen.getByText('The last code expired.')).toBeInTheDocument()
  })

  it('says next to a phone paired over plain Wi-Fi that it is re-paired for full approvals, and not next to one paired through the relay (SEC-L2b)', async () => {
    status = { ...off, enabled: true, ip: '192.168.1.20', devices: [
      { deviceId: 'dev1', name: 'Pixel 9', pairedAt: 1, lastSeenAt: 2, pairedVia: 'lan' },
      { deviceId: 'dev2', name: 'iPhone', pairedAt: 1, lastSeenAt: 2, pairedVia: 'relay' },
      { deviceId: 'dev3', name: 'Old phone', pairedAt: 1, lastSeenAt: 2 },
    ] }
    render(<PhoneSection />)
    await flush()
    const rows = screen.getAllByRole('listitem').filter((li) => li.className.includes('ap-phone__device'))
    expect(rows.map((r) => r.textContent?.includes('Re-pair this phone to approve everything from it'))).toEqual([true, false, true])
  })

  it('lists paired phones with last seen and removes one', async () => {
    status = { ...off, enabled: true, ip: '192.168.1.20', devices: [{ deviceId: 'dev1', name: 'Pixel 9', pairedAt: Date.now() - 3600_000, lastSeenAt: Date.now() - 120_000 }] }
    render(<PhoneSection />)
    await flush()
    expect(screen.getByText('Pixel 9')).toBeInTheDocument()
    expect(screen.getByText('Seen 2 min ago')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Remove Pixel 9' }))
    await flush()
    expect(invoke).toHaveBeenCalledWith('phone.revoke', { deviceId: 'dev1' })
    expect(screen.getByText('No phone is paired.')).toBeInTheDocument()
  })

  it('states what a phone can and cannot do and that the link is not encrypted', async () => {
    render(<PhoneSection />)
    await flush()
    expect(screen.getByText(/^A phone can Allow once, Deny or Stop\. It cannot add rules or choose Always\./)).toBeInTheDocument()
    expect(screen.getByText(/not encrypted/)).toBeInTheDocument()
  })

  it('shows the reason when turning it on fails', async () => {
    invoke.mockImplementation(async (name: string, payload?: any) => {
      if (name === 'phone.pair' && payload.action === 'enable') throw new Error('Choose a private network address (for example 192.168.x.x).')
      return status
    })
    render(<PhoneSection />)
    await flush()
    fireEvent.click(screen.getByRole('checkbox', { name: /Let a paired phone/ }))
    await flush()
    expect(screen.getByRole('alert')).toHaveTextContent('Choose a private network address')
  })

  it('says so when no private network exists', async () => {
    status = { ...off, candidates: [] }
    render(<PhoneSection />)
    await flush()
    expect(screen.getByText(/No private network was found/)).toBeInTheDocument()
    expect((screen.getByRole('checkbox', { name: /Let a paired phone/ }) as HTMLInputElement).disabled).toBe(true)
  })
})

const relayOff = { available: true, reason: null, enabled: false, state: 'off', connected: false, error: null, pageUrl: 'https://phone.example.test/p/' }
const HOSTED = 'https://phone.example.test/p/#k=SECRETSECRETSECRETSECRETSECRETSECRETSECRET1&d=device0123456&r=abc'

describe('internet relay ("from anywhere")', () => {
  it('normalizes the relay status and its reasons', () => {
    expect(normalizeRelay(undefined)).toMatchObject({ available: false, reason: 'not_configured', enabled: false, state: 'off' })
    expect(normalizeRelay({ available: true, enabled: true, state: 'connected', connected: true, pageUrl: 'https://p.test/p/' })).toMatchObject({ available: true, reason: null, connected: true, pageUrl: 'https://p.test/p/' })
    expect(normalizeRelay({ available: true, pageUrl: 'javascript:alert(1)' }).pageUrl).toBeNull()
    expect(normalizeRelay({ available: true, state: 'weird' }).state).toBe('off')
    expect(relayReasonText('not_allowed')).toMatch(/cannot be used/)
    expect(relayReasonText('nope')).toMatch(/not available yet/)
    expect(relayStateText({ ...normalizeRelay(relayOff), enabled: true, state: 'connecting' })).toBe('Connecting to Acira Cloud...')
    expect(relayStateText({ ...normalizeRelay(relayOff), enabled: true, state: 'error' })).toMatch(/Trying again/)
    expect(relayStateText({ ...normalizeRelay(relayOff), enabled: true, state: 'connected', connected: true })).toBe('Connected to Acira Cloud.')
  })

  it('accepts a pairing url on the cloud-hosted page and still refuses other schemes', () => {
    const withRelay = { ...off, relay: relayOff }
    expect(normalizeStatus({ ...withRelay, pairing: { deviceId: 'd', expiresAt: 5, url: HOSTED } }).pairing).toMatchObject({ url: HOSTED })
    expect(normalizeStatus({ ...withRelay, pairing: { deviceId: 'd', expiresAt: 5, url: 'https://evil.test/p/#k=1' } }).pairing).toBeNull() // not the hosted page main reported
    expect(normalizeStatus({ ...off, pairing: { deviceId: 'd', expiresAt: 5, url: HOSTED } }).pairing).toBeNull() // no relay, no hosted page
    expect(normalizeStatus({ ...withRelay, pairing: { deviceId: 'd', expiresAt: 5, url: 'data:text/html,<script>#k=' } }).pairing).toBeNull()
    expect(normalizeStatus({ ...withRelay, pairing: { deviceId: 'd', expiresAt: 5, url: 'https://phone.example.test/p/' } }).pairing).toBeNull() // no secret in it: not a pairing address
  })

  it('without Acira Cloud the switch is off and disabled, with the reason, and Wi-Fi approvals are unaffected', async () => {
    render(<PhoneSection />)
    await flush()
    const box = screen.getByRole('checkbox', { name: /from anywhere/ }) as HTMLInputElement
    expect(box.disabled).toBe(true)
    expect(box.checked).toBe(false)
    expect(screen.getByText(/Acira Cloud is not available yet\. Same Wi-Fi approvals still work\./)).toBeInTheDocument()
    expect((screen.getByRole('checkbox', { name: /Let a paired phone/ }) as HTMLInputElement).disabled).toBe(false)
  })

  it('with Acira Cloud configured the switch turns the relay on and off and shows its state', async () => {
    status = { ...off, relay: relayOff }
    invoke.mockImplementation(async (name: string, payload?: any) => {
      if (name === 'phone.status') return status
      if (name === 'phone.pair') {
        if (payload.action === 'relay_enable') status = { ...status, relay: { ...relayOff, enabled: true, state: 'connecting' } }
        else if (payload.action === 'relay_disable') status = { ...status, relay: relayOff }
        return status
      }
      return { ok: true }
    })
    render(<PhoneSection />)
    await flush()
    const box = screen.getByRole('checkbox', { name: /from anywhere/ }) as HTMLInputElement
    expect(box.disabled).toBe(false)
    expect(screen.getByText(/only carries scrambled messages that only your phone and this PC can read/)).toBeInTheDocument()
    fireEvent.click(box)
    await flush()
    expect(invoke).toHaveBeenCalledWith('phone.pair', { action: 'relay_enable' })
    expect(screen.getByText('Connecting to Acira Cloud...')).toBeInTheDocument()
    status = { ...status, relay: { ...relayOff, enabled: true, state: 'connected', connected: true } }
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3100)
    })
    expect(screen.getByText('Connected to Acira Cloud.')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('checkbox', { name: /from anywhere/ }))
    await flush()
    expect(invoke).toHaveBeenCalledWith('phone.pair', { action: 'relay_disable' })
  })

  it('while a pairing code is showing the list refreshes every second, so a newly paired phone appears at once; otherwise the calm 3 s poll', async () => {
    status = { ...off, enabled: true, ip: '192.168.1.20', pairing: { deviceId: 'device0123456', expiresAt: Date.now() + 5 * 60 * 1000, url: URL_OK } }
    render(<PhoneSection />)
    await flush()
    expect(screen.getByText('No phone is paired.')).toBeInTheDocument()
    status = { ...status, pairing: null, devices: [{ deviceId: 'phone0000001', name: 'Campaign phone', pairedAt: Date.now(), lastSeenAt: Date.now() }] }
    // the code is still on screen in the first render, so the next refresh comes after ONE second
    await act(async () => { await vi.advanceTimersByTimeAsync(1100) })
    expect(screen.getByText('Campaign phone')).toBeInTheDocument()
    // no code any more: back to the slow poll
    const calls = () => invoke.mock.calls.filter((c) => c[0] === 'phone.status').length
    const before = calls()
    await act(async () => { await vi.advanceTimersByTimeAsync(2500) })
    expect(calls()).toBe(before)
    await act(async () => { await vi.advanceTimersByTimeAsync(700) })
    expect(calls()).toBeGreaterThan(before)
  })

  it('relay only (LAN off): the QR code is the cloud page and no LAN address is shown', async () => {
    status = { ...off, relay: { ...relayOff, enabled: true, state: 'connected', connected: true }, pairing: { deviceId: 'device0123456', expiresAt: Date.now() + 5 * 60 * 1000, url: HOSTED } }
    render(<PhoneSection />)
    await flush()
    expect(screen.getByRole('img', { name: 'QR code to pair a phone' })).toBeInTheDocument()
    expect(screen.queryByText(/Listening on/)).toBeNull()
    expect(document.body.textContent).not.toContain('SECRETSECRET')
  })

  it('relay on but no hosted page and no Wi-Fi listener: says phones paired on the Wi-Fi keep working, and offers no code', async () => {
    status = { ...off, relay: { ...relayOff, enabled: true, state: 'connected', connected: true, pageUrl: null } }
    render(<PhoneSection />)
    await flush()
    expect(screen.getByText(/Phones paired on your Wi-Fi keep working away from home/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Show QR code' })).toBeNull()
  })
})
