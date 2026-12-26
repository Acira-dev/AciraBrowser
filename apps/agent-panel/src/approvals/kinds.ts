// SPDX-License-Identifier: AGPL-3.0-only
// R101 CLASSIFY2: the question says what it is. The runtime tells the card the KIND of the control it asks about (values.controlKind: display only, never read by a
// decision, not in the digest); each kind has its own plain title and one-line reason in the 13 catalogs. A kind we do not know falls back to the class sentence.
import { tr } from '../ui/tr'

const TITLE: Readonly<Record<string, () => string>> = {
  install: () => tr('pn.approvals.kind.install.title'),
  member: () => tr('pn.approvals.kind.member.title'),
  role: () => tr('pn.approvals.kind.role.title'),
  connect: () => tr('pn.approvals.kind.connect.title'),
  key: () => tr('pn.approvals.kind.key.title'),
  download: () => tr('pn.approvals.kind.download.title'),
  upload: () => tr('pn.approvals.kind.upload.title'),
  pay: () => tr('pn.approvals.kind.pay.title'),
  money: () => tr('pn.approvals.kind.money.title'),
  code: () => tr('pn.approvals.kind.code.title'),
  wipe: () => tr('pn.approvals.kind.wipe.title'),
  unlink: () => tr('pn.approvals.kind.unlink.title'),
  security: () => tr('pn.approvals.kind.security.title'),
  grant: () => tr('pn.approvals.kind.grant.title'),
  share: () => tr('pn.approvals.kind.share.title'),
}

const WHY: Readonly<Record<string, () => string>> = {
  install: () => tr('pn.approvals.kind.install.why'),
  member: () => tr('pn.approvals.kind.member.why'),
  role: () => tr('pn.approvals.kind.role.why'),
  connect: () => tr('pn.approvals.kind.connect.why'),
  key: () => tr('pn.approvals.kind.key.why'),
  download: () => tr('pn.approvals.kind.download.why'),
  upload: () => tr('pn.approvals.kind.upload.why'),
  pay: () => tr('pn.approvals.kind.pay.why'),
  money: () => tr('pn.approvals.kind.money.why'),
  code: () => tr('pn.approvals.kind.code.why'),
  wipe: () => tr('pn.approvals.kind.wipe.why'),
  unlink: () => tr('pn.approvals.kind.unlink.why'),
  security: () => tr('pn.approvals.kind.security.why'),
  grant: () => tr('pn.approvals.kind.grant.why'),
  share: () => tr('pn.approvals.kind.share.why'),
}

const own = (m: Readonly<Record<string, () => string>>, k: unknown): (() => string) | undefined => (typeof k === 'string' && Object.prototype.hasOwnProperty.call(m, k) ? m[k] : undefined)

/** The kind's own question title, or undefined (an unknown or absent kind keeps the class title). */
export function kindTitle(kind: unknown): string | undefined {
  return own(TITLE, kind)?.()
}

/** The kind's own one-line reason, or undefined. */
export function kindWhy(kind: unknown): string | undefined {
  return own(WHY, kind)?.()
}
