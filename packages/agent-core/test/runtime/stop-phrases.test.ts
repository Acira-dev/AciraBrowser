// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest'
import { isStopPhrase } from '../../src/runtime/stop-phrases'

describe('exact stop phrases typed while a task works', () => {
  it('stop in the languages, with one polite word and plain punctuation', () => {
    for (const t of ['stop', 'Stop please', 'stop please.', 'Please stop!', 'cancel', 'abort', 'STOP', 'arrête', "Arrête, s'il te plaît", 'para por favor', 'bitte stopp', 'ferma', 'annulla per favore', 'pare', 'стоп', 'остановись пожалуйста', '停止', '请停止', 'やめて', '中止', '멈춰', 'توقف', 'रुको', 'dur', 'iptal lütfen']) {
      expect(isStopPhrase(t), t).toBe(true)
    }
  })
  it('anything longer or different is an ordinary message', () => {
    for (const t of ['stop the music on the page and read the price', 'please stop at the checkout page and do not pay', 'stopwatch', 'I do not want to stop', 'cancel my order #123', 'stop stop stop', 'no stop', '', 'a'.repeat(100), 'can you stop']) {
      expect(isStopPhrase(t), t).toBe(false)
    }
  })
})

// R101 RA-3: "stop please" typed in the composer WHILE a task runs stops that run at once (it is not queued as a message for the model)
import { afterEach } from 'vitest'
import { fakeAgentFactory, type Harness, makeHarness } from './helpers'

const hs: Harness[] = []
afterEach(async () => { for (const h of hs.splice(0)) await h.rt.dispose() })
it('a stop phrase sent mid-run stops the run within a moment and is not queued', async () => {
  const h = makeHarness({ agent: fakeAgentFactory((opts) => new Promise<void>((resolve) => { opts.signal?.addEventListener('abort', () => resolve(), { once: true }) })) })
  hs.push(h)
  const { runId } = await h.rt.send({ chatId: 'c-stop', text: 'read the long page slowly' })
  await h.waitFor(() => h.runObj(runId).state === 'running')
  const t0 = Date.now()
  const r = await h.rt.send({ chatId: 'c-stop', text: 'stop please' })
  expect(r.queued).toBe(false)
  await h.waitFor(() => h.runObj(runId).state === 'stopped', 3000)
  expect(Date.now() - t0).toBeLessThan(3000)
  expect(h.runObj(runId).queue).toHaveLength(0)
})
