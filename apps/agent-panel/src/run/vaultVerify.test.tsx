// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// VAULT1 (C): while a saved-login fill waits for the operating-system check (Windows Hello ...), the run's live line says so in the person's language, and the line is gone when the wait ends.
// The wait is told once, there: it has no row in the work log and none in Activity, and an unanswered / cancelled check is worded on the step itself (the core's say ids).
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { ProfileRef, RunEvent, StepEvent } from '@contracts'
import { VERIFY_SAY_EN, verifyFailureEnglish, verifyFailureSay } from '../../../../packages/agent-core/src/vault/verify-say'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { ingestEvents, resetRunsForTests, runsStore } from '../state/runs'
import { appStore } from '../state/app'
import { buildActivity } from './activity'
import { WorkLog, waitingForOsCheck } from './WorkLog'
import { sayText } from '../ui/tr'

const HOME: ProfileRef = { profileId: 'p1', label: 'A', name: 'Personal', home: true }
const b = (seq: number) => ({ runId: 'r1', chatId: 'c1', seq, at: 1000 + seq * 1000 })
const step = (seq: number, over: Partial<StepEvent>): RunEvent => ({ ...b(seq), type: 'step', step: { workerId: 'w0', tool: 't', kind: 'navigate', profile: HOME, summary: 's', delivery: 'done', ...over } }) as RunEvent
const verify = (seq: number, state: 'start' | 'end', verifier = 'windows'): RunEvent => ({ ...b(seq), type: 'notice', level: 'info', tpl: 'notice.vault_verify', values: { state, verifier } }) as RunEvent
const WAITING = 'Waiting for Windows Hello. Confirm the prompt on your computer to fill your saved login.'

// RULED 14 Dec 2026 (founder: too much jargon, fold it): a live run's steps are folded by default; this file reads the rows of the person who chose "Expanded"
beforeEach(() => { resetRunsForTests(); setRegistryForTests(buildRegistry({})); appStore.set(s => ({ ...s, settings: { ...s.settings, 'behaviour.stepsExpanded': 'expanded' } })) })
afterEach(() => setRegistryForTests(undefined))

function load(events: RunEvent[]) {
  ingestEvents(events)
  return runsStore.get().runs.r1!
}
const running = (): RunEvent => ({ ...b(1), type: 'run.state', state: 'running' }) as RunEvent

describe('VAULT1: the wait for the operating-system check is on the live line', () => {
  it('says it while the check is pending, and the line is gone when the wait ends', () => {
    const waiting = load([running(), step(2, { summary: 'Read the page', kind: 'read' }), verify(3, 'start')])
    expect(waitingForOsCheck(waiting)).toBe(WAITING)
    const first = render(<WorkLog run={waiting} />)
    expect(first.container.querySelector('[data-testid="live-line"]')!.textContent).toContain(WAITING)
    first.unmount()

    resetRunsForTests()
    const answered = load([running(), step(2, { summary: 'Read the page', kind: 'read' }), verify(3, 'start'), verify(4, 'end')])
    expect(waitingForOsCheck(answered)).toBe('')
    const second = render(<WorkLog run={answered} />)
    expect(second.container.querySelector('[data-testid="live-line"]')!.textContent).not.toContain('Waiting for')
  })

  it('names the check that is really up (Mac, or the system password), in the same words the step line uses', () => {
    expect(waitingForOsCheck(load([running(), verify(2, 'start', 'mac')]))).toBe('Waiting for Touch ID or your Mac password. Confirm the prompt on your computer to fill your saved login.')
    resetRunsForTests()
    expect(waitingForOsCheck(load([running(), verify(2, 'start', 'system')]))).toBe('Waiting for your system password. Confirm the prompt on your computer to fill your saved login.')
  })

  it('only the newest wait counts: a second fill that starts after an ended one is waiting again', () => {
    const run = load([running(), verify(2, 'start'), verify(3, 'end'), step(4, { summary: 'Typed the username', kind: 'type' }), verify(5, 'start')])
    expect(waitingForOsCheck(run)).toBe(WAITING)
  })

  it('has no row in the work log and none in Activity (the live line is its only place)', () => {
    const run = load([running(), step(2, { summary: 'Read the page', kind: 'read' }), verify(3, 'start'), verify(4, 'end')])
    const { container } = render(<WorkLog run={run} />)
    expect([...container.querySelectorAll('li.ap-step')]).toHaveLength(1)
    expect(container.textContent).not.toContain('note about')
    expect(buildActivity(run).filter((r) => r.kind === 'notice')).toEqual([])
  })
})

