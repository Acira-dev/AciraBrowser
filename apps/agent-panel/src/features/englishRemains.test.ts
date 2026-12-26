// @vitest-environment node
// SPDX-License-Identifier: AGPL-3.0-only
// DSNB8 P3 (the team, from a German capture: "Blocked", "1 helper needs you to type the card details itself", "angewendet for bluebottle.com"): English left inside other languages.
// noLiterals.test.ts holds the user-visible literals the browser's scanner can see (JSX text, props). This holds what it cannot: (1) a catalogue message that is the English text in another
// language, (2) the sentences the panel composes from pieces, in every language, and (3) English fragments glued into template literals (a ratchet: the count per file may only go down;
// a new one fails, with the file named; the list is the work list for the rest).
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'

const here = path.dirname(fileURLToPath(import.meta.url))
const browser = path.resolve(here, '../../../..')
const LANGS = ['de', 'fr', 'es', 'it', 'pt-BR', 'ru', 'tr', 'ja', 'ko', 'zh-CN', 'ar', 'hi'] as const
const catalog = (lang: string): Record<string, string> => JSON.parse(readFileSync(path.join(browser, 'src/i18n', `${lang}.json`), 'utf8')) as Record<string, string>

/** Product, program and file names that are the same in every language (two or more words, letters only). */
const SAME_IN_EVERY_LANGUAGE = [
  /^pn\.import\.model\./, /^pn\.model\.CodingAgents\./, /^pn\.agents\.AgentsSection\.(rooCode|vsCodeInsiders|claudeDesktop)$/, /^pn\.replay\.PrivacySection\.mybankExampleClinicExample$/,
  /^pn\.websearch\.SearchSettings\.braveSearch$/, /^pn\.shortcuts\.escEsc$/, /^pn\.about\.aciraAgentic$/, /^pn\.model\.ModelChip\.aciraAuto$/, /^pn\.model\.modelChoice\.aciraAi$/, /^pn\.skills\.GithubPack\.agentSkillSkillMd$/,
]

describe('no catalogue message of the agent is English in another language', () => {
  it('every panel message of two or more words differs from the English one in all 12 other languages (except product and file names)', () => {
    const en = catalog('en')
    const keys = Object.keys(en).filter((k) => /^(pn|ap|setup\.ai|al|bt)\./.test(k) && /[A-Za-z]{3,}\s+[A-Za-z]{2,}/.test(en[k]!) && !SAME_IN_EVERY_LANGUAGE.some((re) => re.test(k)))
    expect(keys.length).toBeGreaterThan(3000)
    const same: string[] = []
    for (const lang of LANGS) { const c = catalog(lang); for (const k of keys) if (c[k] === en[k]) same.push(`${lang} ${k}`) }
    expect(same).toEqual([])
  })
})

describe('the sentences the panel composes are in the person’s language', () => {
  afterEach(async () => { await (await import('@browser/i18n')).setLocale('en') })
  it('helper hand-over, header state, step details, replay suffixes, activity filters and "for <sites>" are not English in any other language', async () => {
    const { setLocale } = await import('@browser/i18n')
    const { blockedHelpersText } = await import('../approvals/HelpersBlocked')
    const { tr } = await import('../ui/tr')
    const compose = (): Record<string, string> => ({
      one: blockedHelpersText(1, ['payment_entry']), many: blockedHelpersText(3, ['purchase']), generic: blockedHelpersText(2, ['purchase', 'delete']),
      needs: tr('pn.app.liveNeedsYou', { count: 2 }), running: tr('pn.app.liveRunning', { count: 2 }),
      rules: tr('pn.run.stepDetails.rules', { ids: 'r1' }), done: tr('pn.run.stepDetails.done'), notSent: tr('pn.run.stepDetails.notSent'), unconfirmed: tr('pn.run.stepDetails.unconfirmed'),
      denied: tr('pn.replay.ReplayView.suffixDenied'), blocked: tr('pn.replay.ReplayView.suffixBlocked'), forSites: tr('pn.permissions.PermissionCard.forSites', { sites: 'a.example' }),
      verdictBlocked: tr('al.d.blocked'), verdictDenied: tr('pn.run.labels.denied'), steps: tr('bt.steps'), notices: tr('pn.run.activity.filterNotices'),
    })
    await setLocale('en')
    const english = compose()
    expect(english.one).toBe('1 helper needs you to type the card details itself.')
    expect(english.many).toBe('3 helpers need you to place the order themselves.')
    expect(english.generic).toBe('2 helpers need you to do it themselves.')
    for (const lang of LANGS) {
      await setLocale(lang)
      const now = compose()
      for (const [name, text] of Object.entries(now)) expect(text, `${lang} ${name}`).not.toBe(english[name])
    }
  })
})

