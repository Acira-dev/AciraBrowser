// SPDX-License-Identifier: AGPL-3.0-only
// The questions about money and about words that leave (the founder's design of 21 Dec 2026): "Pay <shop>?" with the amount large, "Send this to <who>?" with the real words in one well. This file only sorts the facts the engine sent:
// what stands on the card's face, and what is one press away under "Why am I asked?". It decides nothing, and it says nothing the engine did not say: a fact that is not known has no line. Nothing is left out either: every row is in one
// of the two lists, and a row that says what is really sent, or that it goes to another site, stays on the face.
import type { ApprovalRequest } from '@contracts'
import { tr } from '../ui/tr'
import type { RenderedApproval } from './templates'

export type Shape = 'pay' | 'money' | 'send' | 'post'
type Row = RenderedApproval['rows'][number]
export interface Face { shape: Shape; title: string; line: string; amount?: string; /** how often it is charged, in the page's own words */ unit?: string; card?: string; face: Row[]; more: Row[] }

export const shapeOf = (actionClass: string | undefined): Shape | undefined => (actionClass === 'purchase' || actionClass === 'subscribe' ? 'pay' : actionClass === 'transfer' ? 'money' : actionClass === 'send_message' ? 'send' : actionClass === 'post_public' ? 'post' : undefined)

/** "Harbour Rooms <rooms@harbour.example>" is a name and an address; anything else is shown as it is. Several: the first, and how many more. */
export function whoOf(recipient: string): { name: string; address: string; count: number } {
  const all = recipient.split(/[,;]\s*(?![^<]*>)/).map(s => s.trim()).filter(Boolean), first = all[0] ?? ''
  const m = /^"?([^"<>]{1,80}?)"?\s*<([^<>\s]{3,200})>$/.exec(first)
  // a name that looks like an address could pass for the real one: then the real one is the name
  if (m && /[@/]/.test(m[1]!)) return { name: m[2]!, address: '', count: all.length }
  return { name: m ? m[1]! : first, address: m && all.length === 1 ? m[2]! : '', count: all.length }
}

export function faceOf(a: Pick<ApprovalRequest, 'actionClass' | 'values'>, r: RenderedApproval, site: string): Face | undefined {
  const shape = shapeOf(a.actionClass)
  if (!shape) return undefined
  const to = r.rows.find(x => x.id === 'to' && !x.full), who = to ? whoOf(to.value) : undefined
  // a name of page text in the title is short; the whole of it is then said again in a row
  const short = who && who.name.length <= 60 ? (who.count > 1 ? tr('pn.ac.andMore', { who: who.name, count: who.count - 1 }) : who.name) : ''
  // the title (and the line under it) says all of the recipient: one person, and the address too when a name stands for it
  const said = !!short && who!.count === 1 && (!who!.address || (!!site && shape === 'send')), unit = typeof a.values.unit === 'string' && r.order?.amount ? r.rows.find(x => x.id === 'echo' && x.value && x.value === String(a.values.unit).replace(/\s+/g, ' ').trim())?.value : undefined
  const words = !!r.sent && (!!r.sent.head || r.sent.secret === true)
  const money = shape === 'pay' || shape === 'money'
  const onFace = (row: Row): boolean => {
    switch (row.id) {
      case 'source': case 'frame': case 'control': case 'echo': return false
      case 'to': return !(said && shape !== 'pay')
      case 'form': return !money && !words // the words that are sent could not be shown by themselves: then the form that holds them is
      case 'sends': return true // it goes to another site than the page: always said
      default: return money ? !!(row.keep || row.whole || row.full) : true
    }
  }
  const onSite = site ? tr('pn.approvals.ApprovalCard.onSite', { site }) : ''
  const base = { shape, face: r.rows.filter(onFace), more: r.rows.filter(x => !onFace(x)) }
  if (money) {
    const shop = r.order?.merchant || site
    const title = shape === 'pay' ? (shop ? tr('pn.ac.payTitle', { shop }) : tr('pn.ac.payPlain')) : short ? tr('pn.ac.moneyTo', { who: short }) : tr('pn.ac.moneyPlain')
    return { ...base, title, line: shape === 'money' ? onSite : shop && site && shop !== site ? onSite : '', ...(r.order?.amount ? { amount: r.order.amount } : {}), ...(unit ? { unit } : {}), ...(r.order?.card ? { card: r.order.card } : {}) }
  }
  const title = shape === 'post' ? (site ? tr('pn.ac.postOn', { site }) : tr('pn.ac.sendPlain')) : short ? tr('pn.ac.sendTo', { who: short }) : tr('pn.ac.sendPlain')
  return { ...base, title, line: shape === 'post' ? '' : who?.address && site ? tr('pn.ac.onSiteTo', { site, address: who.address }) : onSite }
}
