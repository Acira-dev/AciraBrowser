// SPDX-License-Identifier: AGPL-3.0-only
// TELEM8 (item 2): the report carries Acira's own version (release tag included, build commit when the host gives one), valid in the closed format; the older plain x.y.z still is.
import { describe, expect, it } from 'vitest'
import { collectReport, emptyHealth } from '../../src/guard/telemetry/collect'
import { VERSION_RE } from '../../src/guard/telemetry/vocab'
import { validateReport } from '../../src/guard/telemetry/schema'

const ver = (v: string | undefined, build?: string): string => {
  const r = collectReport({ events: [{ type: 'run.state', state: 'done', runId: 'r', chatId: 'c', seq: 1, at: 1 } as never], ref: '0123456789abcdef0123456789abcdef', health: emptyHealth(), codeOf: () => 'other', siteOf: () => ({ c: 'other', r: 'unlisted' }), env: { ver: v, build } })
  expect(validateReport(r).ok).toBe(true)
  return (r.rows.at(-1) as unknown as { ver: string }).ver
}
describe('TELEM8: the app version', () => {
  it('the package version with its release tag, with and without the build commit; an engine-looking number is still told apart by its tag', () => {
    expect(ver('0.1.0-beta.14.9')).toBe('0.1.0-beta.14.9')
    expect(ver('0.1.0-beta.14.9', 'a1b2c3d4e5f6')).toBe('0.1.0-beta.14.9-ga1b2c3d4')
    expect(ver('0.1.0-beta.14.9-agentic.1')).toBe('0.1.0-beta.14.9')
    expect(ver('45.2.1')).toBe('45.2.1')
    expect(ver(undefined)).toBe('0.0.0')
    expect(ver('not a version')).toBe('0.0.0')
  })
  it('the older plain x.y.z of reports already sent is still accepted', () => { expect(VERSION_RE.test('0.1.0')).toBe(true); expect(VERSION_RE.test('0.1.0-beta.14.9')).toBe(true); expect(VERSION_RE.test('0.1.0 beta')).toBe(false) })
})
