// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// B1410 (founder, 16 Dec 2026, picture 20: "Its old town is a World He↓ge site"): "Jump to latest" floated over the answer's words. While it is shown the thread says so (data-jump) and its bottom
// fade grows to the arrow's height, so no word is drawn under it; the land-once rule (landOnce.test.tsx) is unchanged: the same landing, the same scroll.
import { readFileSync } from 'node:fs'
import { cleanup, fireEvent, render } from '@testing-library/react'
import type { UIMessage } from 'ai'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { setIpcForTests } from '../ipc/client'
import { resetRunsForTests } from '../state/runs'
import { forgetPlacesForTests, Messages } from './Messages'

const msg = (id: string, role: 'user' | 'assistant', text: string): UIMessage => ({ id, role, parts: [{ type: 'text', text }] }) as UIMessage
const ASKED = msg('u1', 'user', 'tell me about Lyon')
const LONG = msg('a1', 'assistant', 'Lyon had 522,250 people at the 2021 census.\n\n- It is the third city of France.\n- Its old town is a World Heritage site.')
const PANE = 400, THREAD = 2000
const own = ['scrollHeight', 'clientHeight', 'offsetHeight', 'offsetTop'] as const
beforeEach(() => {
  forgetPlacesForTests(); setRegistryForTests(buildRegistry({})); resetRunsForTests(); setIpcForTests({ invoke: (async () => undefined) as never })
  const isThread = (e: HTMLElement) => e.classList.contains('ap-messages'), isAnswer = (e: HTMLElement) => e.classList.contains('ap-bubble--agent')
  Object.defineProperty(HTMLElement.prototype, 'scrollHeight', { configurable: true, get() { return isThread(this as HTMLElement) ? THREAD : 0 } })
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get() { return isThread(this as HTMLElement) ? PANE : 0 } })
  Object.defineProperty(HTMLElement.prototype, 'offsetHeight', { configurable: true, get() { return isAnswer(this as HTMLElement) ? 1500 : 0 } })
  Object.defineProperty(HTMLElement.prototype, 'offsetTop', { configurable: true, get() { return isAnswer(this as HTMLElement) ? 300 : 0 } })
  let now = 10_000; vi.spyOn(performance, 'now').mockImplementation(() => (now += 16))
})
afterEach(() => {
  cleanup(); vi.restoreAllMocks(); setRegistryForTests(undefined); setIpcForTests(undefined)
  for (const k of own) delete (HTMLElement.prototype as unknown as Record<string, unknown>)[k]
})

describe('"Jump to latest" never covers words', () => {
  it('the thread carries data-jump exactly while the arrow is shown', () => {
    const view = render(<Messages chatId="c-jump" messages={[ASKED, LONG]} streaming={false} onRunAgain={() => undefined} />)
    const el = view.getByRole('log')
    expect(view.queryByTestId('jump-latest')).not.toBeNull()
    expect(el.hasAttribute('data-jump')).toBe(true)
    fireEvent.click(view.getByTestId('jump-latest'))
    expect(view.queryByTestId('jump-latest')).toBeNull()
    expect(el.hasAttribute('data-jump')).toBe(false)
  })

  it('while it is shown the bottom fade is fully clear from above the arrow down to the edge', () => {
    const wait = readFileSync('src/ui/r101-wait.css', 'utf8'), look = readFileSync('src/ui/look.css', 'utf8')
    // both stand on the box (--au-dock is its height): px above it
    const arrowTop = Number(look.match(/\.app \.ap-jump \{ bottom: calc\(var\(--au-dock, 0px\) \+ (\d+)px\)/)![1]) + Number(wait.match(/\.app \.ap-jump \{[^}]*height:\s*(\d+)px/)![1])
    const rule = look.match(/\.ap-messages\[data-jump\]:dir\(rtl\) \{([^}]*)\}/)
    expect(rule, 'the fade rule for a shown arrow').not.toBeNull()
    const clearFrom = Number(rule![1]!.match(/transparent calc\(100% - var\(--au-dock, 0px\) - (\d+)px\)/)![1])
    expect(clearFrom).toBeGreaterThanOrEqual(arrowTop) // nothing visible at or under the arrow
    const solidUntil = Number(rule![1]!.match(/black calc\(100% - var\(--au-dock, 0px\) - (\d+)px\)/)![1])
    expect(solidUntil).toBeGreaterThan(clearFrom) // and the words above fade out before it, not cut
    expect(look.indexOf('.ap-messages[data-jump]')).toBeGreaterThan(look.indexOf('.ap-messages:dir(rtl) {')) // the last word on the thread's fade
  })
})
