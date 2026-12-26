// SPDX-License-Identifier: AGPL-3.0-only
// REPLAY1: a step aimed at a place on a page takes ONE picture just before it acts, with the place (the point and the target's box); the step event names that picture, so the replay can
// show where the agent clicked or typed. Coordinates and a size only. Nothing is taken while recording is off, and a password field gets the point and no box.
import { afterEach, describe, expect, it } from 'vitest'
import type { RunEvent, StepEvent } from '../../src/contracts'
import type { FrameRow } from '../../src/replay'
import { fakeAgentFactory, type Harness, makeHarness, startIdleAgentRun } from './helpers'

const idleAgent = () => fakeAgentFactory((opts) => new Promise<void>((resolve) => { if (opts.signal?.aborted) return resolve(); opts.signal?.addEventListener('abort', () => resolve(), { once: true }) }))
let hs: Harness[] = []
afterEach(async () => { for (const h of hs) await h.rt.dispose(); hs = [] })

async function clickOnce(recording: boolean, element: Record<string, unknown>) {
  const h = makeHarness({ agent: idleAgent(), overrides: { settings: { recordingEnabled: () => recording } } as never })
  hs.push(h)
  const { run } = await startIdleAgentRun(h, { chatId: 'chat-act' })
  const tab = h.host.addTab('https://shop.test/cart')
  h.rt.tabs.claim(run, 'root', tab.tabId, 'owned')
  await h.rt.tabs.whenReady(run.id, 'root')
  h.world.elements.set('buy', { role: 'button', name: 'Buy now', backendNodeId: 2, rect: { x: 10, y: 20, width: 100, height: 40 }, ...element } as never)
  const p = h.rt.dispatcher.dispatch(run, { tool: 'act', args: { tab: tab.tabId, kind: 'click', ref: 'buy' }, workerId: 'root', signal: new AbortController().signal })
  await h.waitFor(() => h.rt.approvals.pending(run.id).length === 1)
  h.rt.answerApproval({ id: h.rt.approvals.pending(run.id)[0]!.id, choice: 'allow_once', via: 'panel' })
  await p
  const frames = h.store.repo<FrameRow>('frames').list().filter((f) => f.runId === run.id).sort((a, b) => a.seq - b.seq)
  const steps = h.events.filter((e: RunEvent) => e.runId === run.id && e.type === 'step').map((e) => (e as { step: StepEvent }).step)
  return { frames, steps }
}

describe('the picture just before a step acts', () => {
  it('is taken after the answer and before the click, carries the point (the centre of the target) and its box, and the step names it', async () => {
    const { frames, steps } = await clickOnce(true, {})
    const act = frames.filter((f) => f.kind === 'act')
    expect(act).toHaveLength(1)
    expect(act[0]!.point).toEqual({ x: 60, y: 40 })
    expect(act[0]!.box).toEqual({ x: 10, y: 20, width: 100, height: 40 })
    const post = frames.find((f) => f.kind === 'post')!
    expect(act[0]!.seq).toBeLessThan(post.seq)
    const click = steps.find((s) => s.kind === 'click')!
    expect(click.actFrameSeq).toBe(act[0]!.seq)
    expect(click.frameSeq).toBe(post.seq)
    // only coordinates: nothing of the element's name or text is in the frame row
    expect(JSON.stringify(act[0])).not.toMatch(/Buy now/)
  })
  it('a password field gets the point and no box (the picture masks its content; the box would outline exactly the masked field)', async () => {
    const { frames } = await clickOnce(true, { inputType: 'password' })
    const act = frames.find((f) => f.kind === 'act')!
    expect(act.point).toEqual({ x: 60, y: 40 })
    expect(act.box).toBeUndefined()
  })
  it('recording off: no act picture is taken and the step names none', async () => {
    const { frames, steps } = await clickOnce(false, {})
    expect(frames.filter((f) => f.kind === 'act')).toHaveLength(0)
    expect(steps.find((s) => s.kind === 'click')?.actFrameSeq).toBeUndefined()
  })
})
