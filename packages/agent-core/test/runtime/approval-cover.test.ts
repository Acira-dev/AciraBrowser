// SPDX-License-Identifier: AGPL-3.0-only
// AP-4: coverFilledFields decides what the browser paints over the approval screenshot of a withheld page: the live rect of every field the vault filled plus every
// secret-looking field; nothing at all (text-only card) when it cannot place a filled field.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ToolContext } from '../../src/contracts'

const page = { current: null as unknown }
vi.mock('../../src/tools/common', async (orig) => ({ ...(await orig<typeof import('../../src/tools/common')>()), requirePage: async () => ({ tab: { tabId: 't1' }, page: page.current }) }))

import { coverFilledFields } from '../../src/runtime/approval-view'
import { addWithheldFields, markCaptureWithheld, resetWithholdRegistry } from '../../src/vault/withhold'

const ctx = {} as ToolContext
const quad = (x: number, y: number, w: number, h: number): number[] => [x, y, x + w, y, x + w, y + h, x, y + h]

interface Opts {
  quads?: Record<number, number[] | Error>
  scan?: { fields: Array<{ attrs: Record<string, unknown>; rect: { x: number; y: number; width: number; height: number } }>; unscannable: unknown[] }
  viewport?: { w: number; h: number; sx: number; sy: number } | null
  oopif?: Record<string, { offset?: { x: number; y: number }; quads?: Record<number, number[]> }>
}

function fakePage(o: Opts) {
  const session = {
    DOM: {
      getContentQuads: async ({ backendNodeId }: { backendNodeId: number }) => {
        const q = o.quads?.[backendNodeId]
        if (q instanceof Error || q === undefined) throw new Error('Could not compute content quads.')
        return { quads: [q] }
      },
    },
    Runtime: {
      evaluate: async ({ expression }: { expression: string }) => {
        if (expression.includes('window.innerWidth')) return { result: { value: o.viewport === undefined ? { w: 1000, h: 700, sx: 0, sy: 300 } : o.viewport } }
        return { result: { value: o.scan ?? { fields: [], unscannable: [] } } }
      },
    },
  }
  return {
    getSession: async () => ({ session }),
    frames: {
      isOopif: (id: string) => Boolean(o.oopif?.[id]),
      oopifFrames: () => Object.keys(o.oopif ?? {}),
      resolveFrameTarget: (id: string) => ({
        session: { DOM: { getContentQuads: async ({ backendNodeId }: { backendNodeId: number }) => ({ quads: [o.oopif?.[id]?.quads?.[backendNodeId] ?? quad(0, 0, 0, 0)] }) }, Runtime: session.Runtime },
      }),
      contentOffset: async (id: string) => o.oopif?.[id]?.offset,
    },
  }
}

beforeEach(() => {
  resetWithholdRegistry()
  markCaptureWithheld('t1', { documentId: 'F:1', url: 'https://shop.test/pay' })
})
afterEach(() => resetWithholdRegistry())

describe('coverFilledFields', () => {
  it('no known filled field: no cover (the card stays text-only)', async () => {
    page.current = fakePage({})
    expect(await coverFilledFields(ctx, 't1')).toBeUndefined()
  })

  it('boxes the live rect of every filled field (padded) and every secret-looking field, with the viewport they were measured in', async () => {
    addWithheldFields('t1', [{ ref: 'e1', backendNodeId: 11 }, { ref: 'e2', backendNodeId: 22 }])
    page.current = fakePage({
      quads: { 11: quad(100, 200, 300, 30), 22: quad(100, 260, 120, 30) },
      scan: { fields: [{ attrs: { tag: 'input', type: 'password', autocomplete: '', id: '', name: '', placeholder: '', ariaLabel: '', labelsText: '', roleAttr: '', isEditable: false }, rect: { x: 100, y: 320, width: 200, height: 30 } }], unscannable: [] },
    })
    const cover = await coverFilledFields(ctx, 't1')
    expect(cover?.viewport).toEqual({ w: 1000, h: 700, sx: 0, sy: 300 })
    expect(cover?.rects).toHaveLength(3)
    expect(cover?.rects[0]).toEqual({ x: 97, y: 197, width: 306, height: 36 }) // the filled field, 3 px of margin
    expect(cover?.rects[1]).toEqual({ x: 97, y: 257, width: 126, height: 36 })
    expect(cover?.rects[2]).toMatchObject({ x: 98, y: 318 }) // the password field from the secret scan
  })

  it('a field inside an out-of-process payment frame is placed through the frame\'s own offset', async () => {
    addWithheldFields('t1', [{ ref: 'e7', backendNodeId: 70, frameId: 'PAY' }])
    page.current = fakePage({ oopif: { PAY: { offset: { x: 500, y: 150 }, quads: { 70: quad(10, 20, 200, 30) } } } })
    const cover = await coverFilledFields(ctx, 't1')
    expect(cover?.rects[0]).toEqual({ x: 507, y: 167, width: 206, height: 36 })
  })

  it('an out-of-process frame whose position is unknown: no cover at all', async () => {
    addWithheldFields('t1', [{ ref: 'e7', backendNodeId: 70, frameId: 'PAY' }])
    page.current = fakePage({ oopif: { PAY: { quads: { 70: quad(10, 20, 200, 30) } } } })
    expect(await coverFilledFields(ctx, 't1')).toBeUndefined()
  })

  it('a filled field that is gone or not rendered has no pixels to cover and is skipped; the rest is still covered', async () => {
    addWithheldFields('t1', [{ ref: 'e1', backendNodeId: 11 }, { ref: 'e2', backendNodeId: 22 }])
    page.current = fakePage({ quads: { 22: quad(10, 10, 50, 20) } })
    const cover = await coverFilledFields(ctx, 't1')
    expect(cover?.rects).toHaveLength(1)
  })

  it('every filled field off screen: a valid cover with no boxes', async () => {
    addWithheldFields('t1', [{ ref: 'e1', backendNodeId: 11 }])
    page.current = fakePage({ quads: { 11: quad(100, 2000, 300, 30) } })
    expect((await coverFilledFields(ctx, 't1'))?.rects).toEqual([])
  })

  it('a page that cannot report its viewport: no cover', async () => {
    addWithheldFields('t1', [{ ref: 'e1', backendNodeId: 11 }])
    page.current = fakePage({ quads: { 11: quad(100, 200, 300, 30) }, viewport: null })
    expect(await coverFilledFields(ctx, 't1')).toBeUndefined()
  })

  it('a frame the scan could not read is blacked out whole', async () => {
    addWithheldFields('t1', [{ ref: 'e1', backendNodeId: 11 }])
    page.current = fakePage({ quads: { 11: quad(100, 200, 300, 30) }, scan: { fields: [], unscannable: [{ x: 50, y: 400, width: 400, height: 250 }] } })
    const cover = await coverFilledFields(ctx, 't1')
    expect(cover?.rects.some((r) => r.width >= 400 && r.height >= 250)).toBe(true)
  })
})
