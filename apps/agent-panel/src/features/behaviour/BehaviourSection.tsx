// SPDX-License-Identifier: AGPL-3.0-only
// Settings > Acira > Behaviour (audit 99 SET-1, as amended by 26.6): how Acira behaves, one row each, in the browser's own settings rows (48px, the switch on the
// right, the menu as the browser's menu button, descriptions under the title). A row writes ONE key (keys.ts) and takes effect at once: the main process reads the
// stored value at each decision, the chrome follows the state main pushes, and every agent view follows the other views. The words are in
// @browser/features/acira-rows/behaviourRows.ts (shared with the Settings search).
import { Fragment } from 'react'
import { behaviourGroups, behaviourLinks, type BehaviourChoiceText, type BehaviourRowText } from '@browser/features/acira-rows/behaviourRows'
import { openSettings, showToast } from '../../state/app'
import { behaviourChoices, type BehaviourKey } from './keys'
import { setBehaviour, useBehaviour } from './useBehaviour'


import { tr } from '../../ui/tr'
const anchorOf = (key: string): string => `behaviour-row-${key}`
const same = (a: unknown, b: unknown): boolean => a === b

function SwitchRow({ row }: { row: BehaviourRowText }) {
  const on = useBehaviour(row.key) as boolean
  const gate = useBehaviour((row.needs ?? row.key) as BehaviourKey) as unknown
  const disabled = row.needs !== undefined && gate !== true
  return (
    <>
      <label className="ap-check" id={anchorOf(row.key)} data-key={row.key} data-testid={`behaviour-${row.key}`}>
        <input type="checkbox" role="switch" aria-label={row.title} aria-describedby={row.desc ? `${anchorOf(row.key)}-about` : undefined} checked={on} disabled={disabled} onChange={e => {
          const next = e.currentTarget.checked
          void setBehaviour(row.key, next as never)
          // taking away a door says which doors are left, and offers the way back (U1-15)
          if (!next && row.key === 'behaviour.showToolbarButton') showToast(tr("pn.behaviour.BehaviourSection.theAciraButtonIsHidden"), { label: tr("toast.undo"), run: () => void setBehaviour(row.key, true as never) })
        }} />
        {/* build 36: the explanation stands in the row, right under its own words, as on every browser page (it was a paragraph after the row: 17 px from its words, below the menu in a narrow window) */}
        <span>{row.title}{row.desc && <small id={`${anchorOf(row.key)}-about`} className="ap-rowabout">{row.desc}</small>}</span>
      </label>
      {!on && row.warnWhenOff && <p className="ap-muted" data-tone="warn" data-testid={`behaviour-warn-${row.key}`}>{row.warnWhenOff}</p>}
    </>
  )
}

function ChoiceRow({ row }: { row: BehaviourRowText }) {
  const value = useBehaviour(row.key) as unknown
  const gate = useBehaviour((row.needs ?? row.key) as BehaviourKey) as unknown
  const disabled = row.needs !== undefined && gate !== true
  // only the values the row offers AND the page lists (the layout row's third value is not built yet)
  const offered = behaviourChoices(row.key) as readonly unknown[]
  const choices = (row.choices ?? []).filter((c: BehaviourChoiceText) => offered.some(v => same(v, c.value)))
  const current = choices.find(c => same(c.value, value))
  const index = Math.max(0, choices.findIndex(c => same(c.value, value)))
  const desc = current?.desc ?? row.desc
  return (
    <>
      <label className="ap-field" id={anchorOf(row.key)} data-key={row.key} data-testid={`behaviour-${row.key}`}>
        <span>{row.title}{desc && <small id={`${anchorOf(row.key)}-about`} className="ap-rowabout">{desc}</small>}</span>
        <select className="ap-input" value={String(index)} disabled={disabled} aria-label={row.title} aria-describedby={desc ? `${anchorOf(row.key)}-about` : undefined} onChange={e => { const c = choices[Number(e.currentTarget.value)]; if (c) void setBehaviour(row.key, c.value as never) }}>
          {choices.map((c, i) => <option key={String(c.value)} value={String(i)}>{c.label}</option>)}
        </select>
      </label>
    </>
  )
}

export function BehaviourSection() {
  // a "Settings >" link or a search result that names a row is scrolled to by the page (settings/SettingsSheet.tsx), by the row's id
  // ONE flat list under the page (heading, rows, heading, rows): the browser's row hairlines and group heads are sibling rules of the page's own div
  return (
    <div className="ap-behaviour" data-testid="behaviour-section">
      {[...behaviourGroups().filter(g => !g.fine), ...behaviourGroups().filter(g => g.fine)].map((group, i, all) => (
        <Fragment key={group.id}>
          {group.fine && !all[i - 1]?.fine && <div className="ap-behaviour__fine" role="note" data-testid="behaviour-fine">{tr("pn.behaviour.BehaviourSection.fineTuningYouCanLeave")}</div>}
          <h3 data-group={group.id}>{group.title}</h3>
          {group.rows.map(row => row.kind === 'switch' ? <SwitchRow key={row.key} row={row} /> : <ChoiceRow key={row.key} row={row} />)}
        </Fragment>
      ))}
      <h3 data-group="more">{tr("pn.app.more")}</h3>
      {behaviourLinks().map(link => (
        <div key={link.page} className="ap-set-row" id={`behaviour-link-${link.page}`}>
          <span>
            <span className="ap-set-row__title">{link.title}</span>
            <span className="ap-set-row__desc">{link.desc}</span>
          </span>
          <button type="button" className="ap-btn acira-button ap-btn--sm" onClick={() => openSettings(link.page)}>{link.button}</button>
        </div>
      ))}
    </div>
  )
}
