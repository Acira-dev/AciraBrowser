// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// Settings > About: version, licence, notices, source address (placeholder until the founder sets one), legal links. Shapes of F's shell channels about.info / about.openLegal.
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { setIpcForTests } from '../../ipc/client'
import { createMockBridge, type MockBridge } from '../../ipc/mock'
import { AboutSection } from './AboutSection'
import { feature } from './index'
import { httpsLink, normalizeAbout, normalizeOpen } from './about'

const info = (over: Record<string, unknown> = {}) => ({
  name: 'Acira Agentic', version: '1.2.3', packaged: false, platform: 'win32', arch: 'x64', engine: { electron: '44.9.3', chrome: '142.0.1' },
  license: { id: 'AGPL-3.0-only', name: 'GNU Affero General Public License, version 3 only', url: 'https://www.gnu.org/licenses/agpl-3.0.html' },
  files: { license: true, notices: true, source: true },
  links: { terms: null, privacy: null, refund: null, support: null, supportEmail: null, source: null },
  ...over,
})

describe('about shapes', () => {
  it('keeps only plain https addresses and e-mail shapes, strips invisible characters, and refuses an answer with no version', () => {
    expect(httpsLink('https://example.com/terms')).toBe('https://example.com/terms')
    for (const bad of ['http://example.com', 'javascript:alert(1)', 'file:///c:/x', 'https://user:pw@example.com/', '', null, 5]) expect(httpsLink(bad), String(bad)).toBeNull()
    const a = normalizeAbout(info({ links: { terms: 'https://example.com/t', privacy: 'http://insecure', refund: 'javascript:x', support: null, supportEmail: 'help@example.com', source: 'https://github.com/x/y' }, version: '1.2.3\u202E' }))!
    expect(a.version).toBe('1.2.3')
    expect(a.links).toEqual({ terms: 'https://example.com/t', privacy: null, refund: null, support: null, supportEmail: 'help@example.com', source: 'https://github.com/x/y' })
    expect(a.engine).toBe('Electron 44.9.3, Chromium 142.0.1')
    for (const bad of [null, 'x', {}, { version: '' }]) expect(normalizeAbout(bad)).toBeNull()
    expect(normalizeOpen({ ok: true })).toEqual({ kind: 'opened' })
    expect(normalizeOpen({ ok: false, message: 'Nope.' })).toEqual({ kind: 'error', message: 'Nope.' })
  })
  it('registers in the settings registry as About', () => {
    const s = feature.settings as { id: string; title: string }
    expect(s.id).toBe('about'); expect(s.title).toBe('About')
  })
})

