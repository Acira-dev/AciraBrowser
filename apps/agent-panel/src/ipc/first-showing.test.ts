// SPDX-License-Identifier: AGPL-3.0-only
// 25 Dec 2026: the chat's view can be made ahead of the press (a pointer resting on its button). A page that has never been on screen asks the person's AI and their account for nothing:
// the model list, the local model's preparation and the account's refresh wait for the first showing, then go as before; everything else goes at once; once shown, nothing waits again.
import { describe, expect, it } from 'vitest'
import { WAITS_FOR_FIRST_SHOWING, createIpcClient, firstShowing } from './client'
import { readFileSync } from 'node:fs'
import type { AciraAgentBridge } from './types'

const tick = () => new Promise<void>(done => setTimeout(done, 0))
function fakeDoc(state: 'hidden' | 'visible') {
  const listeners = new Set<() => void>()
  const doc = { visibilityState: state as DocumentVisibilityState, addEventListener: (_n: string, f: () => void) => { listeners.add(f) }, removeEventListener: (_n: string, f: () => void) => { listeners.delete(f) } }
  return { doc: doc as unknown as Document, show: () => { doc.visibilityState = 'visible'; for (const f of [...listeners]) f() }, blip: () => { for (const f of [...listeners]) f() }, listeners }
}

describe('what waits for the first showing', () => {
  it('names exactly the calls that reach the AI or the account', () => {
    expect([...WAITS_FOR_FIRST_SHOWING].sort()).toEqual(['account.refresh', 'providers.models', 'providers.prepare'])
  })
  it('a page on screen, or no document at all, waits for nothing', async () => {
    let done = 0
    void firstShowing(fakeDoc('visible').doc).then(() => { done++ }); void firstShowing(undefined).then(() => { done++ })
    await tick(); expect(done).toBe(2)
  })
  it('a hidden page waits until it is on screen, and lets go of its listener', async () => {
    const f = fakeDoc('hidden'); let done = false
    void firstShowing(f.doc).then(() => { done = true })
    await tick(); expect(done).toBe(false)
    f.blip(); await tick(); expect(done).toBe(false) // an event while still hidden is not a showing
    f.show(); await tick(); expect(done).toBe(true)
    expect(f.listeners.size).toBe(0)
  })
  it('through the client: held calls wait while the page has never been shown, the others go at once, and after the first showing nothing waits again', async () => {
    const f = fakeDoc('hidden'); const g = globalThis as { document?: unknown }; const had = 'document' in g, was = g.document
    g.document = f.doc
    try {
      const sent: string[] = []
      const bridge = { invoke: async (channel: string) => { sent.push(channel.replace('acira-agent:', '')); return [] }, on: () => () => undefined } as unknown as AciraAgentBridge
      const client = createIpcClient(bridge)
      await client.invoke('chats.list'); await client.invoke('providers.list'); await client.invoke('account.state')
      expect(sent).toEqual(['chats.list', 'providers.list', 'account.state'])
      const models = client.invoke('providers.models', { providerId: 'p', choices: true }), prepare = client.invoke('providers.prepare', { providerId: 'p' }), refresh = client.invoke('account.refresh', { force: true })
      await tick(); await tick()
      expect(sent).toEqual(['chats.list', 'providers.list', 'account.state'])
      await client.invoke('settings.get', { key: 'x' }) // the page goes on working meanwhile
      expect(sent.at(-1)).toBe('settings.get')
      f.show()
      await Promise.all([models, prepare, refresh])
      expect(sent.slice(-3).sort()).toEqual(['account.refresh', 'providers.models', 'providers.prepare'])
      ;(f.doc as { visibilityState: string }).visibilityState = 'hidden' // closed again: a page that was shown once keeps asking as before
      await client.invoke('providers.models', { providerId: 'p', choices: true })
      expect(sent.at(-1)).toBe('providers.models')
    } finally { if (had) g.document = was; else delete g.document }
  })
  it('the site chip asks about no site before the page was shown once, and never about a site that was left meanwhile', () => {
    const chip = readFileSync(new URL('../features/rules/SitePosture.tsx', import.meta.url), 'utf8')
    expect(chip).toMatch(/useEffect\(\(\) => \{\s+let live = true\s+void seenOnce\(\)\.then\(\(\) => \{ if \(live\) void load\(origin\) \}\)\s+return \(\) => \{ live = false \}\s+\}, \[origin\]\)/)
    expect(chip).not.toMatch(/useEffect\(\(\) => \{\s+void load\(origin\)/) // when the site in front changes there is no way past the wait (the other load is the person's own click on the chip)
  })
})
