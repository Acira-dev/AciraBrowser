// SPDX-License-Identifier: AGPL-3.0-only
// SKILL3: a field left at its declared default is the author's text: it fills the prompt but is never "typed by the person" (the permit of a start with no card reads only the person's words).
import { describe, expect, it } from 'vitest'
import { createLocalRuntime } from '../../src/mcp/local-runtime'
import type { StartRunInput } from '../../src/mcp/ports'
import { SkillService } from '../../src/skills/service'
import { memoryStore } from '../mcp/helpers'

function rig() {
  const store = memoryStore()
  const started: StartRunInput[] = []
  const rt = createLocalRuntime({ store, onStartRun: (i) => { started.push(i); return { runId: 'run_new', chatId: 'chat_new' } } })
  return { svc: new SkillService({ store, runtime: rt, activeProfileId: () => 'p', clock: { now: () => 7 } }), started }
}
const ID = 'inbox-triage'
const DEFAULT = 'https://mail.google.com'

describe('SKILL3: typed = differs from the declared default, or marked edited', () => {
  it('an untouched default (not marked) is not the person\'s word, yet it still fills the prompt and the start page', async () => {
    const { svc, started } = rig()
    await svc.runLibrary(ID, { inbox: DEFAULT, window: 'the last 24 hours' }, {})
    expect(started[0]!.typedWords).toEqual([])
    expect(started[0]!.startUrl).toMatch(/^https:\/\/mail\.google\.com/)
    expect(started[0]!.prompt).toContain(DEFAULT)
  })
  it('the person edits it to another address: that is theirs', async () => {
    const { svc, started } = rig()
    await svc.runLibrary(ID, { inbox: 'https://en.wikipedia.org/wiki/Sourdough', window: 'the last 24 hours' }, { edited: ['inbox'] })
    expect(started[0]!.typedWords).toEqual(['https://en.wikipedia.org/wiki/Sourdough'])
  })
  it('the panel not saying what was edited cannot widen it: a changed value counts, an unchanged one does not', async () => {
    const { svc, started } = rig()
    await svc.runLibrary(ID, { inbox: 'https://en.wikipedia.org/wiki/Sourdough', window: 'the last 24 hours' }, {})
    expect(started[0]!.typedWords).toEqual(['https://en.wikipedia.org/wiki/Sourdough'])
  })
  it('the person retypes the default: theirs only when the panel marked the field edited', async () => {
    const { svc, started } = rig()
    await svc.runLibrary(ID, { inbox: DEFAULT, window: 'the last 24 hours' }, { edited: ['inbox'] })
    expect(started[0]!.typedWords).toEqual([DEFAULT])
  })
  it('the person clears it: nothing', async () => {
    const { svc, started } = rig()
    await svc.runLibrary(ID, { inbox: '', window: '' }, { edited: ['inbox'] }) // an empty field falls back to the skill's own default: the author's address, not the person's
    expect(started[0]!.typedWords).toEqual([])
  })
})
