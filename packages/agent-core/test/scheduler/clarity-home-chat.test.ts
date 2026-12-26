// SPDX-License-Identifier: AGPL-3.0-only
// 14.12 clarity (founder 23 Dec: "how schedules actually work"): a schedule's runs post into the schedule's own chat, as ChatGPT's and Gemini's scheduled tasks do. Only while that chat
// exists, is the schedule's profile's, is not an archive and has no run going; else the run takes a chat of its own. A schedule with no chat (made with the form), or whose chat is gone,
// keeps the chat of its first run.
import { afterEach, describe, expect, it } from 'vitest'
import type { StartRunInput } from '../../src/mcp/ports'
import { createLocalRuntime } from '../../src/mcp/local-runtime'
import { Scheduler } from '../../src/scheduler/scheduler'
import { fixedOffsetTz } from '../../src/scheduler/time'
import { memoryStore } from '../mcp/helpers'

const tz = fixedOffsetTz(0)
const T = (y: number, mo: number, d: number, h = 0, mi = 0) => tz.toMs(y, mo, d, h, mi)

const live: Scheduler[] = []
afterEach(() => { for (const s of live.splice(0)) s.stop() })

async function rig(opts: { busy?: Set<string> } = {}) {
  const clock = { t: T(2026, 12, 21, 7, 0), now() { return this.t } }
  const store = memoryStore()
  const started: StartRunInput[] = []
  const base = createLocalRuntime({ store, now: () => clock.t, onStartRun: (i) => { started.push(i); return { runId: `run_${started.length}`, chatId: i.chatId ?? `chat_new_${started.length}` } } })
  const busy = opts.busy ?? new Set<string>()
  const rt = Object.assign(base, { chatBusy: (id: string) => busy.has(id) })
  const sch = new Scheduler({ store, runtime: rt, clock, tz, tickMs: 60_000 })
  live.push(sch)
  const chats = store.repo<{ id: string; title: string; homeProfileId: string; readOnly?: boolean }>('chats')
  /** the last run finished (else the next day is skipped as an overlap, which is right) */
  const finish = (): void => { const n = started.length; rt.publish({ type: 'run.state', runId: `run_${n}`, chatId: started[n - 1]!.chatId ?? `chat_new_${n}`, state: 'done' } as never) }
  await sch.start() // listens for run ends (a finished run is no overlap)
  return { clock, store, sch, started, chats, busy, finish }
}

const base = { title: 'Weekday news headlines', prompt: 'Open the news page and give me the top 3 headlines', profileId: 'p-home', spec: { kind: 'weekdays' as const, hour: 8, minute: 0 } }

describe('a schedule posts into its own chat', () => {
  it('the run names the schedule\'s chat while it exists, is the profile\'s and is free', async () => {
    const r = await rig()
    r.chats.put({ id: 'chat_asked', title: 'Every weekday at 8 am', homeProfileId: 'p-home' })
    r.sch.upsert({ ...base, chatId: 'chat_asked' })
    r.clock.t = T(2026, 12, 21, 8, 0)
    await r.sch.tick()
    expect(r.started).toHaveLength(1)
    expect(r.started[0]!.chatId).toBe('chat_asked')
    // the next day: the same chat again
    r.finish()
    r.clock.t = T(2026, 12, 22, 8, 0)
    await r.sch.tick()
    expect(r.started.map((s) => s.chatId)).toEqual(['chat_asked', 'chat_asked'])
  })

  it('a chat with a run going: this one run goes to a chat of its own, and the schedule keeps its chat (two runs never interleave)', async () => {
    const r = await rig({ busy: new Set(['chat_asked']) })
    r.chats.put({ id: 'chat_asked', title: 'Every weekday at 8 am', homeProfileId: 'p-home' })
    const s = r.sch.upsert({ ...base, chatId: 'chat_asked' })
    r.clock.t = T(2026, 12, 21, 8, 0)
    await r.sch.tick()
    expect(r.started[0]!.chatId).toBeUndefined()
    expect(r.store.repo<{ id: string; chatId?: string }>('schedules').get(s.id)!.chatId).toBe('chat_asked')
    r.busy.clear()
    r.finish()
    r.clock.t = T(2026, 12, 22, 8, 0)
    await r.sch.tick()
    expect(r.started[1]!.chatId).toBe('chat_asked')
  })

  it('a deleted chat: the run takes a new chat and the schedule moves there', async () => {
    const r = await rig()
    const s = r.sch.upsert({ ...base, chatId: 'chat_deleted' })
    r.clock.t = T(2026, 12, 21, 8, 0)
    await r.sch.tick()
    expect(r.started[0]!.chatId).toBeUndefined()
    expect(r.store.repo<{ id: string; chatId?: string }>('schedules').get(s.id)!.chatId).toBe('chat_new_1')
  })

  it('a read-only archive or another profile\'s chat is never used', async () => {
    const r = await rig()
    r.chats.put({ id: 'chat_archive', title: 'Imported', homeProfileId: 'p-home', readOnly: true })
    r.chats.put({ id: 'chat_work', title: 'Work', homeProfileId: 'p-work' })
    r.sch.upsert({ ...base, title: 'A', chatId: 'chat_archive' })
    r.sch.upsert({ ...base, title: 'B', chatId: 'chat_work' })
    r.clock.t = T(2026, 12, 21, 8, 0)
    await r.sch.tick()
    expect(r.started.map((x) => x.chatId)).toEqual([undefined, undefined])
  })

  it('one made with the form gets the chat of its first run and keeps it', async () => {
    const r = await rig()
    const s = r.sch.upsert({ ...base })
    r.clock.t = T(2026, 12, 21, 8, 0)
    await r.sch.tick()
    expect(r.started[0]!.chatId).toBeUndefined()
    const after = r.store.repo<{ id: string; chatId?: string }>('schedules').get(s.id)!
    expect(after.chatId).toBe('chat_new_1')
    r.chats.put({ id: 'chat_new_1', title: 'Weekday news headlines', homeProfileId: 'p-home' })
    r.finish()
    r.clock.t = T(2026, 12, 22, 8, 0)
    await r.sch.tick()
    expect(r.started[1]!.chatId).toBe('chat_new_1')
  })

  it('Run now uses the same chat', async () => {
    const r = await rig()
    r.chats.put({ id: 'chat_asked', title: 'Every weekday at 8 am', homeProfileId: 'p-home' })
    const s = r.sch.upsert({ ...base, chatId: 'chat_asked' })
    await r.sch.runNow({ scheduleId: s.id })
    expect(r.started[0]!.chatId).toBe('chat_asked')
  })
})

describe('hunt2 CL-2: fail closed', () => {
  it('a chat row that names no profile is never the schedule\'s: the run takes a chat of its own', async () => {
    const r = await rig()
    r.store.repo<{ id: string; title: string }>('chats').put({ id: 'chat_noprofile', title: 'Old chat' })
    r.sch.upsert({ ...base, chatId: 'chat_noprofile' })
    r.clock.t = T(2026, 12, 21, 8, 0)
    await r.sch.tick()
    expect(r.started[0]!.chatId).toBeUndefined()
  })
})
