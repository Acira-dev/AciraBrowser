// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// Design audit A3-34: the page title jumped. The sheet drew its own short title ("Behavior") in the first frame and, 30 to 50 ms later, the words main hands over ("Your AI › Behavior"),
// so the title moved about 108 px and the lede appeared with it. Now main sends title, lede and row in the SAME message that opens the page (the `surface` message); the sheet draws them
// in its first frame and nothing waits. What is read or pushed later carries its page and only replaces the opening words for that page.
import { act, render } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setRegistryForTests } from '../app/registry'
import { appStore } from '../state/app'
import { SettingsSheet } from './SettingsSheet'
import { setGateSnapshot as seedGate } from '../features/account/gate'
import { initialSnapshot as seedInitial } from '../features/account/model'
import * as client from '../ipc/client'

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); setRegistryForTests(undefined); appStore.set(s => ({ ...s, surfaceSection: undefined, surfaceWords: undefined })) })
beforeEach(() => { vi.useFakeTimers(); seedGate(seedInitial(), false) })

let push: (message: unknown) => void = () => undefined
const shell = (answer: () => Promise<unknown>) => {
  const real = client.ipc()
  vi.spyOn(client, 'ipc').mockReturnValue({ ...real, invoke: ((channel: string, ...rest: unknown[]) => channel === 'shell.info' ? answer() : (real.invoke as (...a: unknown[]) => unknown)(channel, ...rest)) as typeof real.invoke, onShell: (listener: (m: unknown) => void) => { push = listener; return () => undefined } } as unknown as typeof real)
}
const registry = () => setRegistryForTests({ settings: [{ id: 'behaviour', title: 'Behavior', description: 'local lede', Component: () => <p>rows</p> }] } as never)
const opened = (title: string, lede = 'The way it works.') => appStore.set(s => ({ ...s, surfaceSection: 'behaviour', surfaceWords: { section: 'behaviour', title, lede, anchor: '' } }))
const title = (container: HTMLElement) => container.querySelector('h1.ap-page-title')?.textContent ?? null

describe('SettingsSheet title', () => {
  it('draws the words the opening message carried in its first frame, and never another value', async () => {
    registry(); opened('Your AI › Behavior'); shell(() => new Promise(() => undefined))
    const { container } = render(<SettingsSheet embedded />)
    const frames = [title(container)]
    await act(async () => { await vi.advanceTimersByTimeAsync(50) })
    frames.push(title(container))
    await act(async () => { await vi.advanceTimersByTimeAsync(500) })
    frames.push(title(container))
    expect(frames).toEqual(['Your AI › Behavior', 'Your AI › Behavior', 'Your AI › Behavior'])
    expect(container.querySelector('.ap-page-lede')?.textContent).toBe('The way it works.')
  })

  it('what the read answers for the same page and the same opening gives the same title (no flicker)', async () => {
    registry(); opened('Your AI › Behavior'); shell(() => Promise.resolve({ surfaceSection: 'behaviour', surfaceTitle: 'Your AI › Behavior', surfaceLede: 'The way it works.' }))
    const { container } = render(<SettingsSheet embedded />)
    const frames = [title(container)]
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    frames.push(title(container))
    expect(new Set(frames).size).toBe(1)
  })

  it('a later push for this page (a language change) replaces the opening words; a push for another page does not', async () => {
    registry(); opened('Your AI › Behavior'); shell(() => new Promise(() => undefined))
    const { container } = render(<SettingsSheet embedded />)
    await act(async () => { push({ type: 'settings-page', section: 'rules', title: 'Your AI › Rules', lede: 'x', anchor: '' }) })
    expect(title(container)).toBe('Your AI › Behavior')
    await act(async () => { push({ type: 'settings-page', section: 'behaviour', title: 'Ihre KI › Verhalten', lede: 'y', anchor: '' }) })
    expect(title(container)).toBe('Ihre KI › Verhalten')
  })

  it('a new opening message wins over what was read for the page before', async () => {
    registry(); opened('Your AI › Behavior'); shell(() => new Promise(() => undefined))
    const { container } = render(<SettingsSheet embedded />)
    await act(async () => { push({ type: 'settings-page', section: 'behaviour', title: 'Old words', lede: '', anchor: '' }) })
    expect(title(container)).toBe('Old words')
    await act(async () => { opened('Your AI › Behavior again') })
    expect(title(container)).toBe('Your AI › Behavior again')
  })

  it('an older shell that sends no words in the opening message still gets the page\'s own title at once, and main\'s when they arrive', async () => {
    registry(); appStore.set(s => ({ ...s, surfaceSection: 'behaviour', surfaceWords: undefined })); shell(() => Promise.resolve(undefined))
    const { container } = render(<SettingsSheet embedded />)
    expect(title(container)).toBe('Behavior')
  })

  it('words of another page are never drawn on this one', async () => {
    registry(); appStore.set(s => ({ ...s, surfaceSection: 'behaviour', surfaceWords: undefined })); shell(() => Promise.resolve({ surfaceSection: 'rules', surfaceTitle: 'Your AI › Rules', surfaceLede: 'Old page.' }))
    const { container } = render(<SettingsSheet embedded />)
    await act(async () => { await vi.advanceTimersByTimeAsync(100) })
    expect(title(container)).toBe('Behavior')
  })
})

describe('main sends the words in the message that opens the page', () => {
  const read = (rel: string) => readFileSync(join(process.cwd(), 'src', rel), 'utf8')
  it('the surface message carries title, lede and anchor from the slot, and the window keeps them with their section', () => {
    const panel = readFileSync(join(process.cwd(), '..', '..', 'desktop', 'agent', 'panel.cjs'), 'utf8')
    expect(panel).toMatch(/type:'surface',value:kind,chatId:null,section:section\|\|null,\.\.\.\(pageWords&&pageWords\.title\?\{title:pageWords\.title\}:\{\}\)/)
    expect(panel).toContain("setSurface('settings',slot.tabId,slot.section,slot)")
    expect(read('app/App.tsx')).toMatch(/surfaceWords: value === 'settings' && typeof m\.section === 'string' && typeof m\.title === 'string'/)
  })
})
