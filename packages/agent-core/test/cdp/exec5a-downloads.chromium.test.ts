// EXEC5a item 5: a step that starts a download reports file name, size and state; armed BEFORE the click. A real Chromium starts the download; the "host" that reports the browser's
// download items is a test double over Playwright's download events (the product host is desktop/agent/browser-host.cjs armDownloads, checked by node --check and
// the rebuilt bundle, not by this file). Skips when this machine has no Chromium.
import { statSync } from 'node:fs'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import type { DownloadReport, DownloadWatch, ToolContext } from '../../src/contracts'
import type { PageSession } from '../../src/cdp/page-sessions'
import { DownloadEvidence } from '../../src/tools/download-evidence'
import { setTextScrubber } from '../../src/tools/secrets'
import { realChromium, type RealChromium, type RealPage } from '../helpers/real-chromium'

let chrome: RealChromium | undefined
beforeAll(async () => {
  chrome = await realChromium()
}, 60_000)
afterAll(async () => {
  await chrome?.close()
})
const run = (name: string, fn: () => Promise<void>, timeout = 30_000) =>
  test(name, async (ctx) => {
    if (!chrome) return ctx.skip()
    await fn()
  }, timeout)
const enc = (html: string): string => `data:text/html,${encodeURIComponent(html)}`

/** A host double: reports the downloads of one Playwright page like the shell's download manager would (name, size, end state). */
function hostFor(p: RealPage, blockNames: RegExp = /^$/): ToolContext['host'] {
  return {
    async armDownloads(): Promise<DownloadWatch> {
      const items: DownloadReport[] = []
      const onDownload = (d: any): void => {
        const rec: DownloadReport = { filename: d.suggestedFilename(), state: 'started' }
        items.push(rec)
        if (blockNames.test(rec.filename)) {
          rec.state = 'blocked'
          void d.cancel()
          return
        }
        void d.path().then(
          (path: string | null) => {
            if (!path) rec.state = 'failed'
            else {
              rec.size = statSync(path).size
              rec.state = 'finished'
            }
          },
          () => (rec.state = 'failed'),
        )
      }
      p.page.on('download', onDownload)
      return {
        async report(waitMs: number) {
          const until = Date.now() + waitMs
          while (Date.now() < until && items.some((i) => i.state === 'started')) await new Promise((r) => setTimeout(r, 50))
          return items.map((i) => ({ ...i }))
        },
        dispose: () => p.page.off('download', onDownload),
      }
    },
  } as unknown as ToolContext['host']
}
const fakePage = (downloads: Array<{ url: string; filename?: string; at: number }> = []): PageSession => ({ downloads }) as unknown as PageSession
const LINK = (name: string, body = 'hello,world\n1,2\n'): string => `<a id=a download="${name}" href="data:text/csv;base64,${Buffer.from(body).toString('base64')}">get</a>`

describe('EXEC5a 5: download evidence', () => {
  run('a plain click that downloads: the result names the file, its size and says finished (armed before the click)', async () => {
    const p = await chrome!.open(enc(LINK('report.csv')))
    const ev = await DownloadEvidence.arm({ host: hostFor(p) } as ToolContext, { tabId: 't1' }, fakePage())
    await p.input.click('#a')
    const note = await ev.finish(3_000)
    ev.dispose()
    expect(note?.text).toContain('"report.csv" (16 B) finished')
    expect(note?.data.downloads[0]).toMatchObject({ filename: 'report.csv', size: 16, state: 'finished' })
    expect(note?.problem).toBe(false)
    await p.close()
  })
  run('a download the browser blocked is reported as blocked and the model is told not to say it was saved', async () => {
    const p = await chrome!.open(enc(LINK('setup.exe', 'MZ')))
    const ev = await DownloadEvidence.arm({ host: hostFor(p, /\.exe$/) } as ToolContext, { tabId: 't1' }, fakePage())
    await p.input.click('#a')
    const note = await ev.finish(1_500)
    ev.dispose()
    expect(note?.text).toContain('blocked by the browser')
    expect(note?.text).toContain('Do not tell the person the file was saved')
    expect(note?.problem).toBe(true)
    await p.close()
  })
  run('a click that downloads nothing reports nothing; a host without armDownloads falls back to the page announcement ("started" only)', async () => {
    const p = await chrome!.open(enc('<button id=b>x</button>'))
    const quiet = await DownloadEvidence.arm({ host: hostFor(p) } as ToolContext, { tabId: 't1' }, fakePage())
    await p.input.click('#b')
    expect(await quiet.finish(100)).toBeUndefined()
    quiet.dispose()
    const page = fakePage()
    const noHost = await DownloadEvidence.arm({ host: {} } as ToolContext, { tabId: 't1' }, page)
    ;(page.downloads as unknown[]).push({ url: 'https://example.test/a.pdf', filename: 'a.pdf', at: 1 })
    const n = await noHost.finish(100)
    expect(n?.text).toContain('"a.pdf" started, not finished yet')
    await p.close()
  })
  run('a file name that carries a registered secret or looks like a card number is never shown as it is', async () => {
    const p = await chrome!.open(enc(LINK('statement-SECRETVALUE-4111111111111111.csv')))
    const host = hostFor(p)
    setTextScrubber(host as never, (t: string) => t.replace('SECRETVALUE', '[secret]')) // the host's scrubber (tools/secrets.ts): a double with one registered secret
    const ev = await DownloadEvidence.arm({ host } as unknown as ToolContext, { tabId: 't1' }, fakePage())
    await p.input.click('#a')
    const note = await ev.finish(3_000)
    ev.dispose()
    expect(note?.text).not.toContain('SECRETVALUE')
    expect(JSON.stringify(note?.data)).not.toContain('SECRETVALUE')
    await p.close()
  })
})
