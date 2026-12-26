// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// Full screen: the page a task works on stands beside the chat, only where both fit; a press watches the real one beside the chat; it is a picture the task already has, never a second capture.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { paneStore } from '../../chats/rowWords'
import { setIpcForTests } from '../../ipc/client'
import { appStore } from '../../state/app'
import { fitsBeside, PageBeside } from './PageBeside'

const page = { tabId: 'p1', host: 'shop.example', title: 'Cart', image: 'data:image/jpeg;base64,AAAA', inert: false }
const invoke = vi.fn(async () => ({ ok: true, result: { ok: true } }))
beforeEach(() => { invoke.mockClear(); setIpcForTests({ invoke: invoke as never, onShell: (() => () => undefined) as never } as never); paneStore.set(() => ({ width: 1400 })); appStore.set(s => ({ ...s, surface: 'page', split: false })) })
afterEach(() => { cleanup(); setIpcForTests(undefined); appStore.set(s => ({ ...s, surface: 'side' })) })

describe('the page beside the chat', () => {
  it('fits only where the chat keeps its room, the rail counted', () => {
    expect([fitsBeside(1100, false), fitsBeside(1040, false), fitsBeside(1300, true), fitsBeside(1330, true)]).toEqual([true, false, false, true])
  })
  it('is there in full screen while the task has a page with a picture; the chat makes room; a press watches the real page', () => {
    const { rerender } = render(<PageBeside page={page} />)
    const n = screen.getByRole('button', { name: 'Show the page: Cart' })
    expect(n.querySelector('img')!.getAttribute('src')).toBe(page.image)
    expect(document.documentElement.dataset.pageBeside).toBe('open')
    fireEvent.click(n)
    expect(invoke.mock.calls).toEqual([['shell.expand', { pages: { action: 'watch', tabId: 'p1' } }]])
    rerender(<PageBeside page={null} />)
    expect(screen.queryByTestId('page-beside')).toBeNull()
    expect(document.documentElement.dataset.pageBeside).toBeUndefined()
  })
  it('is not there in the side panel, in a split, without a picture or in a narrow window', () => {
    render(<PageBeside page={{ ...page, image: null }} />); expect(screen.queryByTestId('page-beside')).toBeNull(); cleanup()
    for (const over of [{ surface: 'side' as const }, { split: true }]) { act(() => appStore.set(s => ({ ...s, surface: 'page', split: false, ...over }))); render(<PageBeside page={page} />); expect(screen.queryByTestId('page-beside')).toBeNull(); cleanup() }
    act(() => { appStore.set(s => ({ ...s, surface: 'page', split: false })); paneStore.set(() => ({ width: 1000 })) })
    render(<PageBeside page={page} />); expect(screen.queryByTestId('page-beside')).toBeNull()
  })
})
