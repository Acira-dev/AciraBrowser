// JOB0 W1: the three-valued verdict end to end (nanobrowser: effect.verdict changed / none / unattributable).
// Ported cases (original: nanobrowser src/background/scenarios/set-d.ts D-3.4-unattributable "the verdict is unattributable, not changed"; src/agent/__tests__/completion.test.ts:75-80
// "unattributable" opens debt; src/agent/guards.ts:61-70 counts only `none`; completion.test.ts:212-222 nudge at 2, stop at 3).
import { describe, expect, it } from 'vitest'
import type { StepEvent } from '../../src/contracts'
import { LoopGuards, NO_EFFECT_STOP } from '../../src/runtime/loop-guards'
import { unobservedOf } from '../../src/runtime/evidence'
import { effectOf, effectSentence } from '../../src/tools/act-evidence'

const click = (effect: string, over: object = {}) => ({ tool: 'act', kind: 'click', target: { role: 'button', name: 'Next' }, tabId: 't1', ok: true, effect, ...over })
const step = (over: Partial<StepEvent>): StepEvent => ({ workerId: 'root', tool: 'act', kind: 'click', tabId: 't1', delivery: 'done', profile: { profileId: 'p', name: 'P' }, summary: '', ...over }) as StepEvent

describe('JOB0 W1: unattributable is its own word, not "no change"', () => {
  it('the effect word the model reads', () => {
    expect(effectOf({ evidence: 'unattributable' })).toBe('unclear')
    expect(effectOf({ diffChanged: false, evidence: 'unattributable' })).toBe('unclear')
    expect(effectOf({ evidence: 'none' })).toBe('no_change')
    expect(effectSentence('unclear')).not.toMatch(/no change/)
    expect(effectSentence('unclear')).toMatch(/^Effect: unclear/)
  })

  it('three working clicks on one target on a page that changes by itself do NOT stop the run; three real no-effect clicks do', () => {
    const run = {}
    const g = new LoopGuards()
    for (let i = 0; i < NO_EFFECT_STOP + 3; i++) expect(g.recordStep(run, 'root', click('unclear')).stop).toBeUndefined()
    const run2 = {}
    const g2 = new LoopGuards()
    expect(g2.recordStep(run2, 'root', click('no_change')).stop).toBeUndefined()
    expect(g2.recordStep(run2, 'root', click('no_change')).stop).toBeUndefined()
    expect(g2.recordStep(run2, 'root', click('no_change')).stop).toBe('no_effect')
  })

  it('unclear neither counts nor resets the no-effect streak (nanobrowser guards.ts never resets it on another verdict)', () => {
    const run = {}
    const g = new LoopGuards()
    g.recordStep(run, 'root', click('no_change'))
    g.recordStep(run, 'root', click('unclear'))
    g.recordStep(run, 'root', click('unclear'))
    expect(g.recordStep(run, 'root', click('no_change')).stop).toBeUndefined() // 2 counted
    expect(g.recordStep(run, 'root', click('no_change')).stop).toBe('no_effect') // 3 counted
  })

  it('unclear opens verification debt, as nanobrowser completion.ts:22 (none || unattributable)', () => {
    expect(unobservedOf([step({ effect: 'unclear' })])).toEqual(['click on tab t1'])
    expect(unobservedOf([step({ effect: 'unclear' }), step({ tool: 'snapshot', kind: 'snapshot' })])).toEqual([])
    expect(unobservedOf([step({ effect: 'unclear' }), step({ effect: 'page_changed' })])).toEqual([])
  })
})
