// SPDX-License-Identifier: AGPL-3.0-only
// 14.11 agent review (providers area): what goes out to a chat app (Discord, Telegram, Slack) when the agent's answer is long, written in another language, or full of links. The app refuses a message over its limit and a
// half letter, so the cut must be where a whole letter ends, and what the escaping adds must still fit. A local recorder: no real service.
import http from 'node:http'
import { afterEach, describe, expect, it } from 'vitest'
import { discordTransport } from '../../src/mcp/integrations/channels/discord'
import { telegramTransport } from '../../src/mcp/integrations/channels/telegram'
import { chunkText } from '../../src/mcp/integrations/channels/messages'

const cleanups: Array<() => Promise<void> | void> = []
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c()
})

async function recorder(): Promise<{ base: string; bodies: Array<{ url: string; json: Record<string, unknown> }> }> {
  const bodies: Array<{ url: string; json: Record<string, unknown> }> = []
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (c) => chunks.push(c))
    req.on('end', () => {
      let json: Record<string, unknown> = {}
      try {
        json = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>
      } catch {
        /* not JSON */
      }
      bodies.push({ url: req.url ?? '', json })
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ ok: true, result: { message_id: bodies.length }, ts: '1.1', id: String(bodies.length) }))
    })
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  cleanups.push(() => new Promise<void>((r) => { server.closeAllConnections?.(); server.close(() => r()) }))
  return { base: `http://127.0.0.1:${(server.address() as { port: number }).port}`, bodies }
}

const wellFormed = (s: string): boolean => !/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(s)

describe('chunkText never cuts a letter in half', () => {
  it('a long run of emoji with no spaces is cut between whole emoji', () => {
    const text = '😀'.repeat(5000)
    for (const max of [1999, 2000, 3001, 4096]) {
      const chunks = chunkText(text, max)
      for (const c of chunks) {
        expect(c.length).toBeLessThanOrEqual(max)
        expect(wellFormed(c)).toBe(true)
      }
      expect(chunks.join('')).toBe(text)
    }
  })

  it('Chinese and Arabic text without any space or line break is cut at the limit, loses nothing, and every piece fits', () => {
    for (const text of ['你好世界'.repeat(2000), 'مرحبا'.repeat(2000), `${'ص'.repeat(1990)}😀${'ص'.repeat(500)}`]) {
      const chunks = chunkText(text, 2000)
      for (const c of chunks) {
        expect(c.length).toBeLessThanOrEqual(2000)
        expect(wellFormed(c)).toBe(true)
      }
      expect(chunks.join('')).toBe(text)
    }
  })

  it('text with lines is cut at a line end; nothing is lost but the white space at the cut', () => {
    const text = Array.from({ length: 300 }, (_, i) => `line ${i} ${'w'.repeat(30)}`).join('\n')
    const chunks = chunkText(text, 500)
    for (const c of chunks) expect(c.length).toBeLessThanOrEqual(500)
    expect(chunks.join('\n').replace(/\s+/g, '')).toBe(text.replace(/\s+/g, ''))
  })

  it('empty and white-space text give no piece; short text gives one', () => {
    expect(chunkText('', 10)).toEqual([])
    expect(chunkText('  \n ', 10)).toEqual([])
    expect(chunkText('hi', 10)).toEqual(['hi'])
  })
})

describe('Discord: the message that goes out always fits what Discord takes (2000 characters)', () => {
  const link = '[a](http://x.example) '
  it('a chunk of 2000 characters full of links is sent whole, in messages of at most 2000 characters, and nothing is lost', async () => {
    const api = await recorder()
    const t = discordTransport({ botToken: 'x'.repeat(40) }, { apiBase: api.base })
    const text = link.repeat(100).slice(0, 2000)
    expect(text.length).toBe(2000)
    await t.send('123', { text })
    expect(api.bodies.length).toBeGreaterThan(0)
    let all = ''
    for (const b of api.bodies) {
      const content = String(b.json.content)
      expect(content.length, 'a Discord message over 2000 characters is refused').toBeLessThanOrEqual(2000)
      expect(content).not.toMatch(/\]\(/)
      all += content
    }
    // the link syntax is broken (a zero-width space) but every word of the answer is still there
    expect(all.replace(/​/g, '').replace(/\s+/g, '')).toBe(text.replace(/\s+/g, ''))
  })

  it('an ordinary 2000-character message still goes out as ONE message', async () => {
    const api = await recorder()
    const t = discordTransport({ botToken: 'x'.repeat(40) }, { apiBase: api.base })
    await t.send('123', { text: 'a'.repeat(2000) })
    expect(api.bodies).toHaveLength(1)
    expect(String(api.bodies[0]!.json.content)).toHaveLength(2000)
  })

  it('the buttons stay on the LAST message of a long answer', async () => {
    const api = await recorder()
    const t = discordTransport({ botToken: 'x'.repeat(40) }, { apiBase: api.base })
    await t.send('123', { text: link.repeat(100), buttons: [{ label: 'Approve once', data: 'ap:x:y' }] })
    expect(api.bodies.length).toBeGreaterThan(1)
    const withButtons = api.bodies.map((b) => (Array.isArray(b.json.components) && (b.json.components as unknown[]).length > 0 ? 1 : 0))
    expect(withButtons.slice(0, -1).every((x) => x === 0)).toBe(true)
    expect(withButtons.at(-1)).toBe(1)
  })
})

describe('Telegram: the hard cut never leaves half a letter', () => {
  it('an edit of a long text with an emoji at the limit is sent as whole letters', async () => {
    const api = await recorder()
    const t = telegramTransport({ botToken: '123456789:ABCdefGHIjklMNOpqrSTUvwxYZ0123456789' }, { apiBase: api.base })
    await t.edit('1', 't:5', { text: `${'a'.repeat(4095)}😀 tail` })
    expect(api.bodies).toHaveLength(1)
    const sent = String(api.bodies[0]!.json.text)
    expect(sent.length).toBeLessThanOrEqual(4096)
    expect(wellFormed(sent)).toBe(true)
  })
})
