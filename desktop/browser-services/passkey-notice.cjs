'use strict';
// macOS (founder, 3 Nov): Acira can't use passkeys on a Mac yet (no build has Apple's browser passkey entitlement), so the passkey guard
// (passkey-guard-preload.cjs) refuses a site's passkey request at once, as Chrome answers a cancelled sheet. Sites word that refusal their own
// way: Google's passkey page said "Something went wrong. Make sure Bluetooth is on…", and the founder's Bluetooth was on. When a page's top
// frame asked for a passkey and was refused, this answers the guard's 'acira:passkey-refused' with the existing toast saying it is Acira
// and what to do instead. The guard asks at most until one is shown per page load; the answer says whether it was shown.
//  - top frame of a website tab only: an iframe (a widget, an ad), a pop-up window or an Acira page never raises it;
//  - only while that page is on screen (the active page, or a pane of the split on screen): a page in the background stays quiet and may
//    ask again later; profiles as spaces: never in another profile's space (like "Pop-up blocked").
const NOTICE = 'main.passkeysUnavailableMac';
// Windows (Beta 15): passkeys are on unless the person turned them off; then a page's own passkey request is refused (the guard and the
// Permissions-Policy header) and the site words it as its own failure. The same quiet notice says passkeys are off in Acira, with the way
// to the switch (Settings > Protection > Passkeys and security keys).
const NOTICE_OFF = 'main.passkeysOffWindows';
const SETTINGS_ACTION = Object.freeze({labelId: 'browsermenu.settings', command: Object.freeze({type: 'tab.new', url: 'acira://settings'}), settings: 'passkeys'});

function createPasskeyNotice({controllers, tm, platform = process.platform}) {
  const off = platform === 'win32';
  return function passkeyRefused(event) {
    try {
      const contents = event && event.sender, frame = event && event.senderFrame;
      if (!contents || contents.isDestroyed() || !frame || frame.parent || !/^https?:/i.test(frame.url || '')) return false;
      for (const c of controllers) {
        if (c.closing || !c.state || !c.pages) continue;
        for (const [, entry] of c.pages) {
          if (entry.view.webContents !== contents) continue;
          if (entry.tabProfileId && entry.tabProfileId !== c.state.activeBrowserProfileId) return false;
          if (!entry.view.getVisible()) return false;
          if (off) c.toast(tm(NOTICE_OFF), {i18n: {id: NOTICE_OFF}, tone: 'info', action: {...SETTINGS_ACTION, label: tm(SETTINGS_ACTION.labelId)}});
          else c.toast(tm(NOTICE), {i18n: {id: NOTICE}, tone: 'info'});
          return true;
        }
      }
    } catch (error) { /* A closing window. */ }
    return false;
  };
}

module.exports = {createPasskeyNotice, NOTICE, NOTICE_OFF};
