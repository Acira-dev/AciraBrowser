'use strict';
// A download that starts in an extension's own toolbar pop-up or side panel. Those pages are not tabs, so the download manager found no
// owner for them and dropped the download without a word. Chrome saves it, and asks where when "Ask where to save each file" is on.

/**
 * The download engine's owner for such a page, or null when the contents are neither.
 * controllers: main's window controllers; popupOf: extension-popup-window.cjs; sessionOf(partition): Electron's session;
 * toastFor(controller, profileId): that window's toast for the profile.
 */
function ownerOfExtensionPage(contents, {controllers, popupOf, sessionOf, toastFor}) {
  if (!contents) return null;
  const popup = popupOf(contents);
  for (const c of controllers) {
    const here = popup ? popup.parent === c.window : Boolean(c.extensionPanel?.list().some(panel => panel.webContents === contents));
    if (!here) continue;
    const base = {controller: c, window: c.window, limiterKey: 'extension-page-' + contents.id};
    // a private tab's extensions run in that tab's private session: the download stays private, as the tab's own do
    const held = [...c.pages.values()].find(entry => entry.privateTab && entry.view.webContents.session === contents.session);
    if (held) return {...base, profileId: held.profileId, recordProfileId: held.tabProfileId, private: true, toast: toastFor(c, held.tabProfileId),
      record: event => c.record(event.type === 'download' ? {...event, browserProfileId: held.tabProfileId, private: true} : event)};
    const profile = c.state.browserProfiles.find(item => sessionOf(item.partition) === contents.session);
    return profile ? {...base, profileId: profile.id, record: c.record, toast: toastFor(c, profile.id)} : null;
  }
  return null;
}

module.exports = {ownerOfExtensionPage};
