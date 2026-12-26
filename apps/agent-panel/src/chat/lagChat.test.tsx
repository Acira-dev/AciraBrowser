// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// LAG-CHAT (24 Dec): while an answer streams, a finished block is drawn once (only the growing last block renders again), and the thread redraws at most every STREAM_THROTTLE_MS.
import { render } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'

const tables = vi.hoisted(() => ({ renders: 0 }))
vi.mock('./ResultTable', () => ({ ResultTable: () => { tables.renders++; return <table /> } }))
import { Markdown } from './markdown'

describe('LAG-CHAT: streaming draws only what changed', () => {
  it('a finished table is not drawn again while the words after it stream in', () => {
    const head = '| Print | Price |\n|---|---|\n| Blue bay | €74 |\n| Low tide | €64 |\n\n'
    const { rerender } = render(<Markdown streaming text={head + 'That'} />)
    const first = tables.renders
    for (const more of [' is', ' everything', ' I found', ' on the page.']) rerender(<Markdown streaming text={head + 'That' + more} />)
    expect(first).toBe(1)
    expect(tables.renders).toBe(1)
  })
  it('build 36 (c): a message whose words did not change is not parsed again when the thread re-renders', () => {
    const text = '| Print | Price |\n|---|---|\n| Blue bay | €74 |\n\nDone.'
    const before = tables.renders
    const { rerender } = render(<Markdown text={text} noCopy={['rm -rf']} />)
    expect(tables.renders).toBe(before + 1)
    rerender(<Markdown text={text} noCopy={['rm -rf']} />) // a new array with the same words: the same rule
    rerender(<Markdown text={text} noCopy={['rm -rf']} />)
    expect(tables.renders).toBe(before + 1)
    rerender(<Markdown text={text + ' More.'} noCopy={['rm -rf']} />)
    expect(document.body.textContent).toContain('More.')
  })
  it('the chat hook throttles its redraws while a stream runs', () => {
    const src = readFileSync(path.resolve(__dirname, 'useAgentChat.ts'), 'utf8')
    expect(src).toMatch(/useChat<UIMessage>\(\{ id: chatId, transport, throttle: STREAM_THROTTLE_MS \}\)/)
    expect(src).toMatch(/export const STREAM_THROTTLE_MS = 32\b/)
  })
})
