// SPDX-License-Identifier: AGPL-3.0-only
// R101 receipt (decision 6): a page must not choose what a question says. The class of a click on a form's button stays `submit_form` ("before submitting a form") whatever the form
// contains. The one thing that changes the words is something Acira itself KNOWS: its own vault filled the saved login into THIS page in this run (same tab, site and document: the
// engine writes `values.savedLoginTo`, packages/agent-core/src/runtime/dispatcher.ts savedLoginTo). Then, and only then, the question and the receipt say the login is being sent, and to
// which site (the form's own site when its action goes elsewhere). Nothing else is rewritten: not purchase, send, delete, nor credential_fill. The approval card's "why" line and the
// receipt's "You were asked before ..." both read from here, so the two can never disagree.
import type { ActionClass } from '@contracts'

/** `login_send` is a display word, not an action class: it never reaches the policy, the digest or a rule. */
export function askedClass(actionClass: ActionClass | string | undefined, values: Readonly<Record<string, unknown>> | undefined): ActionClass | 'login_send' | string | undefined {
  return actionClass === 'submit_form' && loginSiteOf(values) ? 'login_send' : actionClass
}

/** The site the saved login goes to, as the engine wrote it (a plain host, nothing else); undefined when the engine did not say. */
export function loginSiteOf(values: Readonly<Record<string, unknown>> | undefined): string | undefined {
  const v = values?.savedLoginTo
  return typeof v === 'string' && /^[a-z0-9.-]{1,80}$/i.test(v) ? v : undefined
}