/** English fragments inside template literals: `${x} is disconnected`, `${n} of address`, ` on ${site}`. */
function fragments(dir: string): Record<string, number> {
  const out: Record<string, number> = {}
  const WORD = '(?:on|for|in|of|to|from|and|is|are|was|were|your|you|the|no longer|with|that|has|have)'
  const RE = new RegExp('`[^`]*(?:\\$\\{[^}]*\\}\\s+' + WORD + '\\s|\\s' + WORD + '\\s+\\$\\{|\\b' + WORD + '\\s+[a-z]+\\s+[a-z]+)[^`]*`', 'i')
  const walk = (d: string): void => {
    for (const f of readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, f.name)
      if (f.isDirectory()) { if (f.name !== 'dev') walk(p); continue }
      if (!/\.tsx?$/.test(f.name) || /\.(test|d)\.tsx?$|mock\.ts$/.test(f.name)) continue
      let n = 0
      for (const ln of readFileSync(p, 'utf8').replace(/\r\n/g, '\n').split('\n')) {
        if (/^\s*(\/\/|\*|\/\*)/.test(ln) || /console\.|throw new|i18n-ignore|className=|data-|testid|import |aria-live|\.test\(|new RegExp|querySelector|\bkey=|style=/.test(ln)) continue
        for (const m of ln.matchAll(/`([^`]*)`/g)) if (RE.test(m[0]) && /[A-Za-z]{3,} [A-Za-z]{2,}/.test(m[1]!.replace(/\$\{[^}]*\}/g, ''))) n++
      }
      if (n) out[path.relative(path.join(here, '..'), p).split(path.sep).join('/')] = n
    }
  }
  walk(dir)
  return out
}
/** What exists today (the work list). A count may go down, never up; a file not listed may not get one. */
const BASELINE: Record<string, number> = {
  "approvals/ApprovalCard.tsx": 2,
  "approvals/templates.ts": 2,
  "chats/imported.tsx": 1,
  "features/accounts/AccountForms.tsx": 1,
  "features/accounts/GrantsList.tsx": 1,
  "features/accounts/ProfileRules.tsx": 1,
  "features/agents/AgentsSection.tsx": 1,
  "features/connectors/ConnectorsSection.tsx": 2,
  "features/import/ImportWizard.tsx": 1,
  "features/integrations/PlatformsGroup.tsx": 1,
  "features/leaves/model.ts": 3,
  "features/model/connectHost.tsx": 1,
  "features/rules/RuleRow.tsx": 1,
  "features/rules/RulesSettings.tsx": 1,
  "features/rules/model.ts": 1,
  "features/skills/SaveAsSkill.tsx": 2,
  "features/vault/BridgesSection.tsx": 2,
  "features/vault/model.ts": 1,
  "run/RunBlock.tsx": 1,
  "run/WorkLog.tsx": 1,
  "run/batch.tsx": 1,
  "run/format.ts": 1,
  "state/finished.ts": 3,
}

describe('English fragments in template literals (ratchet)', () => {
  it('no file has more of them than the work list says, and no new file has one', () => {
    const now = fragments(path.join(here, '..'))
    const worse = Object.entries(now).filter(([file, n]) => n > (BASELINE[file] ?? 0)).map(([file, n]) => `${file}: ${n} > ${BASELINE[file] ?? 0}`)
    expect(worse).toEqual([])
  })
})
