// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// MOTION-A5 (row 7, founder rule: Stop everywhere): Stop is offered from the moment a message is submitted, and with no run id yet it reaches main by CHAT id (core: stopStartsOfChat cancels the pending start).
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { setIpcForTests } from '../ipc/client'
import { stopChat } from './useAgentChat'

describe('Stop during the pending start', () => {
  it('stopChat with no run sends the chat id to main (not an empty stop)', async () => {
    const invoke = vi.fn(async () => ({ ok: true }))
    setIpcForTests({ available: true, invoke: invoke as never })
    await stopChat('c-pending')
    expect(invoke).toHaveBeenCalledWith('stop', { runId: undefined, chatId: 'c-pending' })
  })
  it('the composer shows Stop while the chat is submitted and no run is active; main routes a run-less Stop to the chat\'s pending starts; the stopped start is no error card', () => {
    const view = readFileSync(path.resolve(__dirname, 'ChatView.tsx'), 'utf8')
    expect(view).toMatch(/busy=\{\(busy && composerStops\(active\?\.state\)\) \|\| pendingStart\}/)
    // PENCIL3 (REAL53): the same pending start, plus the edited task that is on its way (Stop is there from Enter on)
    expect(view).toMatch(/const pendingStart = \(chat\.status === 'submitted' && !active && !\(statusRun\?\.endedAt/)
    expect(view).toMatch(/\|\| editSend !== undefined/)
    const main = readFileSync(path.resolve(__dirname, '../../../../desktop/agent/agent-main.cjs'), 'utf8')
    expect(main).toMatch(/runtime\.stopStartsOfChat\(p\.chatId,'user'\)/)
    expect(readFileSync(path.resolve(__dirname, 'useAgentChat.ts'), 'utf8')).toMatch(/start_stopped\|stopped before it started/)
  })
})
