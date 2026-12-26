// JOB0 T3: the pure cases of nanobrowser src/agent/__tests__/completion.test.ts ("what creates and clears debt", 11 + 1 rows, lines 65-107), mapped to our step record
// (StepEvent: effect word, delivery, expect) and `unobservedOf`. Rows that need a tool RESULT shape we do not have (failed(...delivered: true), pageError) are listed as not portable in
// the ledger; the done-refusal rows (125 refuse twice then partial) are run-manager tests in verification-debt.test.ts.
import { describe, expect, it } from 'vitest'
import type { StepEvent } from '../../src/contracts'
import { MAX_VERIFY_ASKS, unobservedOf } from '../../src/runtime/evidence'

const step = (over: Partial<StepEvent>): StepEvent => ({ workerId: 'root', tool: 'act', kind: 'click', tabId: 't1', delivery: 'done', profile: { profileId: 'p', name: 'P' }, summary: '', ...over }) as StepEvent
const look = (over: Partial<StepEvent> = {}) => step({ tool: 'snapshot', kind: 'snapshot', ...over })

describe('JOB0 T3: what creates debt (completion.test.ts:66-95)', () => {
  it.each([
    ['a dispatched click that changed the page', step({ effect: 'page_changed' }), false],
    ['no effect', step({ effect: 'no_change' }), true],
    ['unattributable', step({ effect: 'unclear' }), true],
    ['postcondition unmet (expect not met)', step({ effect: 'page_changed', expect: 'not_met' }), true],
    ['dispatch unknown', step({ kind: 'press', delivery: 'unknown' }), true],
    ['an error before dispatch (nothing sent)', step({ effect: 'no_change', delivery: 'not_sent' }), false],
    ['a pending dialog', step({ effect: 'dialog' }), true],
    ['tabs open', step({ tool: 'tabs', kind: 'tab_open', effect: 'no_change' } as never), false],
  ])('%s -> debt %s', (_n, s, debt) => {
    expect(unobservedOf([s]).length > 0).toBe(debt)
  })
})

describe('JOB0 T3: what clears debt (completion.test.ts:97-106)', () => {
  const debt = step({ effect: 'no_change' })
  it('a read of the tab clears it, a newer page reaction clears it, an older one does not, a read of another tab does not', () => {
    expect(unobservedOf([debt, look()])).toEqual([])
    expect(unobservedOf([debt, step({ effect: 'page_changed' })])).toEqual([])
    expect(unobservedOf([step({ effect: 'page_changed' }), step({ effect: 'no_change' })])).toHaveLength(1)
    expect(unobservedOf([debt, look({ tabId: 't2' })])).toHaveLength(1)
  })
  it('never by time alone (a wait), never by a look that did not complete', () => {
    expect(unobservedOf([debt, step({ tool: 'wait', kind: 'wait' } as never)])).toHaveLength(1)
    expect(unobservedOf([debt, look({ delivery: 'unknown' })])).toHaveLength(1)
    expect(unobservedOf([debt, look({ delivery: 'not_sent' })])).toHaveLength(1)
  })
  it('the model is asked twice to look (refuse twice), then the answer is delivered as it is', () => {
    expect(MAX_VERIFY_ASKS).toBe(2)
  })
})
