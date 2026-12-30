'use strict';
// 15.1, sync: a person's own icon on a pinned tab. It travels as an item of its own beside the pin,
//   {id:'icon:<the pin's hash>', kind:'icon', own}      own = the saved value (src/runtime/ownIcon.ts), or '' once the person went back to the site's icon
// and not as a field of the pin: an Acira from before own icons takes a pin without the fields it does not know and sends it back like that, which would read as "the person took the icon off" on every other computer.
// An item of a kind it does not know it leaves alone; at its own next change it may leave the item out. So an icon item that is not there says nothing (the icon stays, and goes up again), and only '' takes one off.
const { keptOwnIcon } = require('../../runtime.cjs');

const ICON = 'icon:', PIN = 'pin:';
const isIcon = (item) => item.kind === 'icon';
const iconId = (pinId) => ICON + pinId.slice(PIN.length);
/** The icon item of a pinned tab, or null: a tab that never had one says nothing. */
const iconItem = (pinId, tab) => (keptOwnIcon(tab.ownIcon) ? { id: iconId(pinId), kind: 'icon', own: tab.ownIcon } : null);
/** First sync: pins that took another id (their Space became the account's) take their icons along. `pinIds`: old pin id -> new pin id. */
const movedIcon = (item, pinIds) => ({ ...item, id: iconId(pinIds.get(PIN + item.id.slice(ICON.length)) ?? PIN + item.id.slice(ICON.length)) });
/** Puts the wanted icons on the pinned tabs (`tabs`: pin id -> tab). Returns the ids that found no tab or hold no icon. */
function applyIcons(wanted, tabs) {
  const skipped = [];
  for (const item of wanted.filter(isIcon)) {
    const tab = tabs.get(PIN + item.id.slice(ICON.length));
    if (tab && keptOwnIcon(item.own)) tab.ownIcon = item.own; else skipped.push(item.id);
  }
  return skipped;
}

module.exports = { isIcon, iconId, iconItem, movedIcon, applyIcons };
