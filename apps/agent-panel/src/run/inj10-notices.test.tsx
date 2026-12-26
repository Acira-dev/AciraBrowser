// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// INJ10 (ruled 12 Dec 2026): a dropped request of a page with no data reason is told in the run details, not in the chat; the details name what triggered the safety check (content-free); the Careful state is untouched.
import { render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { RunEvent } from '@contracts'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { ingestEvents, resetRunsForTests, runsStore } from '../state/runs'
import { WorkLog } from './WorkLog'
import { receiptBreakdown } from './activity'
import { protectionsUsed } from './protections'
import { isQuietCareful } from './endState'

const b = (seq: number) => ({ runId: 'r1', chatId: 'c1', seq, at: 1000 + seq * 1000 })
beforeEach(() => { resetRunsForTests(); setRegistryForTests(buildRegistry({})) })
afterEach(() => setRegistryForTests(undefined))
const notice = (seq: number, tpl: string, values: Record<string, string>): RunEvent => ({ ...b(seq), type: 'notice', level: 'warn', tpl, values }) as RunEvent
const load = (cause: string) => { ingestEvents([{ ...b(1), type: 'run.state', state: 'running' }, notice(2, 'notice.careful', { origin: 'https://kingarthurbaking.com', site: 'kingarthurbaking.com', kind: 'request_control', cause, hit: 'ab12cd' }), notice(3, 'notice.careful_request', { host: 'vimeo.com', cause, dropKind: 'neither' }), { ...b(4), type: 'run.state', state: 'running' }]); return runsStore.get().runs.r1! }

describe('INJ10: a dropped request with no data reason stays in the run details', () => {
  it('cause "other": no row in the chat work log, the details say what triggered the check, Careful is still on', () => {
    const run = load('other')
    const { container } = render(<WorkLog run={run} />)
    expect(container.textContent).not.toMatch(/contained instructions/)
    expect(container.textContent).not.toMatch(/sent out something/)
    const row = receiptBreakdown(run).find(r => r.label === 'What triggered the safety check')
    expect(row?.detail?.[0]).toContain('kingarthurbaking.com: a request the page sent · ref ab12cd')
    expect(protectionsUsed(run).careful).toBe(true)
  })
  for (const cause of ['data', 'intent']) it(`cause "${cause}": the line stays in the chat, and it does not claim the page contained instructions`, () => {
    const run = load(cause)
    const { container } = render(<WorkLog run={run} />)
    expect(container.textContent).toMatch(/sent out something/)
    expect(container.textContent).not.toMatch(/contained instructions/)
    expect(isQuietCareful({ tpl: 'notice.careful_request', values: { cause } })).toBe(false)
  })
  it('an older notice with no cause is shown as before', () => {
    expect(isQuietCareful({ tpl: 'notice.careful_request', values: { host: 'vimeo.com' } })).toBe(false)
  })
})
