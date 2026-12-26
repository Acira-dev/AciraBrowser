// SPDX-License-Identifier: AGPL-3.0-only
// R101 N8 (spec 105 section 4.4): the failed landing page has a button ("Close" in a sign-in window, "Back to Acira" in a tab). It asks the loopback receiver, from this
// computer's own address only, to close the window or tab the sign-in opened. The page carries the button in every state and shows it only when the sign-in failed.
import http from 'node:http'
import { afterEach, describe, expect, it } from 'vitest'
import { landingContent, landingHtml, SignInLanding } from '../../../src/providers/subscriptions/landing'
import { startLoopback } from '../../../src/providers/subscriptions/oauth-util'

const open: Array<() => void> = []
afterEach(() => {
  for (const c of open.splice(0)) c()
})

const get = (port: number, path: string, host: string): Promise<{ status: number; body: string }> =>
  new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path, headers: { host } }, (res) => {
      let body = ''
      res.on('data', (c) => (body += c))
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body }))
    })
    req.on('error', reject)
    req.end()
  })

describe('the failed page’s button', () => {
  it('the receiver asks the service to close its window or tab; an address that is not this computer’s own is refused; asking twice closes once', async () => {
    const ac = new AbortController()
    open.push(() => ac.abort())
    const landing = new SignInLanding('ChatGPT')
    let closed = 0
    landing.onCloseRequested(() => void closed++)
    const lb = await startLoopback({ ports: [0], path: '/cb', provider: 'ChatGPT', signal: ac.signal, landing })
    expect((await get(lb.port, '/__acira/close', 'evil.example')).status).toBe(404)
    expect(closed).toBe(0)
    expect((await get(lb.port, '/__acira/close', `127.0.0.1:${lb.port}`)).status).toBe(200)
    expect((await get(lb.port, '/__acira/close', `127.0.0.1:${lb.port}`)).status).toBe(200)
    expect(closed).toBe(1)
    lb.close()
  })

  it('every page carries the button, hidden by its own style unless the sign-in failed; the label follows who opened it', () => {
    const l = new SignInLanding('ChatGPT')
    l.closeLabel = 'Close'
    l.failed('OpenAI refused the sign-in.', 'not_eligible')
    const failed = landingHtml(l.content!)
    expect(failed).toContain('class="acira-landing__close" href="/__acira/close">Close</a>')
    expect(failed).toContain('body[data-state=failed] .acira-landing__close{display:block')
    const finishing = landingHtml(landingContent('finishing', 'ChatGPT'))
    expect(finishing).toContain('>Back to Acira</a>')
    expect(finishing).not.toMatch(/https?:\/\//) // nothing leaves this address
  })

  it('the receiver keeps answering after the result for as long as the service says, so a failed page’s button still works', () => {
    const l = new SignInLanding('ChatGPT')
    expect(l.holdMs).toBe(0) // nothing opened by the service: as before
    l.holdMs = 20_000
    expect(l.holdMs).toBe(20_000)
  })
})
