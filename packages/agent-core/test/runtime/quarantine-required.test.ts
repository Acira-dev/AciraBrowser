// SPDX-License-Identifier: AGPL-3.0-only
// The quarantine trial (the safety check that holds a page's requests while the person decides) is expected in a shipped build. If its module did not load, no task starts - a chat message,
// a schedule, an outside app's task or a hosted coding agent - and the person is told in words. It never quietly falls back to the pre-click path (3 Dec 2026).
import { describe, expect, it } from 'vitest'
import { AgentRuntimeImpl, RuntimeError } from '../../src/runtime/run-manager'

const runtime = (host: Record<string, unknown>) => {
  const rt = Object.create(AgentRuntimeImpl.prototype) as AgentRuntimeImpl
  ;(rt as unknown as { deps: unknown }).deps = { enterprise: { paused: () => false, clampPosture: (p: string) => p }, host }
  return rt
}
const refused = async (p: Promise<unknown>) => {
  await expect(p).rejects.toBeInstanceOf(RuntimeError)
  await expect(p).rejects.toMatchObject({ code: 'quarantine_unavailable', message: expect.stringMatching(/safety check \(quarantine\) did not start, so it will not run tasks/) })
}

describe('a build that expects the quarantine trial, without it', () => {
  const rt = runtime({ quarantineRequired: true })
  it('refuses a message, a schedule, an outside app task and a hosted coding agent, and says why', async () => {
    await refused(rt.send({ chatId: 'c', text: 'hello' } as never))
    await refused(rt.startRun({ principal: { kind: 'schedule', scheduleId: 's' }, prompt: 'x' } as never))
    await refused(rt.startRun({ principal: { kind: 'mcp', client: 'x', pairingId: 'p' }, prompt: 'x' } as never))
    await refused(rt.startExternalRun({ principal: { kind: 'agent', chatId: 'c', via: 'claude' }, origins: [], allowActions: true } as never))
  })
})

describe('the same check does not fire where it must not', () => {
  it('with the trial present, or in a host that never expected one, the start gets past the check', async () => {
    for (const host of [{ quarantineRequired: true, trial: {} }, { quarantineRequired: false }, {}]) {
      // past the check it needs the rest of a real runtime, so it fails there - with anything but this refusal
      const result = await runtime(host).send({ chatId: 'c', text: 'hello' } as never).then(() => null, (e: unknown) => e)
      expect((result as { code?: string } | null)?.code).not.toBe('quarantine_unavailable')
    }
  })
})
