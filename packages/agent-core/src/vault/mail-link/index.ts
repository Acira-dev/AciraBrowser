// SPDX-License-Identifier: AGPL-3.0-only
export { chunkSecret, decideMailLink, isLinkInfrastructureHost, linkIsPageSite, linkRefusalText, linkSecretsOf, maskLinkUrl, type LinkMailFact, type LinkMatch, type LinkMatchInput, type LinkRefusal } from './match'
export { MAIL_LINKS_SETTING, configureMailLinks, configureManagedMailLinks, mailLinksEnabled } from './state'
export { openMailedLinkTool } from './tool'
