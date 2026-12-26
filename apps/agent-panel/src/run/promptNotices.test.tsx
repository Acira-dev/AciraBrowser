// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// W-GAPS-C2 (item 3): a browser prompt that was refused in a tab the task holds (client certificate, passkey, print dialog, payment sheet) is ONE quiet line in the chat for the task (the first), and one
// row each in Activity. The words are the catalog sentences say.notice.prompt_* with the site's host.
import { render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RunEvent } from '@contracts'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { setIpcForTests } from '../ipc/client'
import { ingestEvents, resetRunsForTests, runsStore } from '../state/runs'
import { buildActivity } from './activity'
import { noticeText, WorkLog } from './WorkLog'

const b = (seq: number) => ({ runId: 'r1', chatId: 'c1', seq, at: 1000 + seq * 1000 })
const notice = (seq: number, tpl: string, values: Record<string, string | number | boolean>): RunEvent => ({ ...b(seq), type: 'notice', level: 'info', tpl, values } as RunEvent)

beforeEach(() => {
  setRegistryForTests(buildRegistry({}))
  setIpcForTests({ invoke: vi.fn(async () => ({ ok: true })) as never })
  resetRunsForTests()
})
afterEach(() => { setRegistryForTests(undefined); setIpcForTests(undefined) })

describe('refused browser prompts', () => {
  it('each kind says who asked and that Acira did not answer; the person can do the step', () => {
    const ev = (tpl: string) => ({ ...b(2), type: 'notice', level: 'info', tpl, values: { site: 'shop.example', kind: 'x', first: true } }) as Extract<RunEvent, { type: 'notice' }>
    expect(noticeText(ev('notice.prompt_passkey'))).toBe('shop.example asked for a passkey. The agent did not answer it; you can do that step yourself.')
    expect(noticeText(ev('notice.prompt_certificate'))).toBe('shop.example asked for a security certificate. The agent did not answer it; you can do that step yourself.')
    expect(noticeText(ev('notice.prompt_print'))).toBe('shop.example tried to open the print dialog. The agent did not answer it; you can do that step yourself.')
    expect(noticeText(ev('notice.prompt_payment'))).toBe('shop.example opened a payment sheet. The agent did not answer it; you can do that step yourself.')
  })

  it('ONE quiet line in the thread for the task (the first), in the thread\'s own tone; every one is a row in Activity', () => {
    ingestEvents([
      { ...b(1), type: 'run.state', state: 'running' },
      notice(2, 'notice.prompt_passkey', { site: 'shop.example', kind: 'passkey', first: true }),
      notice(3, 'notice.prompt_print', { site: 'shop.example', kind: 'print', first: false }),
      notice(4, 'notice.prompt_payment', { site: 'pay.example', kind: 'payment', first: false }),
    ])
    const run = runsStore.get().runs.r1!
    render(<WorkLog run={run} />)
    const rows = document.querySelectorAll('li.ap-step')
    // FIX-1 (journey GAPC-I1): the first notice is a line of the THREAD (run/TaskStopLine.tsx, run/taskStop.test.tsx), no longer a row of this fold that closes when the run ends
    expect(rows).toHaveLength(0)
    const activity = buildActivity(run).filter((r) => r.kind === 'notice')
    expect(activity.map((r) => r.title)).toEqual([
      'shop.example asked for a passkey. The agent did not answer it; you can do that step yourself.',
      'shop.example tried to open the print dialog. The agent did not answer it; you can do that step yourself.',
      'pay.example opened a payment sheet. The agent did not answer it; you can do that step yourself.',
    ])
  })
})