describe('VAULT1: an unanswered or cancelled check is worded on the step itself', () => {
  it('reads in the core sentence for each, from the fixed say ids', () => {
    expect(sayText(verifyFailureSay('timeout', 'windows'), 'fallback')).toBe('Windows Hello was not answered in time. Nothing was filled.')
    expect(sayText(verifyFailureSay('cancelled', 'windows'), 'fallback')).toBe('You canceled Windows Hello. Nothing was filled.')
    expect(sayText(verifyFailureSay('timeout', 'system'), 'fallback')).toBe('Your system password was not answered in time. Nothing was filled.')
    expect(sayText(verifyFailureSay('cancelled', 'system'), 'fallback')).toBe('You canceled your system password. Nothing was filled.')
    expect(sayText(verifyFailureSay('timeout', 'mac'), 'fallback')).toBe('Touch ID or your Mac password was not answered in time. Nothing was filled.')
  })

  it("the core's English beside each id is the English of the catalogue, and the same step line is written for the stored history", () => {
    for (const kind of ['timeout', 'cancelled'] as const) for (const who of ['windows', 'mac', 'system'] as const) {
      const line = verifyFailureSay(kind, who)
      expect(verifyFailureEnglish(line)).toBe(sayText(line, 'fallback'))
    }
    expect(verifyFailureEnglish({ id: 'say.step.out.denied' })).toBe('') // not one of these: the core's own table answers for it
  })
})

// say.ts is part of the server's decision bundle, so these six sentences live in vault/verify-say.ts and are guarded here (sayGuard.test.ts reads SAY_EN only)
describe('VAULT1: the vault-local sentences and the waiting line are in all 13 catalogues, with the same parameters, in the person\'s language', () => {
  const browser = path.resolve(__dirname, '../../../..')
  const LANGS = ['en', 'de', 'fr', 'es', 'it', 'pt-BR', 'ru', 'tr', 'ja', 'ko', 'zh-CN', 'ar', 'hi'] as const
  const catalog = (lang: string): Record<string, string> => JSON.parse(readFileSync(path.join(browser, 'src/i18n', `${lang}.json`), 'utf8')) as Record<string, string>
  const params = (text: string): string => [...new Set([...text.matchAll(/\{(\w+)(?:,|\})/g)].map((m) => m[1]))].sort().join(',')
  const catalogs = Object.fromEntries(LANGS.map((l) => [l, catalog(l)]))
  const WAIT = 'pn.run.WorkLog.waitingForOsCheck'

  it('has every id in every language with the same parameters; English is exactly the core text', () => {
    const missing: string[] = []
    const ours: Array<[string, string]> = [...Object.entries(VERIFY_SAY_EN), [WAIT, WAITING.replace('Windows Hello', '{verifier}')]]
    for (const lang of LANGS) for (const [id, text] of ours) {
      const own = catalogs[lang]![id]
      if (!own || !own.trim()) missing.push(`${lang} ${id}`)
      else if (params(own) !== params(text)) missing.push(`${lang} ${id}: parameters ${params(own)} != ${params(text)}`)
    }
    expect(missing).toEqual([])
    for (const [id, text] of ours) expect(catalogs.en![id], id).toBe(text)
  })

  it('keeps no other language on the English sentence (the product names stay)', () => {
    const same: string[] = []
    for (const lang of LANGS) {
      if (lang === 'en') continue
      for (const id of [...Object.keys(VERIFY_SAY_EN), WAIT]) {
        if (id === 'say.verifier.windows') continue // a product name
        if (catalogs[lang]![id] === catalogs.en![id]) same.push(`${lang} ${id}`)
      }
    }
    expect(same).toEqual([])
  })
})
