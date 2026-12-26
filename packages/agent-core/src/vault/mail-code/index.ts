// SPDX-License-Identifier: AGPL-3.0-only
export { ALIAS_GROUPS, addressHost, pageHost, senderDomainsFor, senderServesPage, siteOfHost } from './domains'
export { extractCodes } from './extract'
export { classifyMailKind, classifyPageKind, type KindRefusal } from './kind'
export { DEFAULT_SKEW_MS, DEFAULT_WINDOW_MS, decideMailCode, mailKeyOf, refusalText, type MailFact, type MailMatch, type MailMatchInput, type MailRefusal } from './match'
export { signInIntent } from './signin-intent'
export { mailCodePlanRow, mailCodeSiteRule, type MailCodePlanRow } from './consent'
export {
  MAIL_CODES_SETTING,
  MAX_ATTEMPTS_PER_SITE,
  MIN_GAP_MS,
  attemptAllowed,
  codeAskedAt,
  configureMailCodes,
  configureManagedMailCodes,
  mailCodesManagedOff,
  forgetMailCodeRun,
  mailCodesEnabled,
  noteAttempt,
  noteCodeAsked,
  rememberUsedMail,
  renewCodeAsked,
  resetMailCodeState,
  usedMailKeys,
} from './state'
export { fillMailedCodeTool } from './tool'
