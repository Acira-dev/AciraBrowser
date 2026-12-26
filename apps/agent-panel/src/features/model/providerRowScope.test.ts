// SPDX-License-Identifier: AGPL-3.0-only
// UI pass (settings area): `.ap-conn` is the root class of the Connectors page AND the class of a Model provider row. The Model page's rules that mean "the provider row's
// own children" (an indent of 50px under the 28px mark, a divider between rows, no padding) must name the provider row, or they also indent the whole Connectors page by 50px
// (names cut to "Atlassi/an", descriptions to "Searc...") and draw a stray divider. This guard keeps the three rules on `.ap-provider.ap-conn`.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const css = readFileSync(path.resolve(__dirname, 'modelpage.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
const selectors = [...css.matchAll(/([^{}]*)\{[^{}]*\}/g)].flatMap(m => m[1].split(',').map(s => s.trim())).filter(Boolean)

describe('Model page rules never reach the Connectors page', () => {
  it('no rule styles a bare `.ap-conn` or its direct children or its sibling', () => {
    const bare = selectors.filter(s => /\.ap-conn(?![\w-])\s*(?:$|>|\+)/.test(s.replace(/\.ap-provider\.ap-conn/g, '')))
    expect(bare).toEqual([])
  })
  it('the indent under the provider mark is on the provider row', () => {
    expect(selectors).toContain('.app .ap-settings__page .ap-provider.ap-conn > :not(.ap-provider__row)')
  })
})

describe('a connected AI\'s second line is never cut', () => {
  it('"Key saved · ends in -key · Experimental" wraps instead of ending in "Exp..."', () => {
    const rule = css.match(/\.ap-conn \.ap-provider__head > \.ap-muted\s*\{([^}]*)\}/)
    expect(rule?.[1]).toMatch(/white-space:\s*normal/)
    expect(rule?.[1]).not.toMatch(/text-overflow:\s*ellipsis/)
  })
})
