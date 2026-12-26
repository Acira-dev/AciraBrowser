import { describe, expect, test } from 'vitest'
import {
  clampText,
  estimateTextTokens,
  formatDiffText,
  formatSnapshotText,
  MAX_DIFF_TOKENS,
  MAX_SNAPSHOT_TOKENS,
  sliceTextByEstimatedTokens,
} from '../../src/tools/format'

describe('formatSnapshotText', () => {
  test('small snapshots pass through raw (no envelope, no truncation)', () => {
    const r = formatSnapshotText('- button "Go" [ref=e1]', 'https://a.test/')
    expect(r).toMatchObject({ text: '- button "Go" [ref=e1]', truncated: false })
  })

  test('empty page', () => {
    expect(formatSnapshotText('', 'x').text).toBe('(empty page)')
  })

  test('oversized snapshot is cut at a line boundary with a pointer to grep/scroll/read', () => {
    const lines = Array.from({ length: 20_000 }, (_, i) => `- button "Item ${i}" [ref=e${i + 1}]`)
    const r = formatSnapshotText(lines.join('\n'), 'x')
    expect(r.truncated).toBe(true)
    expect(estimateTextTokens(r.text)).toBeLessThanOrEqual(MAX_SNAPSHOT_TOKENS + 200)
    expect(r.text).toMatch(/Large snapshot/)
    expect(r.text).toMatch(/grep/)
    // cut at a whole line, not mid-ref
    const body = r.text.split('\n').slice(1)
    expect(body.every((l) => /\[ref=e\d+\]$/.test(l))).toBe(true)
  })
})

describe('formatDiffText', () => {
  const diff = (over: Record<string, unknown> = {}) => ({ text: '+ button "New" [ref=e2]', added: 1, removed: 0, changed: true, ...over }) as any

  test('no change', () => {
    expect(formatDiffText({ text: '', added: 0, removed: 0, changed: false }, 'x').text).toBe('no change since last snapshot')
  })
  test('summary mode', () => {
    expect(formatDiffText(diff(), 'x', 'summary').text).toBe('changed: 1 added, 0 removed. Take a snapshot to see details.')
    expect(formatDiffText(diff({ urlChanged: true, beforeUrl: 'a', afterUrl: 'b' }), 'x', 'summary').text).toContain('URL changed (a -> b)')
  })
  test('navigation diff says it is a new snapshot, not an in-page diff', () => {
    const r = formatDiffText(diff({ urlChanged: true, beforeUrl: 'https://a/', afterUrl: 'https://b/' }), 'x')
    expect(r.text).toMatch(/URL changed \(https:\/\/a\/ -> https:\/\/b\/\)/)
    expect(r.text).toMatch(/new page's snapshot/)
  })
  test('huge diff is truncated', () => {
    const text = Array.from({ length: 20_000 }, (_, i) => `+ link "L${i}" [ref=e${i}]`).join('\n')
    const r = formatDiffText(diff({ text }), 'x')
    expect(r.truncated).toBe(true)
    expect(estimateTextTokens(r.text)).toBeLessThanOrEqual(MAX_DIFF_TOKENS + 200)
  })
  test('skipped line diff asks for a fresh snapshot', () => {
    expect(formatDiffText(diff({ lineDiffSkipped: true, text: 'big change' }), 'x').text).toMatch(/fresh snapshot/)
  })
})

describe('helpers', () => {
  test('sliceTextByEstimatedTokens keeps short text and trims long text', () => {
    expect(sliceTextByEstimatedTokens('abc', 10)).toBe('abc')
    expect(sliceTextByEstimatedTokens('a'.repeat(100), 10).length).toBe(30)
  })
  test('clampText marks truncation', () => {
    expect(clampText('x'.repeat(50), 20)).toMatch(/\.\.\. \[truncated\]$/)
    expect(clampText('short', 20)).toBe('short')
  })
})
