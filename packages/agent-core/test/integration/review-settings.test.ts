// SPDX-License-Identifier: AGPL-3.0-only
// S2 round 5 through the real composition: old "Don't show again" marker rules migrate into the reviewed-sites setting at start; the card-skip
// preference, the reviewed-sites list and the approval lifetime are panel-only settings that store only the offered values.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createAciraCore, createStore, RulesService, type AciraCore, type AgentStore } from '../../src'
import { FakeHost, makeTools, scriptedModel, World } from '../runtime/helpers'

const dirs: string[] = []
const cores: AciraCore[] = []
const stores: AgentStore[] = []
afterEach(async () => {
  for (const c of cores.splice(0)) await c.dispose()
  for (const s of stores.splice(0)) s.close()
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

const PANEL = { via: 'panel' } as const
const PHONE = { via: 'phone' } as never

function boot(prep?: (store: AgentStore) => void) {
  const dir = mkdtempSync(join(tmpdir(), 'acira-review-'))
  dirs.push(dir)
  const store = createStore({ dir })
  stores.push(store)
  prep?.(store)
  const host = new FakeHost()
  const world = new World(host)
  const { model } = scriptedModel([{ text: 'ok' }])
  const core = createAciraCore({
    host,
    store,
    secrets: { available: () => true, encrypt: (s) => s, decrypt: (s) => s },
    emit: () => undefined,
    emitChunk: () => undefined,
    browserTools: makeTools(world),
    models: async () => ({ ok: true, model: model as never, provider: { id: 'p1', kind: 'anthropic', model: 'mock' } }),
    mcpPorts: [0],
  })
  cores.push(core)
  return { core, store }
}

describe('CH-3 / NG-6 settings in the composition', () => {
  it('an old fake read: Allow marker becomes a reviewed site at start; a real rule is kept', async () => {
    const { core } = boot((store) => {
      const svc = new RulesService({ rules: store.repo('rules'), revisions: store.repo('rule_revisions') })
      svc.save({ scope: 'website', origin: 'https://shop.test', actionClass: 'read', decision: 'allow', source: 'from_message' }, 'card')
      svc.save({ scope: 'website', origin: 'https://shop.test', actionClass: 'submit_form', decision: 'ask' }, 'user')
    })
    const listed = (await core.ipc['rules.list']({}, PANEL)) as { rules: Array<{ actionClass: string; origin?: string }> }
    expect(listed.rules.map((r) => r.actionClass)).toEqual(['submit_form'])
    expect(await core.ipc['settings.get']({ key: 'reviewedSites' })).toEqual(['https://shop.test'])
  })

  it('the preference, the list and the lifetime are panel-only and store only valid values', async () => {
    const { core } = boot()
    await expect(core.ipc['settings.set']({ key: 'skipRuleReviewWhenCovered', value: true }, PHONE)).rejects.toThrow(/forbidden/)
    await expect(core.ipc['settings.set']({ key: 'skipRuleReviewWhenCovered', value: 'yes' }, PANEL)).rejects.toThrow(/invalid_value/)
    expect(await core.ipc['settings.set']({ key: 'skipRuleReviewWhenCovered', value: true }, PANEL)).toEqual({ ok: true })
    expect(await core.ipc['settings.get']({ key: 'skipRuleReviewWhenCovered' })).toBe(true)
    await expect(core.ipc['settings.set']({ key: 'approvalExpiryMinutes', value: 7 }, PANEL)).rejects.toThrow(/5, 10 or 30/)
    expect(await core.ipc['settings.set']({ key: 'approvalExpiryMinutes', value: 30 }, PANEL)).toEqual({ ok: true })
    await core.ipc['settings.set']({ key: 'reviewedSites', value: ['shop.test', '*', 'mcp:x', 'https://*.evil.test', 3] }, PANEL)
    expect(await core.ipc['settings.get']({ key: 'reviewedSites' })).toEqual(['https://shop.test'])
    await expect(core.ipc['settings.set']({ key: 'reviewedSites', value: [] }, PHONE)).rejects.toThrow(/forbidden/)
    // the sensitive-site packs change only through their own switch (health / government only)
    await expect(core.ipc['settings.set']({ key: 'sensitivePacksRelaxed', value: ['banking'] }, PANEL)).rejects.toThrow(/invalid_key/)
  })
})
