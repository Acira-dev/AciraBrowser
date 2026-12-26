// SPDX-License-Identifier: AGPL-3.0-only
// 14.11 agent review (providers area): the ACP client's reading of what a coding agent writes: garbage lines, answers of the wrong shape, an answer for a request nobody asked, a huge line, the process ending in the
// middle of a request, a listener that throws. A scripted fake process: nothing is started.
import { describe, expect, it, vi } from 'vitest'
import { AcpClient, AcpError, type AcpClientHandlers } from '../../src/acp/client'
import type { AcpProcess, ProcessExit, Spawner } from '../../src/acp/proc'

interface Fake {
  proc: AcpProcess
  /** what the client wrote, parsed */
  sent: Array<Record<string, any>>
  say(text: string): void
  say2(obj: unknown): void
  err(text: string): void
  exit(info?: Partial<ProcessExit>): void
  killed: number
}

function fake(): Fake {
  const out: Array<(c: string) => void> = []
  const err: Array<(c: string) => void> = []
  const exits: Array<(i: ProcessExit) => void> = []
  const f: Fake = {
    sent: [],
    killed: 0,
    say: (t) => out.forEach((cb) => cb(t)),
    say2: (o) => out.forEach((cb) => cb(`${JSON.stringify(o)}\n`)),
    err: (t) => err.forEach((cb) => cb(t)),
    exit: (i) => exits.forEach((cb) => cb({ code: 1, signal: null, ...i })),
    proc: undefined as never,
  }
  f.proc = {
    pid: 4242,
    write: (c) => {
      for (const line of c.split('\n').filter(Boolean)) f.sent.push(JSON.parse(line))
      return true
    },
    onStdout: (cb) => void out.push(cb),
    onStderr: (cb) => void err.push(cb),
    onExit: (cb) => void exits.push(cb),
    kill: () => void f.killed++,
    closeStdin: () => undefined,
  }
  return f
}

function client(f: Fake, handlers: Partial<AcpClientHandlers> = {}): AcpClient {
  const c = new AcpClient({
    command: 'x', args: [], env: {}, cwd: '/tmp',
    clientInfo: { name: 'acira', title: 'Acira', version: '1' },
    handlers: { onUpdate: () => undefined, onPermission: () => undefined, onDenied: () => undefined, onExit: () => undefined, ...handlers },
    spawner: (() => f.proc) as Spawner,
  })
  c.start()
  return c
}
const answer = (f: Fake, i: number, result: unknown) => f.say2({ jsonrpc: '2.0', id: f.sent[i]!.id, result })

describe('what the agent answers, in a shape the client did not expect', () => {
  it.each([
    ['null', null],
    ['a string', 'ok'],
    ['a number', 7],
    ['an array', [1, 2]],
  ])('initialize answered with %s still gives an object the host can read', async (_n, result) => {
    const f = fake()
    const c = client(f)
    const p = c.initialize(1000)
    answer(f, 0, result)
    const init = await p
    expect(init && typeof init === 'object').toBe(true)
    expect(() => (init as { agentCapabilities?: { mcpCapabilities?: unknown } }).agentCapabilities?.mcpCapabilities).not.toThrow()
  })

  it.each([
    ['null', null],
    ['a string', 'done'],
    ['an empty object', {}],
    ['a stop reason that is not text', { stopReason: 5 }],
  ])('a turn answered with %s ends as a normal turn with a stop reason', async (_n, result) => {
    const f = fake()
    const c = client(f)
    const p = c.prompt('s1', 'hello')
    answer(f, 0, result)
    const r = await p
    expect(typeof r.stopReason).toBe('string')
    expect(r.stopReason.length).toBeGreaterThan(0)
  })

  it('a session answered without an id is a plain failure, not a session', async () => {
    const f = fake()
    const c = client(f)
    const p = c.newSession({ cwd: '/tmp', mcpServers: [] }, 1000)
    answer(f, 0, { models: {} })
    await expect(p).rejects.toBeInstanceOf(AcpError)
  })
})

