// SPDX-License-Identifier: AGPL-3.0-only
// R101 receipt (decision 6): what Acira KNOWS about a click on a form. Not what the page's form looks like (a page can make a form look like anything), but whether Acira's own vault
// put the saved login into THIS page earlier in this run: same tab, same site, same document (a navigation of the tab since the fill ends it). Display words only: the policy, the
// approval digest, the saved rules and whether a question is asked never read this. This file holds the part that needs no page read (tab, site, document, where the form posts);
// the form itself (is the clicked control part of the form that holds the filled fields, do they still hold a value) is read from the page in cdp/login-form.ts.
import type { ActionFacts } from '../contracts'
import { etldPlusOne } from './util'

export interface LoginFill { site: string; doc?: string; url: string; /** the fields the vault typed the saved login into (node ids only, never a value) */ fields: Array<{ backendNodeId: number; frameId?: string }> }

type Where = Pick<ActionFacts, 'url' | 'origin' | 'target' | 'fields'>
const docOf = (f: Where): string | undefined => {
  const d = f.target?.documentId ?? f.fields?.[0]?.target?.documentId
  return d ? String(d) : undefined
}

/** The fill to remember when the vault's own step typed a saved login into a page (undefined when the page has no site). */
export function loginFillOf(f: Where): LoginFill | undefined {
  const site = etldPlusOne(f.url ?? f.origin)
  if (!site) return undefined
  const doc = docOf(f)
  const fields = (f.fields ?? []).flatMap((x) => (x.target && typeof x.target.backendNodeId === 'number' ? [{ backendNodeId: x.target.backendNodeId, ...(x.target.frameId ? { frameId: x.target.frameId } : {}) }] : []))
  return { site, url: String(f.url ?? ''), fields, ...(doc ? { doc } : {}) }
}

/** The site a click on a form would send the saved login to: the form's own site when its action goes elsewhere, else the page's; undefined when the vault did not fill this page. */
export function savedLoginTo(rec: LoginFill | undefined, f: Where): string | undefined {
  if (!rec) return undefined
  const page = etldPlusOne(f.url ?? f.origin)
  if (!page || page !== rec.site) return undefined
  const doc = docOf(f)
  if (rec.doc && doc ? rec.doc !== doc : rec.url !== String(f.url ?? '')) return undefined
  const action = f.target?.formAction
  return (action && etldPlusOne(action)) || page
}
