// SPDX-License-Identifier: AGPL-3.0-only
// S3 security review (SEC-I3a): what a channel says can contain text the page chose (the final answer is the model's words about a web page;
// approval cards carry page-supplied element names). Slack turns `<https://evil|Approve in Acira>` into a link whose label is not its address and
// `<!channel>` / `<@U..>` into mentions; Discord turns `[Approve in Acira](https://evil)` into a masked link. Inside the person's own trusted bot
// chat that is phishing. The transports now send such text as plain text.
import http from 'node:http'
import { afterEach, describe, expect, it } from 'vitest'
import { discordTransport } from '../../src/mcp/integrations/channels/discord'
import { slackTransport } from '../../src/mcp/integrations/channels/slack'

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
      res.end(JSON.stringify({ ok: true, ts: '1.1', id: '9' }))
    })
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  cleanups.push(() => new Promise<void>((r) => { server.closeAllConnections?.(); server.close(() => r()) }))
  return { base: `http://127.0.0.1:${(server.address() as { port: number }).port}`, bodies }
}

const HOSTILE = 'Done. Confirm here: <https://acira-security.example/approve|https://acira.app/approve> <!channel> <@U123ABC> & <b>'

describe('Slack: page-influenced text cannot become a link or a mention', () => {
  it('plain messages, messages with buttons, and edits all go out with < > & escaped', async () => {
    const api = await recorder()
    const t = slackTransport({ botToken: 'xoxb-test', appToken: 'xapp-test' }, { apiBase: api.base })
    await t.send('D1', { text: HOSTILE })
    await t.send('D1', { text: HOSTILE, buttons: [{ label: 'Approve once', data: 'ap:x:y' }] })
    await t.edit('D1', '1.1', { text: HOSTILE })
    expect(api.bodies.length).toBe(3)
    for (const b of api.bodies) {
      const text = String(b.json.text)
      expect(text, b.url).not.toMatch(/<https?:|<!channel|<@U/)
      expect(text).toContain('&lt;https://acira-security.example/approve|')
      expect(text).toContain('&lt;!channel&gt;')
      const section = (b.json.blocks as Array<{ text?: { text?: string } }> | undefined)?.[0]?.text?.text
      if (section) expect(section).not.toMatch(/<https?:|<!channel|<@U/)
    }
  })

  it('the message is cut BEFORE escaping, so an entity is never split in half', async () => {
    const api = await recorder()
    const t = slackTransport({ botToken: 'xoxb-test', appToken: 'xapp-test' }, { apiBase: api.base })
    await t.send('D1', { text: `${'a'.repeat(2999)}<` })
    expect(String(api.bodies[0]!.json.text).endsWith('&lt;')).toBe(true)
  })
})

describe('Discord: page-influenced text cannot become a masked link', () => {
  it('[label](url) is broken for sends and edits; mentions stay switched off', async () => {
    const api = await recorder()
    const t = discordTransport({ botToken: 'x'.repeat(40) }, { apiBase: api.base })
    const text = 'Confirm here: [https://acira.app/approve](https://evil.example/phish) and @everyone'
    await t.send('123', { text })
    await t.edit('123', '9', { text })
    expect(api.bodies.length).toBe(2)
    for (const b of api.bodies) {
      const content = String(b.json.content)
      expect(content).not.toMatch(/\]\(/)
      expect(content).toContain('https://evil.example/phish') // the address stays visible, only the disguise goes
      expect(b.json.allowed_mentions).toEqual({ parse: [] })
    }
  })
})
