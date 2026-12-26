// SPDX-License-Identifier: AGPL-3.0-only
// A2-13 (design audit 25 Dec): after "Not now" on a payment the thread said nothing about it (the answer stood only in the folded steps, and the end of the task reads as done). One quiet line, in the
// words the limit lines already use ("Not paid"), says that this payment did not happen (and nothing more: a later card of the same task may well be paid). Only a refused payment (purchase, subscription) answered by the person; a stop, a timeout or an allowed one say nothing here.
import type { RunView } from '../state/runs'
import { faceOf, shapeOf } from '../approvals/shape'
import { hostOf, renderApproval } from '../approvals/templates'
import { tr } from '../ui/tr'

const REFUSED = new Set(['deny', 'deny_note'])

export function PayRefused({ run }: { run: RunView }) {
  const lines: Array<{ id: string; text: string }> = []
  for (const id of run.approvalOrder) {
    const a = run.approvals[id]
    if (!a?.resolved || !REFUSED.has(a.resolved.choice) || shapeOf(a.request.actionClass) !== 'pay') continue
    const r = renderApproval(a.request)
    const site = r.site || hostOf(a.request.origin)
    if (!site) continue
    const amount = faceOf(a.request, r, site)?.amount
    lines.push({ id, text: amount ? tr('pn.run.PayRefused.withAmount', { amount, site }) : tr('pn.run.PayRefused.noAmount', { site }) })
  }
  if (!lines.length) return null
  return (
    <>
      {lines.map(l => <p key={l.id} className="ap-acira-line ap-payrefused" data-testid="pay-refused" data-approval-id={l.id}><span>{l.text}</span></p>)}
    </>
  )
}
