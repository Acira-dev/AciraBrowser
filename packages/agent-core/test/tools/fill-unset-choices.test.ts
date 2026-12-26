// SPDX-License-Identifier: AGPL-3.0-only
// Campaign RS-8 (httpbin pizza form, qwen3:8b): the model filled the name and Bacon and answered; the size radio was never chosen and nothing in the
// fill result showed it. After a fill, the result names the form's radio groups that still have no choice (read-only, best effort).
import { describe, expect, it } from 'vitest'
import { unsetChoicesNote } from '../../src/tools/act'

function pageWith(value: unknown, opts: { throws?: boolean; hang?: boolean } = {}) {
  const calls: string[] = []
  const session = {
    DOM: { resolveNode: async () => ({ object: { objectId: 'obj-1' } }) },
    Runtime: {
      callFunctionOn: async (p: { functionDeclaration: string }) => {
        calls.push(p.functionDeclaration)
        if (opts.throws) throw new Error('page gone')
        return { result: { value } }
      },
    },
  }
  const page = {
    observer: {
      resolveRef: (ref: string) => (opts.hang ? new Promise(() => undefined) : Promise.resolve({ session, backendNodeId: 7, entry: { ref } })),
    },
  }
  return { page: page as never, calls }
}

describe('fill result: radio groups still without a choice', () => {
  it('names the group and its options, and the exact call that selects one', async () => {
    const { page, calls } = pageWith([{ label: 'Pizza Size', options: ['Small', 'Medium', 'Large'] }])
    const note = await unsetChoicesNote(page, 'e1')
    expect(note).toContain('Still no choice in this form\'s radio group: "Pizza Size" ("Small" / "Medium" / "Large")')
    expect(note).toContain('If the task names one of these choices, select it now: act fill with fields: [{"ref": <that radio\'s ref>, "text": "true"}]')
    expect(note).toContain('otherwise leave it')
    expect(calls).toHaveLength(1)
    expect(calls[0]).toContain("input[type=radio]") // read-only: no click, no value set
    expect(calls[0]).not.toMatch(/\.click\(|\.checked\s*=|dispatchEvent/)
  })

  it('says nothing when every group has a choice, there is no form, or the page cannot be read', async () => {
    expect(await unsetChoicesNote(pageWith([]).page, 'e1')).toBe('')
    expect(await unsetChoicesNote(pageWith(null).page, 'e1')).toBe('')
    expect(await unsetChoicesNote(pageWith(undefined, { throws: true }).page, 'e1')).toBe('')
    expect(await unsetChoicesNote(pageWith([{ label: 'x', options: ['a'] }]).page, undefined)).toBe('')
  })

  it('never holds the step up: a page that does not answer adds nothing after 1.5 s', async () => {
    const t0 = Date.now()
    expect(await unsetChoicesNote(pageWith(undefined, { hang: true }).page, 'e1')).toBe('')
    expect(Date.now() - t0).toBeLessThan(2500)
  })
})
