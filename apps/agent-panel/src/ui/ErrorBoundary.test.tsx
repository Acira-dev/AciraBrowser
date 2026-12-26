// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// Round 101 (UI-11, founder P0 21 Nov): the failed state says what failed in the person's language, sits on the pane's text edge (never 0), and its log carries the error's name and message and the top three frames.
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fireEvent, render, screen } from '@testing-library/react'
import type { ReactElement } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ErrorBoundary, failureReport, topFrames } from './ErrorBoundary'

let explode = true
function Bomb(): ReactElement {
  if (explode) { const e = new TypeError('Cannot read properties of undefined (reading \'parts\')'); throw e }
  return <p>fine</p>
}
afterEach(() => { vi.restoreAllMocks(); explode = true })

describe('ErrorBoundary: the log', () => {
  it('names the error, its message, its first three frames and the first three components', () => {
    const err = new TypeError('x is undefined')
    err.stack = 'TypeError: x is undefined\n    at a (one.ts:1:1)\n    at b (two.ts:2:2)\n    at c (three.ts:3:3)\n    at d (four.ts:4:4)'
    const report = failureReport('This chat', err, '\n    at ChatView (ChatView.tsx:1)\n    at Messages (Messages.tsx:2)\n    at RunBlock (RunBlock.tsx:3)\n    at App (App.tsx:4)')
    expect(report[0]).toBe('panel component failed')
    expect(report[1]).toBe('This chat')
    expect(report[2]).toBe('TypeError: x is undefined')
    expect(report[3]).toBe('stack: at a (one.ts:1:1) | at b (two.ts:2:2) | at c (three.ts:3:3)')
    expect(report[4]).toBe('components: at ChatView (ChatView.tsx:1) | at Messages (Messages.tsx:2) | at RunBlock (RunBlock.tsx:3)')
    expect(topFrames(undefined)).toBe('')
    expect(failureReport(undefined, 'a string', null).slice(2, 3)).toEqual(['Error: a string'])
  })

  it('logs once through console.error when a child throws, and Try again renders the child again', () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    render(<ErrorBoundary label="This chat" message="chat" fill><Bomb /></ErrorBoundary>)
    const calls = log.mock.calls.filter(c => c[0] === 'panel component failed')
    expect(calls).toHaveLength(1)
    expect(calls[0]![2]).toBe('TypeError: Cannot read properties of undefined (reading \'parts\')')
    expect(String(calls[0]![3]).startsWith('stack: at ')).toBe(true)
    explode = false
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(screen.getByText('fine')).toBeInTheDocument()
  })
})

describe('ErrorBoundary: the failed state', () => {
  it('fills a pane as one group (the words, then the browser\'s quiet button) and stays one line inline', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const { container, unmount } = render(<ErrorBoundary label="This chat" message="chat" fill><Bomb /></ErrorBoundary>)
    const note = container.querySelector('.ap-failed')!
    expect(note.classList.contains('ap-failed--fill')).toBe(true)
    expect(note).toHaveAttribute('role', 'note')
    expect(note.querySelector('.ap-failed__text')).toHaveTextContent('This chat couldn’t be shown.')
    expect(note.querySelector('button')!.className).toContain('acira-button-quiet')
    unmount()
    const inline = render(<ErrorBoundary label="The reason" message="reason"><Bomb /></ErrorBoundary>).container.querySelector('.ap-failed')!
    expect(inline.classList.contains('ap-failed--fill')).toBe(false)
    expect(inline).toHaveTextContent('The reason couldn’t be shown.')
    expect(render(<ErrorBoundary label="This step"><Bomb /></ErrorBoundary>).container.querySelector('.ap-failed__text')).toHaveTextContent('This part couldn’t be shown.')
  })

  it('a pane-filling failure sits on the pane\'s text edge token, never at 0 (styles.css)', () => {
    const css = readFileSync(path.resolve(__dirname, 'styles.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    const fill = [...css.matchAll(/([^{}]*)\{([^{}]*)\}/g)].find(m => /\.ap-failed--fill\s*\{?$/.test(m[1].trim()))
    expect(fill, '.ap-failed--fill rule').toBeTruthy()
    expect(fill![2]).toMatch(/padding:[^;]*var\(--ap-gutter\)/)
    expect(css).toMatch(/\[data-surface="page"\] \.ap-failed--fill \{ padding-inline: var\(--ap-side/)
  })
})

describe('ErrorBoundary: the words are in all 13 catalogs', () => {
  const dir = path.resolve(__dirname, '..', '..', '..', '..', 'src', 'i18n')
  const langs = readdirSync(dir).filter(f => f.endsWith('.json') && f !== 'converted.json')
  const ids = ['chat', 'replay', 'activity', 'reason', 'gallery', 'part'].map(k => `pc.failed.${k}`).concat('pc.failed.retry')
  it('every language has every message', () => {
    expect(langs).toHaveLength(13)
    const missing: string[] = []
    for (const f of langs) {
      const cat = JSON.parse(readFileSync(path.join(dir, f), 'utf8')) as Record<string, string>
      for (const id of ids) if (typeof cat[id] !== 'string' || !cat[id]!.trim()) missing.push(`${f}: ${id}`)
    }
    expect(missing).toEqual([])
  })
})
