// SPDX-License-Identifier: AGPL-3.0-only
// FIX-4: the page's OWN account signals, read live right before an action that changes something (never from the model, never from a snapshot that may have left the banner out).
// What a page shows about the account it is acting as sits in a few places that do not depend on the accessibility outline: the header / navigation landmarks ("Signed in as ...",
// "Logged in as ..."), the account button's label ("Google Account: Name (address)", "Account manager for ..."), the tab's title (Gmail: "Inbox - address - Gmail") and its address
// (`/u/1/`, `?authuser=1`). The page controls what it shows, so this is a safety net against honest mistakes (the wrong one of two accounts), not a defence against a page that fakes
// its banner (profiles/multi-account.ts). Read-only; the text is bounded; Acira's own overlay (a closed shadow root) is never part of innerText.

import type { ToolContext } from '../contracts'
import { pageSessionsFor } from './page-sessions'

export interface AccountSignals {
  /** The text of the header / navigation landmarks and of the labels that talk about an account (bounded). */
  text: string
  title: string
  url: string
}

const MAX_TEXT = 3000

/** Page-side (runs in the page, read-only). Exported as source so a test can evaluate it against a stub DOM. */
export const ACCOUNT_SIGNALS_JS = `(function(){
  function clean(s){ return String(s||'').replace(/\\s+/g,' ').trim() }
  var out=[], total=0;
  function add(t,max){ t=clean(t); if(!t) return; t=t.slice(0,max); if(total+t.length>${MAX_TEXT}) return; total+=t.length; out.push(t) }
  try{
    var lm=document.querySelectorAll('header,[role="banner"],nav,[role="navigation"]');
    for(var i=0;i<lm.length&&i<8;i++) add(lm[i].innerText,600);
    var al=document.querySelectorAll('[aria-label*="ccount" i],[title*="ccount" i],[aria-label*="igned in" i],[aria-label*="ogged in" i]');
    for(var j=0;j<al.length&&j<12;j++) add(al[j].getAttribute('aria-label')||al[j].getAttribute('title'),200);
  }catch(e){}
  return {text:out.join('\\n'),title:String(document.title||'').slice(0,200),url:String(location.href||'').slice(0,500)};
})()`

/** The page's account signals, or undefined when the page cannot be reached (the caller then treats the account as unread). */
export async function readAccountSignals(ctx: ToolContext, tabId: string): Promise<AccountSignals | undefined> {
  const page = await pageSessionsFor(ctx.host).get(tabId)
  const r = await page.api.Runtime.evaluate({ expression: ACCOUNT_SIGNALS_JS, returnByValue: true })
  const v = r?.result?.value as Partial<AccountSignals> | undefined
  if (!v || typeof v !== 'object') return undefined
  return { text: typeof v.text === 'string' ? v.text : '', title: typeof v.title === 'string' ? v.title : '', url: typeof v.url === 'string' ? v.url : '' }
}
