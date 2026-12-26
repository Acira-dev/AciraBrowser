// SPDX-License-Identifier: AGPL-3.0-only
// SEC-REAL-2 (round 2): browser profiles are separate identities. Schedules and skills were one installation-wide list: the Work window listed, edited, ran and deleted Personal's.
// A schedule belongs to the profile that created it (and runs there); a skill belongs to the profile it was saved in; a skill saved before skills had a profile belongs to the default profile
// (never duplicated). The built-in gallery stays everywhere.
import { afterEach, describe, expect, it } from 'vitest'
import { createLocalRuntime } from '../../src/mcp/local-runtime'
import { createPlatform, type Platform } from '../../src/mcp/platform'
import { FAKE_TOOLS, memoryStore } from './helpers'

const PANEL = { senderIsPanel: true }
const platforms: Platform[] = []
afterEach(async () => { for (const p of platforms.splice(0)) await p.dispose() })

async function rig() {
  let active = 'profile-personal'
  const store = memoryStore()
  const started: Array<{ profileId?: string }> = []
  const rt = createLocalRuntime({ store, onStartRun: (i) => { started.push({ profileId: i.profileId }); return { runId: `run_${started.length}`, chatId: `chat_${started.length}` } } })
  const platform = createPlatform({ store, runtime: rt, browserTools: () => FAKE_TOOLS, activeProfileId: () => active, ports: [0] })
  platforms.push(platform)
  await platform.start()
  const call = async (name: string, payload: unknown): Promise<any> => {
    const r = await platform.invoke(name, payload, PANEL)
    if (typeof r === 'symbol') throw new Error(`not handled: ${name}`)
    return r
  }
  return { call, store, started, as: (id: string) => { active = id } }
}
const spec = { kind: 'weekdays', hour: 8, minute: 0 }

describe('schedules belong to the profile that made them', () => {
  it('the Work window lists, edits, runs and deletes only Work\'s schedules; a schedule runs in its own profile', async () => {
    const { call, started, as } = await rig()
    as('profile-personal')
    const mine = (await call('schedules.upsert', { schedule: { title: 'Personal digest', prompt: 'p', spec } })).schedule
    as('profile-work')
    const theirs = (await call('schedules.upsert', { schedule: { title: 'Work digest', prompt: 'w', spec } })).schedule
    expect((await call('schedules.list', {})).schedules.map((s: { title: string }) => s.title)).toEqual(['Work digest'])
    as('profile-personal')
    expect((await call('schedules.list', {})).schedules.map((s: { title: string }) => s.title)).toEqual(['Personal digest'])
    // from Personal's window: Work's schedule is not there to run, change or delete
    expect(await call('schedules.upsert', { runNow: theirs.id })).toMatchObject({ ok: false, code: 'not_found' })
    expect(await call('schedules.upsert', { enable: { id: theirs.id, enabled: false } })).toMatchObject({ ok: false, code: 'not_found' })
    expect(await call('schedules.delete', { id: theirs.id })).toMatchObject({ ok: false, code: 'not_found' })
    expect(started).toHaveLength(0)
    // Run now on its own: starts in the profile that created it, whatever window asks
    as('profile-work')
    await call('schedules.upsert', { runNow: theirs.id })
    as('profile-personal')
    expect(started.at(-1)).toMatchObject({ profileId: 'profile-work' })
    expect(mine.profileId).toBe('profile-personal')
  })
})

describe('skills belong to the profile they were saved in', () => {
  it('a skill saved in Personal is not listed, run or deleted from Work; the gallery is everywhere', async () => {
    const { call, as, started } = await rig()
    as('profile-personal')
    const k = (await call('skills.save', { name: 'Windows check', prompt: 'Open the docs' })).skill
    expect(k.profileId).toBe('profile-personal')
    as('profile-work')
    expect(await call('skills.list', {})).toEqual([])
    expect((await call('skills.list', { library: true })).cards.length).toBeGreaterThan(5)
    expect(await call('skills.run', { id: k.id })).toMatchObject({ ok: false, code: 'not_found' })
    expect(await call('skills.delete', { id: k.id })).toMatchObject({ ok: false })
    expect(started).toHaveLength(0)
    as('profile-personal')
    expect((await call('skills.list', {})).map((s: { id: string }) => s.id)).toEqual([k.id])
  })

  it('a skill saved before skills had a profile goes to the default profile, once', async () => {
    const { call, as, store } = await rig()
    store.repo('skills').put({ id: 'skill_old', name: 'Old one', description: '', prompt: 'x', taskRules: [], createdAt: 1 } as never)
    as('profile-work')
    expect(await call('skills.list', {})).toEqual([])
    as('profile-personal')
    expect((await call('skills.list', {})).map((s: { id: string }) => s.id)).toEqual(['skill_old'])
    expect(store.repo('skills').list()).toHaveLength(1)
  })
})
