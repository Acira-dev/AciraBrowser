// SPDX-License-Identifier: AGPL-3.0-only
// R101 S2 (K2): the lockfile check behind the bundle build (scripts/check-lock.mjs).
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
// @ts-expect-error a plain .mjs script
import { checkLock, pinnedFrom } from '../scripts/check-lock.mjs'

const read = (p: string): any => JSON.parse(readFileSync(new URL(p, import.meta.url), 'utf8'))
const lock = (): any => read('../package-lock.json')
const pkg = (): any => read('../package.json')
const pins = (): any => read('../scripts/pinned-inputs.json')

describe('the checked-in lockfile', () => {
  it('passes its own check', () => {
    expect(checkLock(lock(), pkg(), pins())).toEqual([])
  })
  it('pins the AI SDK, the MCP SDK, zod and tldts', () => {
    const names = Object.keys(pins().packages)
    for (const must of ['node_modules/ai', 'node_modules/zod', 'node_modules/tldts', 'node_modules/@modelcontextprotocol/sdk', 'node_modules/@ai-sdk/anthropic']) expect(names).toContain(must)
    expect(pinnedFrom(lock())).toEqual(pins().packages)
  })
})

describe('what it refuses', () => {
  it('a package without an integrity hash', () => {
    const l = lock()
    delete l.packages['node_modules/zod'].integrity
    expect(checkLock(l, pkg(), pins()).join('\n')).toMatch(/zod@.*no sha512 integrity/)
  })
  it('a package that does not come from the npm registry', () => {
    const l = lock()
    l.packages['node_modules/tldts'].resolved = 'git+https://github.com/x/tldts.git'
    expect(checkLock(l, pkg(), pins()).join('\n')).toMatch(/tldts@.*does not come from registry\.npmjs\.org/)
    l.packages['node_modules/tldts'].resolved = 'http://registry.npmjs.org/tldts/-/tldts-1.tgz'
    expect(checkLock(l, pkg(), pins()).join('\n')).toMatch(/does not come from registry/)
  })
  it('an install script that is not on the reviewed list', () => {
    const l = lock()
    l.packages['node_modules/zod'].hasInstallScript = true
    expect(checkLock(l, pkg(), pins()).join('\n')).toMatch(/zod@.*install script/)
  })
  it('a pinned package whose version or hash moved, and a new package of the pinned kind', () => {
    const l = lock()
    l.packages['node_modules/ai'].version = '9.9.9'
    expect(checkLock(l, pkg(), pins()).join('\n')).toMatch(/pinned node_modules\/ai: .* -> 9\.9\.9/)
    const l2 = lock()
    l2.packages['node_modules/@ai-sdk/evil'] = { version: '1.0.0', resolved: 'https://registry.npmjs.org/@ai-sdk/evil/-/evil-1.0.0.tgz', integrity: 'sha512-abc' }
    expect(checkLock(l2, pkg(), pins()).join('\n')).toMatch(/@ai-sdk\/evil@1\.0\.0 is a new pinned-class package/)
  })
  it('a direct dependency missing from the lockfile, a wrong lockfile version, a missing pins file', () => {
    const p = pkg()
    p.dependencies['left-pad'] = '^1.0.0'
    expect(checkLock(lock(), p, pins()).join('\n')).toMatch(/left-pad .* not in package-lock/)
    const l = lock()
    l.lockfileVersion = 2
    expect(checkLock(l, pkg(), pins()).join('\n')).toMatch(/lockfileVersion 2/)
    expect(checkLock(lock(), pkg(), undefined).join('\n')).toMatch(/pinned-inputs\.json is missing/)
  })
})

describe('the build runs it first', () => {
  it('scripts/build.mjs executes check-lock.mjs before anything is bundled', () => {
    const src = readFileSync(new URL('../scripts/build.mjs', import.meta.url), 'utf8')
    expect(src.indexOf('check-lock.mjs')).toBeGreaterThan(-1)
    expect(src.indexOf('check-lock.mjs')).toBeLessThan(src.indexOf('async function buildChecked'))
  })
})
