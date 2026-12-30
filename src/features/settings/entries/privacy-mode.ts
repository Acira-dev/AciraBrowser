import { defineSettings } from '../model';

import { t } from '../../../i18n';
/** Privacy mode (panels/privacy-mode.tsx): personal details in web pages are blurred. The anchors match the rows' ids there. A private window has it too, kept in memory. */
export default defineSettings('Privacy', [
  { id: 'privacy-mode', title: t('privacyMode.name'), description: t('privacyMode.detail'), aliases: ['blur', 'blur personal details', 'blur page', 'hide email', 'hide personal data', 'screen share', 'screen recording', 'streaming', 'streamer mode', 'shoulder', 'censor', 'redact', 'sensitive', 'hide phone number', 'hide ip'], group: 'Privacy mode' },
  { id: 'privacy-mode-sharing', title: t('privacyMode.whileSharing'), description: t('privacyMode.whileSharingDetail'), aliases: ['screen share', 'share screen', 'present', 'meeting', 'blur while sharing'], group: 'Privacy mode' },
  { id: 'privacy-mode-details', title: t('privacyMode.what'), description: t('privacyMode.limits'), aliases: ['email addresses', 'ip addresses', 'phone numbers', 'card numbers', 'sign-in codes', 'what is blurred'], group: 'What Privacy mode blurs' },
  { id: 'privacy-mode-words', title: t('privacyMode.words'), description: t('privacyMode.wordsDetail'), aliases: ['own words', 'my name', 'my address', 'blur words', 'custom words'], group: 'What Privacy mode blurs' },
  { id: 'privacy-mode-sites', title: t('privacyMode.sites'), description: t('privacyMode.sitesDetail'), aliases: ['exceptions', 'leave site out', 'no blur on site'], group: 'What Privacy mode blurs' },
]);
