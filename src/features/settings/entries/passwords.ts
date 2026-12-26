import { isMac } from '../../../ui/platform';
import { defineSettings, type SettingsEntry } from '../model';
import { agentEnabledNow, subscribeAgentEnabled } from '../agentSwitch';

import { t } from '../../../i18n';
/** Stream H (passwords) controls. Anchors live in settings/panels/passwords.tsx. */
// (a function: the agent's three rows are worded when the agent is turned on, long after this module is read)
const makeAll = (): SettingsEntry[] => defineSettings('Passwords', [
  { id: 'passwords-lock', title: t('vaultui.lock'), group: 'Passwords', description: t('vaultui.lockDescription'), aliases: ['passwords & cards', 'passwords and cards', 'unlock', 'vault', 'lock passwords', 'windows hello', 'touch id'], when: 'desktop' },
  { id: 'passwords-cards', title: t('vaultui.cards'), group: 'Passwords', description: t('vaultui.searchDescription'), aliases: ['passwords & cards', 'passwords and cards', 'credit card', 'debit card', 'payment card', 'cardholder', 'card number', 'expiry', 'last four'], when: 'desktop' },
  { id: 'passwords-agent-access', title: t('vaultui.agentTitle'), group: 'Passwords', description: t('vaultui.agentDescription'), aliases: ['agent password', 'agent card', 'autofill permission', 'vault permissions'], when: 'desktop' },
  { id: 'passwords-offer', title: t("passwords.offerToSavePasswords"), group: 'Passwords', description: t("passwords.askToSaveAndFill"), aliases: ['save passwords', 'autofill', 'password manager', 'sign in', 'login', 'credentials', 'autosave'], when: 'desktop' },
  { id: 'passwords-list', title: t("passwords.savedPasswords"), group: 'Passwords', description: t(isMac()?"passwords.seeCopyEditOrDelete.mac":"passwords.seeCopyEditOrDelete"), aliases: ['passwords & cards', 'passwords and cards', 'view passwords', 'show password', 'copy password', 'edit password', 'delete password', 'weak password', 'reused password', 'password check'], when: 'desktop' },
  { id: 'passwords-add', title: t("passwords.addAPassword"), group: 'Passwords', description: t("passwords.saveASignInYourself"), aliases: ['new password', 'create login'], when: 'desktop' },
  { id: 'passwords-import', title: t("index.importPasswords"), group: 'Passwords', description: t("passwords.bringPasswordsFromChromeEdge"), aliases: ['csv', 'chrome passwords', 'edge passwords', 'brave passwords', 'bitwarden', 'move passwords'], when: 'desktop' },
  { id: 'passwords-export', title: t("index.exportPasswords"), group: 'Passwords', description: t(isMac()?"passwords.saveAllPasswordsToA.mac":"passwords.saveAllPasswordsToA"), aliases: ['csv', 'backup passwords'], when: 'desktop' },
  { id: 'passwords-masks', title: t("pwm.title"), group: 'Passwords', description: t("pwm.intro"), aliases: ['email mask', 'email masks', 'hide my email', 'alias', 'email alias', 'relay', 'firefox relay', 'simplelogin', 'addy', 'anonaddy', 'forwarding address', 'throwaway email', 'burner email', 'spam'], when: 'desktop' },
  { id: 'passwords-never', title: t("passwords.neverSavedSites"), group: 'Passwords', description: t("passwords.sitesWhereAciraWonT"), aliases: ['never for this site', 'exceptions', 'blocked sites'], when: 'desktop' },
  { id: 'passwords-delete-all', title: t("passwords.deleteAllPasswords"), group: 'Passwords', description: t("passwords.removeEverySavedPasswordFrom"), aliases: ['clear passwords', 'erase passwords'], when: 'desktop' },
]);
/* W-SYNC3: the vault lock, the Cards manager and the agent-access rows exist for Acira's agent (settings/panels/passwords.tsx draws them only while it is ON): with the agent OFF the
   Settings search never lists them. Rebuilt in place on a flip (registry.ts listens after this module). */
const AGENT_ONLY = new Set(['passwords-lock', 'passwords-cards', 'passwords-agent-access']);
const build = () => (agentEnabledNow() ? makeAll() : makeAll().filter((entry) => !AGENT_ONLY.has(entry.id)));
const entries: SettingsEntry[] = build();
subscribeAgentEnabled(() => void entries.splice(0, entries.length, ...build()));
export default entries;
