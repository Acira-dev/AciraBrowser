// SPDX-License-Identifier: AGPL-3.0-only
// CUT2A: which grant operation a kind of action needs (the device asks the person's grant store with it while it collects a step record: policy/eval-collect.ts). A lookup, not a
// decision; moved out of policy/step-decide.ts (which re-exports it) so the device's collectors do not import the step decision.
import type { ActionClass, GrantOp } from '../contracts'

export function grantOpFor(c: ActionClass): GrantOp | undefined {
  switch (c) {
    case 'read':
    // Navigating and opening a tab inside a granted site is observation: a "Read pages" grant must be able to do it
    // (the destination origin is checked against the grant's sites separately, by the grant store).
    case 'navigate':
    case 'nav_new_origin':
    case 'tab_open':
      return 'read'
    case 'nav_with_data':
    case 'input_text':
    case 'select':
    case 'click':
    case 'file_download':
      return 'interact'
    case 'credential_fill':
      return 'login_fill'
    case 'card_fill':
      return 'card_fill'
    case 'mail_code_fill':
      return 'login_fill'
    case 'submit_form':
    case 'send_message':
    case 'post_public':
    case 'purchase':
    case 'subscribe':
    case 'transfer':
    case 'delete':
    case 'account_change':
    case 'oauth_consent':
    case 'legal_assent':
    case 'file_upload':
    case 'dialog_accept':
    case 'account_switch':
    case 'unknown':
      return 'commit'
    default:
      return undefined
  }
}
