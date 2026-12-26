// SPDX-License-Identifier: AGPL-3.0-only
// 14.11 agent review (providers area): what the coding agent writes arrives in pieces cut at any byte. A letter that takes several bytes (Arabic, Chinese, accents, emoji) can be cut in two; both pieces must
// still read as that letter. Against a fake utility process (Electron's) and a real child process (plain Node).
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { childProcessSpawner, utilityProcessSpawner } from '../../src/acp/proc'
import { AcpClient } from '../../src/acp/client'

class FakeUtility extends EventEmitter {
  pid: number | undefined = 99
  stdout = new EventEmitter()
  stderr = new EventEmitter()
  postMessage(): void {}
  kill(): boolean { return true }
}

let dir: string
let fake: FakeUtility
const spawnUtility = () => utilityProcessSpawner({ utilityProcess: { fork: () => (fake = new FakeUtility()) as never } } as never, dir)({ command: 'x', args: [], env: {}, cwd: dir, platform: 'darwin', nodeScript: 'adapter.js' })
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'acira-utf8-')) })
afterEach(() => { rmSync(dir, { recursive: true, force: true }) })

/** `text` as bytes, cut in the middle of its first multi-byte letter. */
function cutInTheMiddle(text: string): [Buffer, Buffer] {
  const bytes = Buffer.from(text, 'utf8')
  let at = 0
  while (at < bytes.length && bytes[at]! < 0x80) at++
  // `at` is the first byte of a multi-byte letter: cut one byte after it
  return [bytes.subarray(0, at + 1), bytes.subarray(at + 1)]
}

describe('an Electron utility process whose output is cut in the middle of a letter', () => {
  const texts = ['مرحبا بالعالم', '你好，世界', 'café déjà vu', 'ok 😀 done', 'Привет']
  it.each(texts)('stdout %s arrives whole', (text) => {
    const p = spawnUtility()
    const got: string[] = []
    p.onStdout((c) => got.push(c))
    const [a, b] = cutInTheMiddle(text)
    fake.stdout.emit('data', a)
    fake.stdout.emit('data', b)
    expect(got.join('')).toBe(text)
    expect(got.join('')).not.toContain('�')
  })

  it('stderr arrives whole too', () => {
    const p = spawnUtility()
    const got: string[] = []
    p.onStderr((c) => got.push(c))
    const [a, b] = cutInTheMiddle('خطأ: لم يتم العثور على الملف')
    fake.stderr.emit('data', a)
    fake.stderr.emit('data', b)
    expect(got.join('')).toBe('خطأ: لم يتم العثور على الملف')
  })

  it('a letter cut at every possible byte of a long answer never turns into a replacement mark', () => {
    const text = JSON.stringify({ method: 'session/update', params: { update: { content: { text: 'السلام عليكم 你好 café 😀 — end' } } } })
    const bytes = Buffer.from(`${text}\n`, 'utf8')
    for (let cut = 1; cut < bytes.length; cut++) {
      const p = spawnUtility()
      const got: string[] = []
      p.onStdout((c) => got.push(c))
      fake.stdout.emit('data', bytes.subarray(0, cut))
      fake.stdout.emit('data', bytes.subarray(cut))
      expect(got.join('')).toBe(`${text}\n`)
    }
  })

  it('the client reads an answer in another language through a cut and hands it on whole', () => {
    const updates: string[] = []
    const client = new AcpClient({
      command: 'x', args: [], env: {}, cwd: dir,
      clientInfo: { name: 't', title: 't', version: '1' },
      handlers: { onUpdate: (_s, u) => updates.push(String((u.content as { text?: string } | undefined)?.text ?? '')), onPermission: () => undefined, onDenied: () => undefined, onExit: () => undefined },
      spawner: (req) => spawnUtilityFor(req),
    })
    const spawnUtilityFor = (_req: unknown) => spawnUtility()
    client.start()
    const line = `${JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 's1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'تم فتح الصفحة بنجاح' } } } })}\n`
    const bytes = Buffer.from(line, 'utf8')
    const at = bytes.indexOf(Buffer.from('ت')) + 1
    fake.stdout.emit('data', bytes.subarray(0, at))
    fake.stdout.emit('data', bytes.subarray(at))
    expect(updates).toEqual(['تم فتح الصفحة بنجاح'])
  })
})

describe('a real child process that writes a letter in two pieces', () => {
  it('arrives whole (the plain Node path already decodes as a stream)', async () => {
    const script = "const b=Buffer.from('مرحبا','utf8');process.stdout.write(b.subarray(0,1));setTimeout(()=>process.stdout.write(b.subarray(1)),50);setTimeout(()=>process.exit(0),150)"
    const p = childProcessSpawner({ command: process.execPath, args: ['-e', script], env: { PATH: process.env.PATH ?? '' }, cwd: dir, platform: process.platform })
    const got: string[] = []
    p.onStdout((c) => got.push(c))
    await new Promise<void>((resolve) => p.onExit(() => resolve()))
    expect(got.join('')).toBe('مرحبا')
  })
})
