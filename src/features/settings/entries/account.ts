import { defineSettings, type SettingsEntry } from '../model';
import { t } from '../../../i18n';

/** Optional accounts: the rows of Settings › Account (src/features/account/AccountPage.tsx), shown as "Account and sync". Found by search only while the account service is offered, and only the rows the page shows.
 *  14.11: signed out, the page has ONE row, the Sync invitation with Create account… and Sign in… (both entries land on it). Signed in, the Sync group leads (its rows only while the engine offers sync; past the switch
 *  only while sync is on and the first choice is made), then "Your account". */
const entries: SettingsEntry[] = defineSettings('Account', [
  { id: 'account-sign-in', title: t('sync.invite.title'), group: t('sync.group'), description: t('sync.invite.detail'), aliases: [t('account.signIn.title'), 'account', 'log in', 'login', 'sign in', 'email', 'sync', 'synchronize', 'synchronise', 'syncing', 'other computers', 'another computer', 'devices', 'all my computers'], when: 'account-signed-out' },
  { id: 'account-create', title: t('account.create.title'), group: t('sync.group'), description: t('account.create.detail'), anchor: 'account-sign-in', aliases: ['account', 'sign up', 'register', 'new account', 'create account', 'email'], when: 'account-signed-out' },
  { id: 'sync-on', title: t('sync.on.title'), group: t('sync.group'), description: t('sync.on.detailOn'), aliases: ['sync', 'synchronize', 'synchronise', 'syncing', 'turn on sync', 'turn off sync', 'other computers', 'another computer', 'devices', 'all my computers'], when: 'sync-available' },
  { id: 'sync-now', title: t('sync.now.title'), group: t('sync.group'), description: t('sync.storage.detail'), aliases: ['sync', 'sync now', 'last synced', 'storage', 'sync storage'], when: 'sync-live' },
  { id: 'sync-what', title: t('sync.what.group'), group: t('sync.what.group'), description: [t('sync.section.bookmarks.title'), t('sync.section.spaces.title'), t('sync.section.history.title'), t('sync.section.extensions.title')].join(', '), aliases: ['sync', 'what to sync', 'choose what to sync', 'sync bookmarks', 'sync history', 'sync extensions', 'sync settings', 'sync workspaces', 'sync favorites'], when: 'sync-live' },
  { id: 'account-you', title: t('account.signOut'), group: t('account.group.account'), description: t('account.signedIn'), aliases: ['account', 'sign out', 'log out', 'logout', 'email', 'signed in'], when: 'account-signed-in' },
  { id: 'account-password', title: t('account.changePassword.title'), group: t('account.group.account'), description: t('account.changePassword.detail'), aliases: ['account', 'password', 'new password', 'change password'], when: 'account-password' },
  { id: 'account-delete', title: t('account.delete.title'), group: t('account.group.account'), description: t('account.delete.detail'), aliases: ['account', 'delete', 'remove account', 'close account'], when: 'account-password' },
  // Round 4: found by search only while main offers them (both switches ship off).
  { id: 'account-computers', title: t('account.computers.title'), group: t('account.computers.title'), description: t('account.computers.limit', { count: 10 }), aliases: ['account', 'computers', 'devices', 'sessions', 'sign out other computers'], when: 'account-computers' },
  { id: 'account-two-step', title: t('account.twoStep.title'), group: t('account.security.title'), description: t('account.twoStep.detail'), aliases: ['account', 'security', 'two-step', '2fa', 'two factor', 'authenticator', 'verification code'], when: 'account-security' },
  { id: 'account-recovery', title: t('account.recoveryKey.title'), group: t('account.security.title'), description: t('account.recoveryKey.none'), aliases: ['account', 'security', 'recovery key', 'recovery words', 'forgot password', '12 words'], when: 'account-security' },
]);
export default entries;