describe('Settings > About', () => {
  let bridge: MockBridge
  const answer = (value: unknown, open: unknown = { ok: true }) => {
    bridge = createMockBridge({ speed: 25 })
    const base = bridge.invoke.bind(bridge)
    bridge.invoke = (async (channel: string, payload?: unknown) => {
      const name = channel.replace(/^acira-agent:/, '')
      if (name === 'about.info') { bridge.calls.push({ channel, payload }); return value }
      if (name === 'about.openLegal') { bridge.calls.push({ channel, payload }); return open }
      return base(channel, payload)
    }) as MockBridge['invoke']
    window.aciraAgent = bridge
    setIpcForTests(undefined)
  }
  beforeEach(() => { answer(info()) })
  afterEach(() => { delete window.aciraAgent; setIpcForTests(undefined) })
  const called = (name: string) => bridge.calls.filter(c => c.channel === `acira-agent:${name}`)

  it('99 SETP-13: an installed build never says an address "has not been set"; a development build still does', async () => {
    answer(info({ packaged: true }))
    const { unmount } = render(<AboutSection />)
    await screen.findByText('Source code')
    expect(screen.queryByTestId('source-placeholder')).toBeNull()
    expect(screen.queryByTestId('legal-none')).toBeNull()
    expect(screen.queryByText('Legal and support')).toBeNull()
    unmount()
    answer(info({ packaged: false }))
    render(<AboutSection />)
    expect(await screen.findByTestId('source-placeholder')).toHaveTextContent('has not been set')
  })

  it('BLD-1: shows the build stamp (commit, browser UI time, agent UI time) and, when they are far apart, says the build is mixed', async () => {
    answer(info({ build: { commit: 'a88d471a', chromeBuiltAt: '2026-11-18T10:00:00.000Z', panelBuiltAt: '2026-11-18T10:02:00.000Z', mixed: '' } }))
    const { unmount } = render(<AboutSection />)
    const stamp = await screen.findByTestId('build-stamp')
    expect(stamp.textContent).toMatch(/^Build a88d471a · browser UI built .+ · agent UI built .+/)
    expect(screen.queryByTestId('build-mixed')).toBeNull()
    unmount()
    answer(info({ build: { commit: 'a88d471a', chromeBuiltAt: '2026-11-17T22:40:00.000Z', panelBuiltAt: '2026-11-18T11:57:00.000Z', mixed: 'browser' } }))
    render(<AboutSection />)
    expect((await screen.findByTestId('build-mixed')).textContent).toBe('This build is mixed: the browser UI is older than the agent UI. Rebuild.')
  })

  it('shows the version, the licence and the third-party notices (BrowserOS named)', async () => {
    render(<AboutSection />)
    const root = await screen.findByTestId('about')
    expect(root).toHaveTextContent('version 1.2.3')
    expect(root).toHaveTextContent('GNU Affero General Public License')
    expect(root).toHaveTextContent('AGPL-3.0-only')
    expect(root).toHaveTextContent('BrowserOS')
    expect(root).toHaveTextContent('Electron 44.9.3')
  })

  it('says the source address has not been set (a placeholder, no dead link) and points at the written offer', async () => {
    render(<AboutSection />)
    expect(await screen.findByTestId('source-placeholder')).toHaveTextContent('has not been set')
    expect(screen.queryByRole('button', { name: /Open the source code/ })).toBeNull()
    expect(screen.getByRole('button', { name: /Read the source offer/ })).toBeTruthy()
    expect(screen.getByTestId('legal-none')).toBeTruthy()
  })

  it('with the addresses set: the source link and the legal pages open through the shell, the support e-mail is shown', async () => {
    answer(info({ links: { terms: 'https://example.com/terms', privacy: 'https://example.com/privacy', refund: 'https://example.com/refund', support: 'https://example.com/help', supportEmail: 'help@example.com', source: 'https://github.com/acira/agentic' } }))
    render(<AboutSection />)
    fireEvent.click(await screen.findByRole('button', { name: /Open the source code/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Privacy policy' }))
    const opened = called('open-link').map(c => (c.payload as { url: string }).url)
    expect(opened).toEqual(['https://github.com/acira/agentic', 'https://example.com/privacy'])
    expect(screen.getByRole('button', { name: 'Terms of service' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Refund policy' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Support' })).toBeTruthy()
    expect(screen.getByText('help@example.com')).toBeTruthy()
    expect(screen.queryByTestId('source-placeholder')).toBeNull()
  })

  it('Read the license / notices / source offer ask the shell to open that file; a refusal is said in plain words', async () => {
    answer(info(), { ok: false, message: 'Windows could not open that document.' })
    render(<AboutSection />)
    fireEvent.click(await screen.findByRole('button', { name: 'Read the license' }))
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('could not open'))
    fireEvent.click(screen.getByRole('button', { name: /third-party notices/i }))
    expect(called('about.openLegal').map(c => (c.payload as { which: string }).which)).toEqual(['license', 'notices'])
  })

  it('a file that is not in this installation has no button; the gnu.org link is still there', async () => {
    answer(info({ files: { license: false, notices: false, source: false } }))
    render(<AboutSection />)
    await screen.findByTestId('about')
    expect(screen.queryByRole('button', { name: 'Read the license' })).toBeNull()
    expect(screen.queryByRole('button', { name: /third-party notices/i })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'License on gnu.org' }))
    expect((called('open-link')[0].payload as { url: string }).url).toBe('https://www.gnu.org/licenses/agpl-3.0.html')
  })

  it('when main cannot be reached it still shows the licence and says the version is unknown', async () => {
    answer(null)
    render(<AboutSection />)
    expect(await screen.findByRole('status')).toHaveTextContent('could not be read')
    expect(screen.getByTestId('about')).toHaveTextContent('AGPL-3.0-only')
  })
})
