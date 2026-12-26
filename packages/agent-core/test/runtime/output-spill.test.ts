// SPDX-License-Identifier: AGPL-3.0-only
// EXEC3 port 2: a long result of an extraction / connector tool is kept in a file of the run; the context gets a preview + how to read more; read_output reads
// a range or searches it. The text is masked exactly like the in-context text, only the run that wrote it reads it, the file goes with the run, bounded tools are
// never touched.
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod'
import { afterEach, describe, expect, it } from 'vitest'
import type { AciraTool, ToolResult } from '../../src/contracts'
import { isSpillable, OutputSpill, previewOf, SPILL_PREVIEW_CHARS, SPILL_THRESHOLD_CHARS } from '../../src/runtime/output-spill'
import { createContentGuard } from '../../src/policy'
import { fakeAgentFactory, type Harness, makeHarness, startIdleAgentRun } from './helpers'

let hs: Harness[] = []
let dirs: string[] = []
afterEach(async () => {
  for (const h of hs) await h.rt.dispose()
  hs = []
  for (const d of dirs) rmSync(d, { recursive: true, force: true })
  dirs = []
})

const TOKEN = 'correct-horse-battery-staple-91'
const rows = (n: number): string => Array.from({ length: n }, (_, i) => `row ${i + 1}: item-${i + 1} price ${10 + i}.00 EUR${i === 1234 || i === 4 ? ` token ${TOKEN}` : ''}`).join('\n')

function bigTool(name: string, text: () => string, untrusted = true): AciraTool {
  return {
    name,
    description: 'test',
    inputSchema: z.object({}).strict(),
    effect: 'read',
    async facts() {
      return { tool: name, kind: 'meta', effect: 'read', origin: 'test:big', ...(untrusted ? { untrusted: true } : {}) } as never
    },
    async run() {
      return { ok: true, delivery: 'done', data: { text: text() } } as ToolResult
    },
  }
}

const idleAgent = () =>
  fakeAgentFactory(
    (opts) =>
      new Promise<void>((resolve) => {
        if (opts.signal?.aborted) return resolve()
        opts.signal?.addEventListener('abort', () => resolve(), { once: true })
      }),
  )

async function setup(withDir = true, guard?: ReturnType<typeof createContentGuard>) {
  const dir = mkdtempSync(join(tmpdir(), 'acira-spill-'))
  dirs.push(dir)
  const h = makeHarness({
    agent: idleAgent(),
    extraTools: [bigTool('extract', () => rows(2000)), bigTool('bigtext', () => rows(2000)), bigTool('extract_small', () => rows(20))],
    overrides: { ...(withDir ? { outputsDir: dir } : {}), ...(guard ? { guard: guard as never } : {}) },
  })
  hs.push(h)
  const { run, runId } = await startIdleAgentRun(h)
  const call = (tool: string, args: unknown = {}, r = run): Promise<ToolResult> => h.rt.dispatcher.dispatchFor(r)({ tool, args, workerId: 'root', signal: new AbortController().signal })
  return { h, run, runId, call, dir }
}
const textOf = (r: ToolResult): string => (r.ok ? String((r.data as { text?: string }).text ?? '') : r.message)

describe('OutputSpill (pure)', () => {
  it('preview cuts at a line break; an id is a counter, never a path; another run cannot reach it; dropRun removes the files', () => {
    const dir = mkdtempSync(join(tmpdir(), 'acira-spill-'))
    dirs.push(dir)
    const s = new OutputSpill(dir)
    const a = s.spill('runA', 'line one\nline two\nline three')!
    expect(a).toMatchObject({ id: 'o1', total: 28, cut: false })
    expect(s.load('runA', 'o1')).toBe('line one\nline two\nline three')
    expect(s.load('runB', 'o1')).toBeUndefined()
    expect(s.load('runA', '../../etc/passwd')).toBeUndefined()
    expect(s.load('runA', 'o2')).toBeUndefined()
    expect(s.spill('runA', 'x')!.id).toBe('o2')
    s.dropRun('runA')
    expect(s.load('runA', 'o1')).toBeUndefined()
    expect(existsSync(join(dir, 'runA'))).toBe(false)
    const long = `${'abcdefghi\n'.repeat(400)}`
    const p = previewOf(long)
    expect(p.length).toBeLessThanOrEqual(SPILL_PREVIEW_CHARS)
    expect(p.endsWith('\n')).toBe(true)
  })
  it('a start sweep removes what a crashed run left; only connector results and the named extraction tools are spillable', () => {
    const dir = mkdtempSync(join(tmpdir(), 'acira-spill-'))
    dirs.push(dir)
    new OutputSpill(dir).spill('old-run', 'left behind')
    const s = new OutputSpill(dir)
    expect(s.sweepAll()).toBe(1)
    expect(readdirSync(dir)).toEqual([])
    expect(isSpillable('extract', false)).toBe(true)
    expect(isSpillable('collect_pages', false)).toBe(true)
    expect(isSpillable('anything', true)).toBe(true)
    for (const bounded of ['snapshot', 'read', 'grep', 'diff', 'tabs', 'act', 'navigate', 'search', 'read_file', 'read_output']) expect(isSpillable(bounded, false)).toBe(false)
  })
})

