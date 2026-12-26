// SPDX-License-Identifier: AGPL-3.0-only
// Stream V (vault) public surface inside agent-core. The lead re-exports this from src/index.ts when it is
// ready to wire (REQUEST in .scratch/builders/V.md): `export * from './vault'`.

export {
  createVaultTools,
  fillGeneratedPasswordTool,
  fillSavedCardTool,
  fillSavedLoginTool,
  fillSavedTotpTool,
  saveGeneratedPasswordTool,
  listSavedCardsTool,
  listSavedLoginsTool,
  requestFileTool,
  vaultTools,
  type VaultActionFacts,
} from './tools'
export * as mailCode from './mail-code'
export * as mailLink from './mail-link'
export { brandName, cardMeta, describeMeta, labelFor, loginMeta, maskUsername, type RawCard, type RawLogin } from './mask'
export { loginOriginMatch, normalizeHttpOrigin, type LoginMatch } from './origin'
export { classifyCardField, frameOriginProblem, partFromText, type CardClassification, type CardKind, type CardPart } from './card-fields'
export {
  forgetVaultRun,
  isUserPickedFile,
  recallListed,
  recordPickedFiles,
  rememberListed,
  resetVaultSessions,
} from './session'
export {
  addWithheldFields,
  clearCaptureWithheld,
  isCaptureWithheld,
  markCaptureWithheld,
  noteTabNavigated,
  resetWithholdRegistry,
  withheldFields,
  withheldMark,
  withheldTabs,
  type WithheldField,
  type WithheldMark,
} from './withhold'

// VAULT2: the vault's value masking (policy/filled-values.ts), sign-in grants with an end, magic links and the card guard
export { askWhenGrantEnded, DEFAULT_VAULT_GRANT_DAYS, grantDaysFrom, grantEndsAt, isGrantExpired, isVaultSigninClass, liveRules, VAULT_GRANT_DAYS_SETTING, VAULT_SIGNIN_CLASSES } from './grants'
export { decideMailLink, linkIsPageSite, linkRefusalText, linkSecretsOf, maskLinkUrl, type LinkMailFact, type LinkMatch, type LinkMatchInput, type LinkRefusal } from './mail-link/match'
export { cardGuardText, decideCardGuard, KNOWN_PAYMENT_PROCESSORS, type CardGuardInput, type CardGuardRefusal, type CardGuardResult, type CardGuardSettings } from './card-guard'
