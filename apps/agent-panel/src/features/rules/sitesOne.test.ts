// SPDX-License-Identifier: AGPL-3.0-only
// FIX-3: the Rules sheet names one entry per site and never shows a port; the allow-list it saves keeps ONE origin per site (the plainest one, so it still matches the listed origins).
import { describe, expect, it } from 'vitest'
import { onlyWords, siteLabel } from './model'
import { emptyDraft, siteGroups, toChange } from './planModel'
import type { PlanView } from '@contracts'

describe('one entry per site, no port', () => {
  it('a host with a port reads as the host', () => {
    expect(siteLabel('http://lab-fx.test:54881')).toBe('lab-fx.test')
    expect(siteLabel('https://www.shop.example')).toBe('shop.example')
    expect(siteLabel('https://*.shop.example:8443')).toBe('*.shop.example')
  })
  it('the same site listed with and without its port is one chip, and a port-only site shows no port', () => {
    const g = siteGroups(['http://lab-fx.test:54881', 'https://lab-fx.test', 'http://shop-fx.test:54881'])
    expect(g.map((x) => x.label)).toEqual(['lab-fx.test', 'shop-fx.test'])
    expect(g[0]!.store).toBe('https://lab-fx.test')
    expect(g[1]!.store).toBe('http://shop-fx.test:54881') // stored with its port: an allow-list entry without one would match more than the person listed
  })
  it('the allow-list words name each site once', () => {
    expect(onlyWords(['http://lab-fx.test:54881', 'https://lab-fx.test', 'http://shop-fx.test:54881'])).toMatch(/lab-fx\.test.*shop-fx\.test/)
    expect(onlyWords(['http://lab-fx.test:54881', 'https://lab-fx.test']).match(/lab-fx\.test/g)).toHaveLength(1)
  })
  it('"Only use these sites" saves one origin per site', () => {
    const view = { sites: ['http://lab-fx.test:54881', 'https://lab-fx.test', 'http://shop-fx.test:54881'], removed: [], only: null, rows: [] } as unknown as PlanView
    const change = toChange(view, { ...emptyDraft(), setOnly: true })
    expect(change.only).toEqual(['https://lab-fx.test', 'http://shop-fx.test:54881'])
  })
})
