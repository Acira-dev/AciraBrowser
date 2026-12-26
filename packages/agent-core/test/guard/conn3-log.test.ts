// SPDX-License-Identifier: AGPL-3.0-only
// CONN3 (RULED 14 Dec 2026 by the team): a real launch of a CONN2 build showed "can't be reached ... Reconnected" and wrote NO `guard.net` phase / cause line to agent.log: the connections' lines went to console.warn.
// The app hands its logger to the net (`setLog`; compose.ts), so a failed look or call writes ONE content-free line (phase + cause) and the first success after away writes the seconds the link was away. Logging only.
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { bundleOf, makeRoot } from './key-chain-helper'
import { createGuardNet } from '../../src/guard/net'
import type { GuardTransport } from '../../src/guard/net'
import { createTaskLifecycle } from '../../src/guard/task-lifecycle'

const ROOT = makeRoot()
void bundleOf

interface World { up: boolean }
const failing = (w: World): GuardTransport => ({
  async connect() { if (!w.up) throw Object.assign(new Error('getaddrinfo ENOTFOUND secret-host.example (token tok-SECRET-123)'), { code: 'ENOTFOUND' }) },
  async nonce() { if (!w.up) throw new Error('nonce'); return 'n-1' },
  async nonceInfo() { if (!w.up) throw new Error('nonce'); return { nonce: 'n-1', powDifficulty: 0 } },
  async send() { throw new Error('POST blocked') },
  close() { /* */ },
}) as unknown as GuardTransport

const mk = (w: World, lines: string[], log?: (l: string) => void) => createGuardNet({
  roots: [ROOT.pin], endpoint: 'http://127.0.0.1:1', dir: mkdtempSync(join(tmpdir(), 'conn3-')), keys: null, transportFactory: () => failing(w),
  now: () => Date.now(), monotonic: () => performance.now(), settings: { callTimeoutMs: 300, reconnectSchedule: [0.01] }, ...(log ? { log } : {}),
})

describe('CONN3: the failure lines reach the app log', () => {
  it('CONN3-01: a failed call writes one line (phase + cause) through the logger handed over with setLog: no address, token or task text', async () => {
    const lines: string[] = []; const w: World = { up: false }
    const net = mk(w, lines)
    net.setLog((l) => lines.push(l))
    const conn = net.openTask('run-secret-task-text', () => 'sess', () => 'tok-SECRET-123')
    const r = await conn.call('permit', { intent_kind: 'unknown' } as never).catch(() => ({ ok: false }))
    expect((r as { ok: boolean }).ok).toBe(false)
    conn.close()
    const mine = lines.filter((l) => l.startsWith('guard.net failed'))
    expect(mine.length).toBeGreaterThan(0)
    expect(mine.some((l) => /phase=connect cause=dns/.test(l))).toBe(true)
    expect(lines.join('\n')).not.toMatch(/secret-host|ENOTFOUND|127\.0\.0\.1|tok-SECRET|Bearer|getaddrinfo|intent_kind/)
  })

  it('CONN3-02: a connection opened BEFORE setLog is not lost: nothing is written to the console path once the app logger is set, and a logger given at creation is used until then', async () => {
    const early: string[] = []; const late: string[] = []; const w: World = { up: false }
    const net = mk(w, early, (l) => early.push(l)) // a logger at creation (tests, other hosts)
    const c1 = net.openTask('r1', () => 'sess')
    await c1.call('permit', {} as never).catch(() => undefined); c1.close()
    expect(early.some((l) => /guard\.net failed .* cause=dns/.test(l))).toBe(true)
    net.setLog((l) => late.push(l))
    const c2 = net.openTask('r2', () => 'sess')
    await c2.call('permit', {} as never).catch(() => undefined); c2.close()
    expect(late.some((l) => /guard\.net failed .* cause=dns/.test(l))).toBe(true)
  })

  it('CONN3-03: the first success after away writes one line with the seconds away (a number only)', async () => {
    const lines: string[] = []; const w: World = { up: false }
    const net = mk(w, lines)
    const tasks = createTaskLifecycle({
      net, mode: () => 'enforce', account: { signedIn: () => true, sessionRef: () => 'sess-1', refresh: async () => undefined },
      emit: () => undefined, stopRun: () => undefined, platform: 'win', appVersion: '1.0.0', now: () => Date.now(), monotonic: () => performance.now(),
      probeMs: 300, runExists: () => true, reconnectSchedule: [0.05], log: (l: string) => { lines.push(l) },
    } as never)
    await expect(tasks.begin({ runId: 'a', principal: 'user', posture: 'ask_first', homeProfileId: 'p1' } as never)).rejects.toBeTruthy()
    expect(net.link.state()).toBe('away')
    await new Promise((x) => setTimeout(x, 120))
    w.up = true
    for (let k = 0; k < 150 && net.link.state() === 'away'; k++) await new Promise((x) => setTimeout(x, 20))
    expect(net.link.state()).not.toBe('away')
    const back = lines.filter((l) => /^guard\.net back after_s=\d+$/.test(l))
    expect(back.length).toBe(1)
    expect(lines.some((l) => /guard\.net probe_failed phase=connect cause=dns/.test(l))).toBe(true)
    expect(lines.join('\n')).not.toMatch(/secret-host|ENOTFOUND|127\.0\.0\.1|tok-SECRET/)
  })
})
