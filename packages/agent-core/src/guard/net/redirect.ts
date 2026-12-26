// SPDX-License-Identifier: AGPL-3.0-only
// REDIR1 / REDIR2 (RULED 15 Dec 2026 by the team): a request that carries the account's token or an install signature is made with redirect 'manual' and every redirect is refused by US, before the body is read (Electron's net.fetch
// with the browser line's keep-requests FOLLOWS redirect:'error'). One test for both callers (transport.ts, device-link.ts): a 3xx status, an opaque redirect, or a response that says it was redirected. Pure.
export interface MaybeRedirect { status?: unknown; type?: unknown; redirected?: unknown }
export const isRedirect = (res: MaybeRedirect): boolean =>
  (typeof res.status === 'number' && res.status >= 300 && res.status <= 399) || res.type === 'opaqueredirect' || res.redirected === true
/** The one error of this refusal (a TypeError, as fetch's own 'error' mode raised); its message is a fixed word, never an address; `failureCause` names it "redirect". */
export class RedirectRefused extends TypeError {
  constructor() { super('redirect refused'); this.name = 'RedirectRefused' }
}