describe('what is on the wire between the messages', () => {
  it('garbage lines, arrays, numbers and half lines between real messages are ignored; the real ones are read', async () => {
    const f = fake()
    const updates: string[] = []
    const c = client(f, { onUpdate: (_s, u) => updates.push(String((u.content as { text?: string } | undefined)?.text)) })
    f.say('Loading adapter...\n')
    f.say('[1,2,3]\n')
    f.say('null\n')
    f.say('42\n')
    f.say('{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"s1","update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"one"}}}}\r\n')
    f.say('{"broken":\n')
    f.say('{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"s1","update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"two"}}}}')
    f.say('\n')
    expect(updates).toEqual(['one', 'two'])
    void c
  })

  it('one message cut into three pieces is read once, whole', () => {
    const f = fake()
    const updates: string[] = []
    client(f, { onUpdate: (_s, u) => updates.push(String((u.content as { text?: string } | undefined)?.text)) })
    const line = '{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"s1","update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"whole"}}}}\n'
    f.say(line.slice(0, 20))
    f.say(line.slice(20, 90))
    expect(updates).toEqual([])
    f.say(line.slice(90))
    expect(updates).toEqual(['whole'])
  })

  it('a message with bad shapes (no session id, no update, update as text) never reaches the screen and never throws', () => {
    const f = fake()
    const onUpdate = vi.fn()
    client(f, { onUpdate })
    for (const params of [{}, { sessionId: 's1' }, { sessionId: 's1', update: 'text' }, { sessionId: 5, update: {} }, null, 'x']) {
      expect(() => f.say2({ jsonrpc: '2.0', method: 'session/update', params })).not.toThrow()
    }
    expect(onUpdate).not.toHaveBeenCalled()
  })

  it('an answer for a request nobody asked, a repeated answer and an answer with a null id change nothing', async () => {
    const f = fake()
    const c = client(f)
    const p = c.request('session/set_model', {}, 1000)
    f.say2({ jsonrpc: '2.0', id: 999, result: 'stray' })
    f.say2({ jsonrpc: '2.0', id: null, result: 'stray' })
    f.say2({ jsonrpc: '2.0', result: 'stray' })
    answer(f, 0, { ok: 1 })
    answer(f, 0, { ok: 2 })
    expect(await p).toEqual({ ok: 1 })
  })

  it('a line over the limit is skipped and the next one is still read', () => {
    const f = fake()
    const updates: string[] = []
    client(f, { onUpdate: (_s, u) => updates.push(String((u.content as { text?: string } | undefined)?.text)) })
    f.say(`${'x'.repeat(9 * 1024 * 1024)}\n`)
    f.say('{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"s1","update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"after the huge line"}}}}\n')
    expect(updates).toEqual(['after the huge line'])
    expect(f.killed).toBe(0)
  })

  it('an agent that never ends a line is ended once it has written more than the client will ever hold', () => {
    const f = fake()
    client(f)
    const chunk = 'y'.repeat(1024 * 1024)
    for (let i = 0; i < 18; i++) f.say(chunk)
    expect(f.killed).toBeGreaterThan(0)
  })
})

describe('the process ends or is asked for something', () => {
  it('the process ending in the middle of a request fails that request with the word "exit", never leaves it waiting', async () => {
    const f = fake()
    const exits: unknown[] = []
    const c = client(f, { onExit: (i) => exits.push(i) })
    const p = c.prompt('s1', 'hi')
    f.exit({ code: 9 })
    await expect(p).rejects.toMatchObject({ code: 'exit' })
    expect(exits).toHaveLength(1)
    await expect(c.request('x', {})).rejects.toMatchObject({ code: 'closed' })
    expect(await c.exit).toMatchObject({ code: 9 })
  })

  it('exit reported twice is reported once', () => {
    const f = fake()
    const exits: unknown[] = []
    client(f, { onExit: (i) => exits.push(i) })
    f.exit()
    f.exit()
    expect(exits).toHaveLength(1)
  })

  it('a request that is not answered in time fails with "timeout" and a late answer does nothing', async () => {
    vi.useFakeTimers()
    try {
      const f = fake()
      const c = client(f)
      const p = c.request('slow', {}, 50)
      const done = expect(p).rejects.toMatchObject({ code: 'timeout' })
      await vi.advanceTimersByTimeAsync(60)
      await done
      expect(() => answer(f, 0, { late: true })).not.toThrow()
    } finally {
      vi.useRealTimers()
    }
  })

  it('a permission question whose handler throws is answered "cancelled"; one with no options still gets an answer', async () => {
    const f = fake()
    client(f, { onPermission: () => { throw new Error('handler broke') } })
    f.say2({ jsonrpc: '2.0', id: 7, method: 'session/request_permission', params: { sessionId: 's1', toolCall: { title: 'x' }, options: 'not a list' } })
    await vi.waitFor(() => expect(f.sent.find((m) => m.id === 7)).toBeDefined())
    expect(f.sent.find((m) => m.id === 7)!.result.outcome).toEqual({ outcome: 'cancelled' })
  })

  it('a request for files, a terminal or something unknown is refused, told to the host, and never granted', async () => {
    const f = fake()
    const denied: string[] = []
    client(f, { onDenied: (k, m) => denied.push(`${k}:${m}`) })
    f.say2({ jsonrpc: '2.0', id: 1, method: 'fs/read_text_file', params: { path: '/etc/passwd' } })
    f.say2({ jsonrpc: '2.0', id: 2, method: 'terminal/create', params: { command: 'rm' } })
    f.say2({ jsonrpc: '2.0', id: 3, method: 'something/else', params: {} })
    f.say2({ jsonrpc: '2.0', id: 0, method: 'fs/write_text_file', params: {} })
    await vi.waitFor(() => expect(f.sent.length).toBe(4))
    for (const m of f.sent) expect(m.error?.code).toBe(-32601)
    expect(denied).toEqual(['fs:fs/read_text_file', 'terminal:terminal/create', 'other:something/else', 'fs:fs/write_text_file'])
  })

  it('a listener that throws never breaks the reading of the next message', () => {
    const f = fake()
    const seen: string[] = []
    client(f, {
      onUpdate: (_s, u) => { seen.push(String(u.sessionUpdate)); throw new Error('render broke') },
      onStderr: () => { throw new Error('log broke') },
    })
    f.err('some words\n')
    f.say2({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 's', update: { sessionUpdate: 'a' } } })
    f.say2({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 's', update: { sessionUpdate: 'b' } } })
    expect(seen).toEqual(['a', 'b'])
  })

  it('what the agent wrote on stderr is kept only as a short tail', () => {
    const f = fake()
    const c = client(f)
    for (let i = 0; i < 40; i++) f.err(`line ${i} ${'z'.repeat(1000)}\n`)
    expect(c.stderr.length).toBeLessThanOrEqual(16 * 1024)
    expect(c.stderr).toContain('line 39')
  })
})
