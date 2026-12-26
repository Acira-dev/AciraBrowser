// SPDX-License-Identifier: AGPL-3.0-only
// CUT2A: the cut-build stand-in of policy/download-decision.ts (scripts/guard-cut.mjs CUT_SWAPS). The browser's download event is synchronous (a shell contract), so the judge
// gives the STRICT answer at once: facts that cannot be read = ask; a dangerous type = the device floor Block; a Block of the run's policy stays a Block; everything else asks the
// person (never an allow). The facts (site, name, class of the file type) are ./policy/download-facts, re-exported unchanged.
import type { ActionFacts, PolicyInput, Verdict } from '../contracts'
import { baseName, downloadClassOfName, downloadFactsOf, type DownloadEventFacts, type DownloadJudgement } from './download-facts'

export * from './download-facts'

export function judgeDownload(evaluate: (input: PolicyInput) => Verdict, makeInput: (facts: ActionFacts) => PolicyInput, d: DownloadEventFacts): DownloadJudgement {
  const built = downloadFactsOf(d)
  if (!built) return { decision: 'ask', ruleIds: [], reasonTpl: 'why.default.file_download', cls: 'keep', site: '', fileName: baseName(d.fileName ?? '') }
  const cls = downloadClassOfName(built.fileName)
  let v: Verdict | undefined
  try {
    v = evaluate(makeInput(built.facts))
  } catch {
    v = undefined
  }
  const blocked = cls === 'dangerous' || v?.decision === 'block'
  return { decision: blocked ? 'block' : 'ask', ruleIds: v && v.decision !== 'allow' ? v.ruleIds : [], reasonTpl: v && v.decision !== 'allow' ? v.reasonTpl : 'why.default.file_download', cls, site: built.site, fileName: built.fileName }
}
