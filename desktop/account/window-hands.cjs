'use strict';
// SPDX-License-Identifier: AGPL-3.0-only
// What an account request may ask of the ONE window it came from (account-service.cjs reads these from the request's context): a tab for a provider's own sign-in page, a profile for "New profile" (made only once the account is open,
// and taken away again if it cannot be kept), and a provider's picture for a profile that has none. A private or Tor window gives none of them.
const { createProviderTab } = require('./provider-tab.cjs');

/** The name, or the name with a number when another profile has it ("Sam", "Sam 2"). At most 40 characters. */
function freeName(name, profiles) {
  const taken = new Set(profiles.filter((profile) => !profile.private).map((profile) => String(profile.name).toLocaleLowerCase())), base = [...String(name || 'Acira')].slice(0, 37).join('').trim() || 'Acira';
  let free = base;
  for (let n = 2; taken.has(free.toLocaleLowerCase()) && n < 100; n++) free = `${base} ${n}`;
  return free;
}
/** A picture's bytes as a profile keeps it: the middle square, 128 px, JPEG. */
function encodePicture(nativeImage, bytes) {
  const image = nativeImage.createFromBuffer(bytes);
  if (image.isEmpty()) return null;
  const { width, height } = image.getSize(), side = Math.min(width, height);
  return 'data:image/jpeg;base64,' + image.crop({ x: Math.floor((width - side) / 2), y: Math.floor((height - side) / 2), width: side, height: side }).resize({ width: 128, height: 128, quality: 'best' }).toJPEG(86).toString('base64');
}

/** `getState`, `dispatch` and `alive` are the window's; `removeProfile(id)` -> {ok}; `sessionOf(partition)`; `quiet(action)` marks a close nobody has to undo. */
function windowHands({ getState, dispatch, alive, profileId, quiet, removeProfile, sessionOf, nativeImage, fetchPicture = require('./account-picture.cjs').fetchPicture }) {
  const profile = (id) => getState().browserProfiles.find((item) => item.id === id && !item.private);
  return {
    openTab: createProviderTab({ getState, dispatch, alive, profileId, quiet }),
    async makeProfile({ name }) {
      const before = new Set(getState().browserProfiles.map((item) => item.id));
      dispatch({ type: 'browser.profile.create', name: freeName(name, getState().browserProfiles), defaultName: true });
      const made = getState().browserProfiles.find((item) => !before.has(item.id));
      if (!made) throw new Error('The profile could not be made.');
      return made.id;
    },
    async removeProfile(id) { const outcome = await removeProfile(id); if (outcome && outcome.ok === false) throw new Error('The profile could not be removed.'); },
    /** `still()`: is the person who signed in still there? Asked once the picture has come. */
    async wearPicture(id, address, still = () => true) {
      const target = profile(id);
      if (!target || target.picture) return;
      const picture = await fetchPicture(address, { session: sessionOf(target.partition), encode: (bytes) => encodePicture(nativeImage, bytes) });
      if (picture && still() && profile(id) && !profile(id).picture) dispatch({ type: 'browser.profile.update', id, picture });
    },
  };
}

module.exports = { windowHands, freeName, encodePicture };
