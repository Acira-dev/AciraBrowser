// SPDX-License-Identifier: AGPL-3.0-only
// Every channel the panel invokes must exist in F's preload allow-list, except the ones still on the REQUEST list.
// Catches typos and drift between the panel and desktop/agent/panel-preload.cjs.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { EXTRA_INVOKE_NAMES, INVOKE_NAMES } from './client'

const srcDir = path.resolve(__dirname, '..')
const preload = path.resolve(srcDir, '../../../desktop/agent/panel-preload.cjs')
/** Channels still on the REQUEST list (none): the panel tolerates their absence. */
const PENDING = new Set<string>(['account.upgrade', 'providers.prepare']) // F still has to allow-list account.* (P's REQUEST); the Upgrade button swallows the rejection with a plain message. files.saveAs, shell.notify and diagnostics.* are allow-listed now

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap(f => {
    const p = path.join(dir, f)
    return statSync(p).isDirectory() ? walk(p) : /\.(ts|tsx)$/.test(p) && !/\.test\.tsx?$/.test(p) ? [p] : []
  })
}

describe.skipIf(!existsSync(preload))('panel -> preload allow-list', () => {
  const allowed = new Set([...readFileSync(preload, 'utf8').matchAll(/'([a-zA-Z][\w.-]*)'/g)].map(m => m[1]))

  it('invokes only allow-listed channels (plus the requested ones)', () => {
    const used = new Map<string, string>()
    for (const file of walk(srcDir)) {
      if (file.includes(`${path.sep}ipc${path.sep}mock.ts`)) continue
      const text = readFileSync(file, 'utf8')
      for (const m of text.matchAll(/\.invoke(?:<[^>(]*(?:<[^>]*>)?[^>(]*>)?\(\s*'([a-zA-Z][\w.-]*)'/g)) used.set(m[1]!, path.relative(srcDir, file))
    }
    expect(used.size).toBeGreaterThan(10)
    const unknown = [...used].filter(([name]) => !allowed.has(name) && !PENDING.has(name))
    expect(unknown).toEqual([])
  })

  it('every channel the panel knows (contracts mirror + extras) is allow-listed by the preload', () => {
    const missing = [...INVOKE_NAMES, ...EXTRA_INVOKE_NAMES].filter(n => !allowed.has(n) && !n.startsWith('account.') && n !== 'providers.prepare') // account.* is in contracts; F still has to allow-list it in the preload (P's REQUEST)
    expect(missing).toEqual([])
    for (const n of ['panel.expand', 'panel.close', 'panel.ready']) expect((EXTRA_INVOKE_NAMES as readonly string[]).includes(n), n).toBe(true)
  })

  it('subscribes only to push channels the preload exposes', () => {
    const push = /const PUSH=\[([^\]]*)\]/.exec(readFileSync(preload, 'utf8'))![1]!
    for (const channel of ['chunk', 'event', 'shell']) expect(push).toContain(`'${channel}'`)
  })
})
