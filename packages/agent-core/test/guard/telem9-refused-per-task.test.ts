// SPDX-License-Identifier: AGPL-3.0-only
// TELEM9 (D): a refused record is counted for the task whose work was running, not for whichever report is built next.
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { noteRefusedRecord, resetRefusedRecordTally } from '../../src/guard/refusal-log'
import { resetObserver, setObserverEnabled, takeRunHealth } from '../../src/guard/telemetry/observer'
import { runInTask } from '../../src/guard/task-context'

beforeEach(() => { resetObserver(); resetRefusedRecordTally(); setObserverEnabled(true) })
afterEach(() => { resetObserver(); resetRefusedRecordTally() })
describe('TELEM9 D: refusedRecords belongs to its task', () => {
  it('a refusal inside task A is A\'s, and B (ending first) has none', () => {
    runInTask('A', () => { noteRefusedRecord('step', {}, 'not_typed', () => undefined); noteRefusedRecord('egress', {}, 'refused', () => undefined) })
    runInTask('B', () => { /* B decided fine */ })
    expect(takeRunHealth('B').counters.refusedRecords).toBe(0)
    expect(takeRunHealth('A').counters.refusedRecords).toBe(2)
  })
})
