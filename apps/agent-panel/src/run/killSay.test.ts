// SPDX-License-Identifier: AGPL-3.0-only
// SEC-R109: the sentence of a hosted coding agent whose process tree Windows did not confirm closed lives in packages/agent-core/src/acp/kill-say.ts, NOT in say.ts: say.ts is part of the decision
// bundle the server runs (services/acira-guard dist/decision-core.mjs), and this is the device's own wording of a device-only event (the same rule as vault/verify-say.ts, guarded in
// vaultVerify.test.tsx). sayGuard.test.ts reads SAY_EN only, so this file guards the table: every id in all 13 catalogues with the same parameters, English exactly the core text, and the ids of the
// device-local tables never in say.ts (a device-only id added to say.ts changes the server bundle without a server reason).
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { KILL_SAY_EN, KILL_LEFTOVER_TPL, KILL_NOTICE_TPL, killNoticeEnglish, killNoticeSay, leftoverNoticeSay } from '../../../../packages/agent-core/src/acp/kill-say'
import { VERIFY_SAY_EN } from '../../../../packages/agent-core/src/vault/verify-say'
import { SAY_EN, sayEnglish } from '../../../../packages/agent-core/src/say'

const browser = path.resolve(__dirname, '../../../..')
const LANGS = ['en', 'de', 'fr', 'es', 'it', 'pt-BR', 'ru', 'tr', 'ja', 'ko', 'zh-CN', 'ar', 'hi'] as const
const catalogs = Object.fromEntries(LANGS.map((l) => [l, JSON.parse(readFileSync(path.join(browser, 'src/i18n', `${l}.json`), 'utf8')) as Record<string, string>]))
const params = (text: string): string => [...new Set([...text.matchAll(/\{(\w+)(?:,|\})/g)].map((m) => m[1]))].sort().join(',')

describe('SEC-R109: the tree-kill sentence is device-local, in all 13 catalogues', () => {
  it('has every id in every language with the same parameters; English is exactly the core text', () => {
    const missing: string[] = []
    for (const lang of LANGS) for (const [id, text] of Object.entries(KILL_SAY_EN)) {
      const own = catalogs[lang]![id]
      if (!own || !own.trim()) missing.push(`${lang} ${id}`)
      else if (params(own) !== params(text)) missing.push(`${lang} ${id}: parameters ${params(own)} != ${params(text)}`)
    }
    expect(missing).toEqual([])
    for (const [id, text] of Object.entries(KILL_SAY_EN)) expect(catalogs.en![id], id).toBe(text)
  })

  it('keeps no other language on the English sentence', () => {
    const same: string[] = []
    for (const lang of LANGS) if (lang !== 'en') for (const id of Object.keys(KILL_SAY_EN)) if (catalogs[lang]![id] === catalogs.en![id]) same.push(`${lang} ${id}`)
    expect(same).toEqual([])
  })

  it('the notice is worded from the id and the agent name, and an id that is not this one says nothing', () => {
    expect(KILL_NOTICE_TPL).toBe('notice.agent_tree_kill')
    expect(killNoticeEnglish(killNoticeSay('Codex CLI'))).toBe('Acira stopped Codex CLI, but Windows did not confirm that all of its programs closed')
    expect(killNoticeEnglish({ id: 'say.notice.run_failed' })).toBe('')
  })

  it('SEC-R110: the leftover sentence is worded from the id and the agent name, in the work log and in the Audit', () => {
    expect(KILL_LEFTOVER_TPL).toBe('notice.agent_leftover_ended')
    expect(killNoticeEnglish(leftoverNoticeSay('Codex CLI'))).toBe('A program that Codex CLI had started was still running after it stopped, so Acira ended it')
    const work = readFileSync(path.join(__dirname, 'WorkLog.tsx'), 'utf8')
    expect(work).toContain("'notice.agent_leftover_ended'")
    expect(work).toContain("'say.notice.agent_leftover_ended'")
  })

  it('the work log words the notice (the id is in the panel map) and the person sees the full sentence key', () => {
    const work = readFileSync(path.join(__dirname, 'WorkLog.tsx'), 'utf8')
    expect(work).toContain("'notice.agent_tree_kill'")
    expect(work).toContain('pn.run.WorkLog.agentProcessesNotConfirmedClosed')
    for (const lang of LANGS) expect(catalogs[lang]!['pn.run.WorkLog.agentProcessesNotConfirmedClosed'], lang).toBeTruthy()
  })
})

describe('SEC-R109: say.ts (the decision bundle) never gains an id that only device code uses', () => {
  it('no id of the device-local tables (acp/kill-say.ts, vault/verify-say.ts) is in say.ts', () => {
    const local = [...Object.keys(KILL_SAY_EN), ...Object.keys(VERIFY_SAY_EN)]
    const inSay = local.filter((id) => (SAY_EN as Record<string, string>)[id] !== undefined)
    expect(inSay).toEqual([])
    for (const id of local) expect(sayEnglish({ id } as never), id).toBe('')
  })
})
