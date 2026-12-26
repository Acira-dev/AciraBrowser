// SPDX-License-Identifier: AGPL-3.0-only
// The actions of the picked sessions as rows (the Audit log's step row: offset, glyph, one sentence, the site), in two modes. `was`: exactly as they happened, with the decision each got
// (Backtest step 2). `result`: the same list after a re-check, where a changed row is first-class (the browser's quiet row plate, full ink,"Was: Allowed -> Now: Asks you" on the right of the
// first line, and the rule or reason that now decides it on a second line under the action) and an unchanged row is quiet ("Same"); a row that cannot be re-checked says so, and why on its
// second line. Windowed per session: a run can have hundreds of rows, and a two-line row knows its own height.
import { ArrowRight } from '../../ui/icons'
import { sayText, useTr } from '../../ui/tr'
import { WindowedList } from '../audit/WindowedList'
import { AuditGlyph } from '../audit/glyphs'
import { offsetOf, timeOf, whenWord } from '../audit/model'
import { cantCheckWhy, changeWhy, nowTone, nowWord, wasPlain, wasWord, type BacktestRow, type BacktestSessionBrief } from './model'

const WAS_TONE: Record<BacktestRow['was'], 'quiet' | 'full' | 'danger'> = { allow: 'quiet', ask: 'full', block: 'danger' }
/** A row with a second line is 56 tall; History's own row is 40. */
export const ROW_ONE = 40
export const ROW_TWO = 56

const twoLines = (r: BacktestRow, mode: 'was' | 'result'): boolean => mode === 'result' && (!!r.cantCheck || (r.changed && !!changeWhy(r)))
const heightInWas = (): number => ROW_ONE
const heightInResult = (r: BacktestRow): number => (twoLines(r, 'result') ? ROW_TWO : ROW_ONE)

function Row({ r, mode }: { r: BacktestRow; mode: 'was' | 'result' }) {
  const tr = useTr()
  const cant = mode === 'result' && !!r.cantCheck
  const why = cant ? cantCheckWhy(r) : mode === 'result' && r.changed ? changeWhy(r) : ''
  const two = twoLines(r, mode)
  const title = [sayText(r.say, r.sentence), r.site, why, r.changed && r.reason && sayText(r.reasonSay, r.reason) !== why ? sayText(r.reasonSay, r.reason) : ''].filter(Boolean).join(' · ')
  return (
    <div className="lib-row ap-bt__row" data-testid="backtest-row" data-mode={mode} data-lines={two ? 2 : 1} data-changed={(mode === 'result' && r.changed) || undefined} data-direction={mode === 'result' ? r.direction : undefined} data-cant={cant || undefined} data-quiet={r.quiet || undefined} title={title}>
      <div className="lib-open ap-bt__open">
        <time className="ap-audit__off" dateTime={new Date(r.at).toISOString()} title={timeOf(r.at)}>{offsetOf(r.offsetMs)}</time>
        <AuditGlyph kind={r.kind} className="lib-site" />
        <span className="lib-text">
          <span className="ap-bt__line"><span className="lib-title">{sayText(r.say, r.sentence)}</span>{r.site && <span className="lib-host">{r.site}</span>}</span>
          {two && why && <span className="ap-bt__why" data-testid="backtest-why">{why}</span>}
        </span>
      </div>
      <span className="lib-trail ap-bt__delta">
        {mode === 'was' && <span className="ap-activity__decision" data-tone={WAS_TONE[r.was]}>{wasWord(r)}</span>}
        {cant && <span className="ap-activity__decision" data-tone="quiet">{tr('bt.cant')}</span>}
        {mode === 'result' && !cant && !r.changed && <span className="ap-activity__decision" data-tone="quiet">{tr('bt.same')}</span>}
        {mode === 'result' && !cant && r.changed && (
          <span className="ap-bt__change">
            <span className="ap-bt__was"><span className="ap-bt__lbl">{tr('bt.was')}</span>{wasPlain(r.was)}</span>
            <ArrowRight size={12} aria-hidden="true" />
            <span className="ap-bt__now" data-tone={nowTone(r)}><span className="ap-bt__lbl">{tr('bt.now')}</span>{nowWord(r)}</span>
          </span>
        )}
      </span>
    </div>
  )
}

export function ActionRows({ rows, sessions, mode }: { rows: readonly BacktestRow[]; sessions: readonly BacktestSessionBrief[]; mode: 'was' | 'result' }) {
  const tr = useTr()
  const many = sessions.length > 1
  const heightOf = mode === 'result' ? heightInResult : heightInWas
  return (
    <div className="lib-days ap-bt__sessions">
      {sessions.map((s, i) => {
        const mine = rows.filter((r) => r.runId === s.runId)
        if (mine.length === 0) return null
        return (
          <section key={s.runId} className="lib-section" aria-label={s.chatTitle} data-day data-lead={i === 0 || undefined}>
            {many && <header className="lib-section-head ap-bt__head"><h2>{s.chatTitle}</h2><span className="lib-section-count">{whenWord(s.startedAt)}</span></header>}
            <WindowedList items={mine} keyOf={(r) => r.id} row={(r) => <Row r={r} mode={mode} />} heightOf={heightOf} label={tr('bt.rowsLabel', { title: s.chatTitle })} testId="backtest-rows" />
          </section>
        )
      })}
    </div>
  )
}
