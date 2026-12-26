// SPDX-License-Identifier: AGPL-3.0-only
import { t, translateText } from '../../i18n';
/** H15 (review): the passwords page has ONE name, what it holds: "Passwords & cards" while Acira's agent is on (its Cards manager is on the page; the agent panel's menu says
 *  the same), "Passwords" while it is off. "Vault" is never shown. Settings' list, the page's title and the search's trail all read it here. */
export const passwordsName = (agentOn: boolean): string => agentOn ? t('settings.passwordsAndCards') : translateText('Passwords');   // the browser's own message, the same words as the agent menu's aciraSettings.vault
/** A section's name as shown: the passwords page by what it holds, every other by its own name. */
export const sectionName = (section: string, agentOn: boolean): string => section === 'Passwords' ? passwordsName(agentOn) : translateText(section);