describe('dispatcher: a long extraction result is spilled', () => {
  it('the context gets a short preview and the note (how much was left out, how to read more); the whole text is in the run file', async () => {
    const { call, run, dir } = await setup()
    const r = await call('extract')
    expect(r.ok).toBe(true)
    const t = textOf(r)
    expect(t.length).toBeLessThan(SPILL_PREVIEW_CHARS + 1500)
    expect(t).toContain('row 1: item-1')
    expect(t).not.toContain('row 1000:') // the middle is left out; EXEC5b item 6: the END of the result is shown (its last rows), so 'row 2000:' IS in the preview now
    expect(t).toContain('row 2000:')
    expect(t).toMatch(/characters elided/)
    expect(t).toMatch(/Output too long for the conversation: [\d,]+ characters\. The first [\d,]+ and the last [\d,]+ characters are shown; the middle [\d,]+ were left out\. Read more with read_output \{"id":"o1","from":\d+\}/)
    const files = readdirSync(join(dir, run.id))
    expect(files).toEqual(['o1.txt'])
    expect(readFileSync(join(dir, run.id, 'o1.txt'), 'utf8')).toContain('row 2000:')
  })

  it('the preview shows how to read more: read_output by range continues where the preview stopped; grep finds a line with its offset', async () => {
    const { call } = await setup()
    const first = textOf(await call('extract'))
    const shown = Number(/The first ([\d,]+) and the last/.exec(first)![1].replace(/,/g, ''))
    const part = await call('read_output', { id: 'o1', from: shown, length: 500 })
    expect(part.ok).toBe(true)
    expect(textOf(part)).toMatch(new RegExp(`characters ${shown}-\\d+ of \\d+\\. Continue with from: \\d+`))
    const hit = await call('read_output', { id: 'o1', grep: 'item-1999', context: 1 })
    expect(textOf(hit)).toContain('row 1999: item-1999')
    expect(textOf(hit)).toContain('row 2000: item-2000')
    expect(textOf(hit)).toMatch(/@\d+ row 1999/)
    const none = await call('read_output', { id: 'o1', grep: 'zzz-not-there' })
    expect(textOf(none)).toContain('no line contains')
    const past = await call('read_output', { id: 'o1', from: 99_999_999 })
    expect(past).toMatchObject({ ok: false, code: 'invalid_args' })
  })

  it('masking: a secret inside the text is masked in the preview, in the file, and in what read_output returns', async () => {
    const guard = createContentGuard({})
    const { call, run, dir } = await setup(true, guard)
    guard.registerSecret(run.id, TOKEN)
    const shown = textOf(await call('extract'))
    expect(shown).toContain('row 5:') // the secret sits on row 5 and row 1235: once in the preview, once only in the file
    expect(shown).not.toContain(TOKEN)
    expect(readFileSync(join(dir, run.id, 'o1.txt'), 'utf8')).not.toContain(TOKEN)
    expect(readFileSync(join(dir, run.id, 'o1.txt'), 'utf8')).toContain('[REDACTED:secret]')
    const hit = await call('read_output', { id: 'o1', grep: 'token' })
    expect(textOf(hit)).toContain('row 1235')
    expect(textOf(hit)).not.toContain(TOKEN)
  })

  it('NEG: a short result, a tool that is not in the list, and a run with no output folder are never spilled', async () => {
    const { call, dir } = await setup()
    expect(textOf(await call('extract_small'))).not.toContain('Output too long')
    const big = textOf(await call('bigtext'))
    expect(big).not.toContain('Output too long')
    expect(big).toContain('row 2000:')
    expect(readdirSync(dir)).toEqual([])
    const bare = await setup(false)
    expect(textOf(await bare.call('extract'))).toContain('row 2000:')
    expect(bare.h.rt.registry.has('read_output')).toBe(false)
  })

  it('only the run that wrote it can read it; a bad id is refused with a plain sentence', async () => {
    const { h, call, runId } = await setup()
    await call('extract')
    const second = await h.rt.send({ chatId: 'chat-2', text: 'Use shop.test please' })
    const other = h.runObj(second.runId)
    expect(second.runId).not.toBe(runId)
    const r = await call('read_output', { id: 'o1' }, other)
    expect(r).toMatchObject({ ok: false, code: 'invalid_args' })
    expect((r as { message: string }).message).toMatch(/not available/)
    expect(await call('read_output', { id: 'o1' })).toMatchObject({ ok: true })
    expect(await call('read_output', { id: '../x' })).toMatchObject({ ok: false })
  })

  it('the file goes with the run: Stop removes the run folder', async () => {
    const { h, call, run, runId, dir } = await setup()
    await call('extract')
    expect(existsSync(join(dir, run.id))).toBe(true)
    await h.rt.stop(runId)
    await h.waitFor(() => !existsSync(join(dir, run.id)), 4000)
    expect(existsSync(join(dir, run.id))).toBe(false)
  })

  it('threshold: a result just under it stays whole, just over it is spilled', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'acira-spill-'))
    dirs.push(dir)
    let size = SPILL_THRESHOLD_CHARS
    const h = makeHarness({ agent: idleAgent(), extraTools: [bigTool('extract', () => 'x'.repeat(size))], overrides: { outputsDir: dir } })
    hs.push(h)
    const { run } = await startIdleAgentRun(h)
    const call = () => h.rt.dispatcher.dispatchFor(run)({ tool: 'extract', args: {}, workerId: 'root', signal: new AbortController().signal })
    expect(textOf(await call())).not.toContain('Output too long')
    size = SPILL_THRESHOLD_CHARS + 1
    expect(textOf(await call())).toContain('Output too long')
  })
})
