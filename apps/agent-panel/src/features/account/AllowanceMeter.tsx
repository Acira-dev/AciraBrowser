// SPDX-License-Identifier: AGPL-3.0-only
// CREDITUI1: the monthly allowance counted in CREDITS, as one thin progress line in the panel's own meter look ("3,200 of 10,000 credits used · resets 1 Jan"), the calm states (plenty, low, none left), the one
// quiet sentence about credits held for running tasks, and the explainer one tap away (what costs what). Every figure is the server's (`guardCredits`); an older server sends none and the tasks meter shows instead.
import { useLayoutEffect, useRef, useState } from 'react'
import { easeInLines, slideSection } from '../../ui/motion/b-lines'
import { useZoomPresence } from '../../ui/motion/b-zoom'
import { creditsView, formatCount, oneStop, type AccountSnapshot, type CreditsMeterView } from './model'
import { ChevronRight } from '@/ui/icons'
import { accountGateStore } from './gate'
import { useStore } from '../../state/store'
import { tr } from '../../ui/tr'
import { springBarStyle } from '../../ui/motion/c-bar'
import { withRoll } from '../../ui/motion/c-Roll'
import './account.css'

/** What costs what, in plain words. The numbers are the server's weights; without them the same list is shown without figures. */
export function CreditsExplainer({ weights }: { weights?: CreditsMeterView['weights'] }) {
  const [open, setOpen] = useState(false)
  // MOTION-B3 row 17: the list slides open on the browser's panel.expand and its lines ease in one after another; closing is 0.7x. `open` (and aria-expanded) change AT the click: the list is in the page at once
  const { mounted, closing } = useZoomPresence(open, false)
  const list = useRef<HTMLDListElement>(null)
  useLayoutEffect(() => { if (open) { slideSection(list.current, 'open'); easeInLines(list.current) } }, [open])
  useLayoutEffect(() => { if (closing) { list.current?.setAttribute('inert', ''); slideSection(list.current, 'close') } }, [closing])
  const rows: Array<[string, number | undefined, string]> = [
    [tr('pn.credits.kind.look'), weights?.look, 'look'],
    [tr('pn.credits.kind.change'), weights?.change, 'change'],
    [tr('pn.credits.kind.commit'), weights?.commit, 'commit'],
    [tr('pn.credits.kind.start'), weights?.start, 'start'],
  ]
  return (
    <div className="ap-acc-explain">
      <button type="button" className="ap-link-btn ap-acc-explain__toggle" aria-expanded={open} onClick={() => setOpen(o => !o)} data-testid="credits-explain-toggle"><ChevronRight size={12} className="ap-act__chev" aria-hidden="true" /><span>{tr('pn.credits.explain')}</span></button>
      {mounted && (
        <dl ref={list} className="ap-acc-explain__list" data-testid="credits-explain" data-closing={closing || undefined}>
          {rows.map(([label, n, key]) => <div key={key} className="ap-acc-explain__row"><dt>{label}</dt><dd>{n === undefined ? '' : formatCount(n)}</dd></div>)}
          <p className="ap-acc-note">{tr('pn.credits.free')}</p>
        </dl>
      )}
    </div>
  )
}

export function AllowanceMeter({ snapshot, timeZone }: { snapshot: AccountSnapshot; timeZone?: string }) {
  const view = creditsView(snapshot, timeZone)
  const returned = useStore(accountGateStore, s => s.returned ?? 0) // LIM1 E: a real refund is told, never a silent drop
  if (!view) return null
  const used = formatCount(view.used)
  const limit = formatCount(view.limit)
  // PAY2: at zero ONE line: about the running task when there is one, else when the credits come back
  const onBuffer = view.level === 'out' && view.bufferSize > 0 && (view.held > 0 || (snapshot.tasks?.running ?? 0) > 0)
  return (
    <section className="ap-acc-meter" data-credits="" data-level={view.level} aria-label={tr('pn.credits.title')} data-testid="credits-meter">
      <div className="ap-acc-meter__head">
        <strong>{tr('pn.credits.title')}</strong>
        <span className="ap-muted" data-testid="credits-line">{withRoll(view.resetDay ? tr('pn.credits.used', { used, limit, date: view.resetDay }) : tr('pn.credits.usedNoDate', { used, limit }), used)}</span>
      </div>
      <div className="ap-acc-meter__bar ap-acc-meter__bar--spring" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={view.percent} aria-label={tr('pn.credits.title')}>
        <span style={springBarStyle(view.percent)} />
      </div>
      {view.held > 0 && <p className="ap-acc-note" data-testid="credits-held">{tr('pn.credits.heldNote', { n: formatCount(view.held) })}</p>}
      {onBuffer && <p className="ap-acc-note" data-testid="credits-buffer">{tr('pn.pay.buffer')}</p>}
      {view.owed > 0 && <p className="ap-acc-note" data-testid="credits-owed">{tr('pn.credits.owedNote', { n: formatCount(view.owed) })}</p>}
      {returned > 0 && <p className="ap-acc-note" data-testid="credits-returned">{tr('pn.credits.returned', { n: formatCount(returned) })}</p>}
      {view.level === 'low' && <p className="ap-acc-note" data-tone="warn" data-testid="credits-low">{view.resetDay ? oneStop(tr('pn.credits.low', { left: formatCount(view.left), date: view.resetDay })) : tr('pn.credits.lowNoDate', { left: formatCount(view.left) })}</p>}
      {view.level === 'out' && !onBuffer && <p className="ap-acc-note" data-tone="warn" data-testid="credits-none">{view.resetDay ? oneStop(tr('pn.credits.none', { date: view.resetDay })) : tr('pn.credits.noneNoDate')}</p>}
      <CreditsExplainer weights={view.weights} />
      <p className="ap-acc-note" data-testid="credits-estimate">{tr('pn.pay.estimate', { n: view.approxTasks })}</p>
    </section>
  )
}
