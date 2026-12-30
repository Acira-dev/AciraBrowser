'use strict';
const {tabIsPinned} = require('./runtime.cjs');
// A tab moved to a new window (Move to new window, a drag out of the strip) is opened there from its address, so its page reloads. What the person
// set on the tab itself goes with it: its own name, mute, pin and icon (they used to be lost: "Seven" arrived as "Page 7", unmuted and unpinned).
// Returns the actions to apply to the new window's first tab (the caller adds its id). Pure.
function handoverActions(tab) {
  if (!tab || typeof tab !== 'object') return [];
  const steps = [];
  if (typeof tab.customTitle === 'string' && tab.customTitle.trim()) steps.push({type: 'tab.rename', title: tab.customTitle});
  if (tab.muted === true) steps.push({type: 'tab.mute', muted: true});
  if (tab.pinned === true) {
    steps.push({type: 'tab.pin'});
    if (typeof tab.ownIcon === 'string') steps.push({type: 'tab.icon', icon: tab.ownIcon}); // 15.1: the person's own icon stays with the pin
  }
  return steps;
}
/** What goes along with a tab of `state`: a tab in a pinned folder is pinned too (the folder itself stays behind), so it arrives as a pinned tab (15.1). */
const handedLook = (state, {customTitle, muted, ownIcon, ...tab}) => ({customTitle, muted, pinned: tabIsPinned(state, tab), ownIcon});
/** The same for a tab let go over a window that is there already (15.1): the tab that window just made for it, found by what it had before. */
function arrivalActions(look, before, after) {
  const steps = handoverActions(look), had = new Set(steps.length ? before.map(tab => tab.id) : []), made = steps.length ? after.find(tab => !had.has(tab.id)) : null;
  return made ? steps.map(step => ({...step, id: made.id})) : [];
}
module.exports = {handoverActions, handedLook, arrivalActions};
