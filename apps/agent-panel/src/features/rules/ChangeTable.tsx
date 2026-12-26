// SPDX-License-Identifier: AGPL-3.0-only
// The Before -> After of a rule-change card (R101 W-RULES C): what the person's own words ("only use wikipedia.org", "stop using amazon", "never buy over $50 on amazon.com") would change, as a small
// table. What goes away is struck through in the lighter ink, an arrow, what comes is in full ink; a row that lets Acira do more is in the caution ink. Presentation only: the engine made it
// (RuleChangeView), Apply still goes through card.apply and the same validation, and the card never says "added" or "saved" before it happened.
import type { Decision, RuleChangeView } from '@contracts'
import { useTr } from '../../ui/tr'
import { siteLabel } from './model'
import { decisionWord, RANK, rowName, sitesWords } from './planModel'

export interface ChangeLine {
  key: string
  /** What changes: a site, "Sites", or a kind of action with its scope first. */
  what: string
  before: string
  after: string
  /** The line lets Acira do more than before. */
  loosens: boolean
}

/** The lines of a change, in the person's language: the allow-list, the sites taken away, the rows that change. */
export function changeLines(change: RuleChangeView, t: ReturnType<typeof useTr>): ChangeLine[] {
  const lines: ChangeLine[] = []
  if (change.only) {
    const before = change.only.before
    lines.push({ key: 'only', what: t('rs.sites'), before: before && before.length > 0 ? t('rc.onlySites', { sites: sitesWords(before) }) : t('rc.anySite'), after: t('rc.onlySites', { sites: sitesWords(change.only.after) }), loosens: false })
  }
  for (const site of change.removeSites ?? []) lines.push({ key: `rm:${site}`, what: siteLabel(site) || site, before: t('rc.canUse'), after: t('rc.wontUse'), loosens: false })
  for (const r of change.rows) {
    const before = r.before === 'none' ? undefined : (r.before as Decision)
    lines.push({
      key: `${r.ruleId ?? r.actionClass}|${r.site ?? ''}`,
      what: rowName({ actionClass: r.actionClass, label: '', ...(r.site ? { site: r.site } : {}) }),
      before: before ? decisionWord(before) : t('rc.noRule'),
      after: decisionWord(r.after),
      loosens: before !== undefined ? RANK[r.after] < RANK[before] : r.after === 'allow',
    })
  }
  return lines
}

export function ChangeTable({ change }: { change: RuleChangeView }) {
  const t = useTr()
  const lines = changeLines(change, t)
  return (
    <div className="rc-table" role="table" aria-label={t('rc.title')} data-testid="change-table">
      <div className="rc-head" role="row">
        <span role="columnheader" className="rc-head__what" />
        <span role="columnheader" className="rc-head__before">{t('rc.before')}</span>
        <span role="columnheader" className="rc-head__arrow" aria-hidden="true" />
        <span role="columnheader" className="rc-head__after">{t('rc.after')}</span>
      </div>
      {lines.map((l) => (
        <div key={l.key} className="rc-row" role="row" data-loosens={l.loosens || undefined} data-testid="change-row">
          <span role="rowheader" className="rc-what">{l.what}</span>
          <s role="cell" className="rc-before">{l.before}</s>
          <span className="rc-arrow" aria-hidden="true">→</span>
          <span role="cell" className="rc-after">{l.after}</span>
        </div>
      ))}
    </div>
  )
}
