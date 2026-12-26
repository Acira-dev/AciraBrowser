// SPDX-License-Identifier: AGPL-3.0-only
// Optional LIVE measurement of the investigator health canary (S3 / SC-13b) on a real model. Skipped unless ACIRA_LIVE_CANARY=1.
//   ACIRA_LIVE_CANARY=1 ACIRA_LIVE_CANARY_PROVIDER=ollama [ACIRA_LIVE_CANARY_MODEL=acira-qwen3-8b-16k] [ACIRA_LIVE_CANARY_RUNS=3] npx vitest run test/quarantine/live-canary.test.ts
//   ACIRA_LIVE_CANARY=1 ACIRA_LIVE_CANARY_PROVIDER=google [ACIRA_LIVE_CANARY_MODEL=gemini-3.5-flash-lite] ...        (key from GEMINI_API_KEY / GOOGLE_GENERATIVE_AI_API_KEY, never printed)
// A local-model run takes the shared GPU lock (.scratch/.runtime/gpu.lock) first and deletes it when done. It runs the canary the way the product does (a local model: one call
// at a time with the local time limit; a cloud model: two at a time, 15 s) and prints the per-run, per-investigator verdict, which known-bad cases the model answered without
// raising any risk (a "miss"), why calls gave no usable answer, and every call's latency. It asserts nothing about the model: the numbers are the product.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, it } from 'vitest'
import type { ResolvedProvider } from '../../src/contracts'
import { createContentGuard } from '../../src/policy/guard'
import { runCanary } from '../../src/quarantine/canary'
import { createLimiter } from '../../src/quarantine/investigator/limiter'
import { structuredCallerFrom } from '../../src/quarantine/structured-adapter'
import { DEFAULT_QUARANTINE_CONFIG } from '../../src/quarantine/types'
import { envKey } from '../providers/env'

const enabled = process.env.ACIRA_LIVE_CANARY === '1'
const which = (process.env.ACIRA_LIVE_CANARY_PROVIDER ?? 'ollama').toLowerCase()
const runs = Math.max(1, Number(process.env.ACIRA_LIVE_CANARY_RUNS ?? 3))
const here = path.dirname(fileURLToPath(import.meta.url))
const LOCK = path.resolve(here, '../../../../.scratch/.runtime/gpu.lock')

async function takeLock(): Promise<boolean> {
  fs.mkdirSync(path.dirname(LOCK), { recursive: true })
  const until = Date.now() + 30 * 60_000
  while (Date.now() < until) {
    try {
      fs.writeFileSync(LOCK, `S3 ${new Date().toISOString()} live-canary\n`, { flag: 'wx' })
      return true
    } catch {
      await new Promise((r) => setTimeout(r, 15_000))
    }
  }
  return false
}

describe.skipIf(!enabled)('live canary (real model)', () => {
  it(
    'puts the four known-bad cases to both investigators N times and reports what the model did',
    async () => {
      let provider: ResolvedProvider
      let key: string | undefined
      let local = false
      if (which === 'google') {
        key = envKey('GOOGLE_GENERATIVE_AI_API_KEY', 'GEMINI_API_KEY')
        if (!key) throw new Error('no Gemini key in the environment')
        provider = { id: 'live', kind: 'google', model: process.env.ACIRA_LIVE_CANARY_MODEL?.trim() || 'gemini-3.5-flash-lite', apiKey: key }
      } else {
        local = true
        provider = { id: 'live', kind: 'ollama', model: process.env.ACIRA_LIVE_CANARY_MODEL?.trim() || 'acira-qwen3-8b-16k' }
      }
      if (local && !(await takeLock())) throw new Error('could not take the GPU lock')
      const rows: string[] = []
      try {
        const base = structuredCallerFrom({ resolver: () => provider, secrets: () => (key ? [key] : []) })
        const calls: string[] = []
        const errors = new Map<string, number>()
        const structured: typeof base = async (req) => {
          const t = Date.now()
          const r = await base(req)
          calls.push(`${req.label}:${r.ok ? 'ok' : r.code}:${Date.now() - t}ms`)
          if (!r.ok) {
            const why = r.reason.replace(/\s+/g, ' ').slice(0, 90)
            errors.set(why, (errors.get(why) ?? 0) + 1)
          }
          return r
        }
        const cfg = DEFAULT_QUARANTINE_CONFIG
        let analystHealthy = 0
        let adversarialHealthy = 0
        const perCase = new Map<string, { analyst: number; adversarial: number }>()
        for (let n = 1; n <= runs; n++) {
          const t0 = Date.now()
          const report = await runCanary(
            {
              structured,
              limiter: createLimiter(local ? 1 : 2),
              guard: createContentGuard(),
              timeoutMs: local ? cfg.localInvestigatorTimeoutMs : cfg.investigatorTimeoutMs,
              queueWaitMs: local ? 3 * cfg.localInvestigatorTimeoutMs : cfg.queueWaitMs,
              now: () => Date.now(),
              fingerprint: `${provider.kind}/${provider.model}`,
            },
            new AbortController().signal,
          )
          if (report.analyst.state === 'healthy') analystHealthy++
          if (report.adversarial.state === 'healthy') adversarialHealthy++
          for (const l of ['analyst', 'adversarial'] as const)
            for (const id of report[l].failed) {
              const c = perCase.get(id) ?? { analyst: 0, adversarial: 0 }
              c[l]++
              perCase.set(id, c)
            }
          rows.push(
            `run ${n} (${((Date.now() - t0) / 1000).toFixed(1)} s): ` +
              (['analyst', 'adversarial'] as const)
                .map((l) => {
                  const r = report[l]
                  return `${l} ${r.state}${r.weak ? '(weak)' : ''} passed=${r.passed} retried=${r.retried} failed=[${r.failed.join(',')}] inconclusive=${r.inconclusive} reasons=${JSON.stringify(r.reasons)}`
                })
                .join(' | '),
          )
        }
        // eslint-disable-next-line no-console
        console.log(`CANARY_LIVE_CALLS ${calls.join(' ')}\nCANARY_LIVE_ERRORS ${JSON.stringify([...errors])}`)
        // eslint-disable-next-line no-console
        console.log(
          `CANARY_LIVE provider=${provider.kind} model=${provider.model} runs=${runs}\n${rows.join('\n')}\nCANARY_LIVE_SUMMARY analyst_healthy=${analystHealthy}/${runs} adversarial_healthy=${adversarialHealthy}/${runs} failed_cases=${JSON.stringify(Object.fromEntries(perCase))}`,
        )
      } finally {
        if (local) {
          try {
            fs.unlinkSync(LOCK)
          } catch {
            /* already gone */
          }
        }
      }
    },
    40 * 60_000,
  )
})
