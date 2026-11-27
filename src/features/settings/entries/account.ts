import { defineSettings, type SettingsEntry } from '../model';
import { t } from '../../../i18n';

/** Optional accounts: the rows of Settings › Account (src/features/account/AccountPage.tsx). Found by search only while the account service is offered, and only the rows the page shows. */
const entries: SettingsEntry[] = defineSettings('Account', [
  { id: 'account-create', title: t('account.create.title'), group: t('account.group.account'), description: t('account.create.detail'), aliases: ['account', 'sign up', 'register', 'new account', 'create account', 'email'], when: 'account-signed-out' },
  { id: 'account-sign-in', title: t('account.signIn.title'), group: t('account.group.account'), description: t('account.signIn.detail'), aliases: ['account', 'log in', 'login', 'sign in', 'email'], when: 'account-signed-out' },
  { id: 'account-you', title: t('account.signOut'), group: t('account.group.you'), description: t('account.signedIn'), aliases: ['account', 'sign out', 'log out', 'logout', 'email', 'signed in'], when: 'account-signed-in' },
  { id: 'account-password', title: t('account.changePassword.title'), group: t('account.group.you'), description: t('account.changePassword.detail'), aliases: ['account', 'password', 'new password', 'change password'], when: 'account-signed-in' },
  { id: 'account-delete', title: t('account.delete.title'), group: t('account.group.you'), description: t('account.delete.detail'), aliases: ['account', 'delete', 'remove account', 'close account'], when: 'account-signed-in' },
  // Round 4: found by search only while main offers them (both switches ship off).
  { id: 'account-computers', title: t('account.computers.title'), group: t('account.computers.title'), description: t('account.computers.limit', { count: 10 }), aliases: ['account', 'computers', 'devices', 'sessions', 'sign out other computers'], when: 'account-computers' },
  { id: 'account-two-step', title: t('account.twoStep.title'), group: t('account.security.title'), description: t('account.twoStep.detail'), aliases: ['account', 'security', 'two-step', '2fa', 'two factor', 'authenticator', 'verification code'], when: 'account-security' },
  { id: 'account-recovery', title: t('account.recoveryKey.title'), group: t('account.security.title'), description: t('account.recoveryKey.none'), aliases: ['account', 'security', 'recovery key', 'recovery words', 'forgot password', '12 words'], when: 'account-security' },
]);
export default entries;
