import { defineSettings } from '../model';

import { t } from '../../../i18n';
/** Stream F (first run + profiles). Anchors live in src/features/accounts/ProfileManager.tsx. */
export default defineSettings('Profiles', [
  { id: 'profile-sign-in', title: t('profiles.account.menuSignIn'), group: t('profiles.account.thisProfile'), description: t('profiles.account.invite'), aliases: ['sign in', 'log in', 'login', 'account', 'acira account', 'google', 'microsoft', 'github', 'insider', 'my points', 'my card'], when: 'account-signed-out' },
  { id: 'profile-edit', title: t("firstRun.renameAProfile"), group: t('profiles.account.thisProfile'), description: t("firstRun.changeAProfileSName"), aliases: ['rename profile', 'profile name', 'profile color', 'avatar', 'change name', 'edit profile'], when: 'desktop' },
  { id: 'profile-remove', title: t("firstRun.removeAProfile"), group: t('profiles.account.thisProfile'), description: t("firstRun.deleteAProfileAndIts"), aliases: ['delete profile', 'remove user', 'erase profile', 'remove account'], anchor: 'profile-edit', when: 'desktop' },
]);
