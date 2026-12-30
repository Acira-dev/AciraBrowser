'use strict';
// Move to new window: the tab's own name, mute and pin go with it (they were lost: "Seven" arrived as "Page 7", unmuted and unpinned).
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const {handoverActions, handedLook, arrivalActions} = require('../desktop/tab-handover.cjs');
const {createInitialState, reduceBrowser} = require('../desktop/runtime.cjs');
const main = fs.readFileSync(path.join(__dirname, '../desktop/main.cjs'), 'utf8');

test('what the person set on the tab goes along; nothing else', () => {
  assert.deepEqual(handoverActions({customTitle: 'Seven', muted: true, pinned: true, title: 'Page 7', url: 'https://a.test/', group: 'Work'}),
    [{type: 'tab.rename', title: 'Seven'}, {type: 'tab.mute', muted: true}, {type: 'tab.pin'}]);
  assert.deepEqual(handoverActions({title: 'Page 7', muted: false, pinned: false, customTitle: '  '}), []);
  assert.deepEqual(handoverActions(null), []);
});

test('applied to the new window\'s first tab they give it the name, the mute and the pin', () => {
  let s = createInitialState();
  s = reduceBrowser(s, {type: 'tab.navigate', url: 'https://a.test/seven'});
  for (const step of handoverActions({customTitle: 'Seven', muted: true, pinned: true})) s = reduceBrowser(s, {...step, id: s.activeTabId});
  const tab = s.tabs.find(t => t.id === s.activeTabId);
  assert.equal(tab.customTitle, 'Seven'); assert.equal(tab.muted, true); assert.equal(tab.pinned, true);
});

test('main passes the tab\'s look to the new window and applies it after the first navigation', () => {
  const at = main.indexOf("if(action.type==='tab.move-window')"); assert.ok(at > 0);
  assert.ok(main.slice(at, at + 3500).includes("look=privateMode?null:require('./tab-handover.cjs').handedLook(state,moving)")); assert.ok(main.slice(at, at + 3500).includes('initialTab:look'));
  assert.ok(main.includes('initialTab:handedTab=null'));
  assert.ok(main.includes("require('./tab-handover.cjs').handoverActions(handedTab)"));
});

/** A window with a pinned folder (one tab in it, with an own icon and a name), a pinned tab and a loose one. */
function folderWindow() {
  let s = createInitialState();
  for (const url of ['https://in.test/', 'https://pin.test/', 'https://loose.test/']) s = reduceBrowser(s, {type: 'tab.new', url});
  const id = (url) => s.tabs.find(t => t.url === url).id;
  s = reduceBrowser(s, {type: 'tab.group.create', tabId: id('https://in.test/'), name: 'Kept', color: 'blue'});
  s = reduceBrowser(s, {type: 'tab.group.update', id: s.tabGroups.find(g => g.name === 'Kept').id, patch: {pinned: true}});
  for (const action of [{type: 'tab.icon', id: id('https://in.test/'), icon: 'i:blue:star'}, {type: 'tab.rename', id: id('https://in.test/'), title: 'Mine'}, {type: 'tab.pin', id: id('https://pin.test/')}]) s = reduceBrowser(s, action);
  return {state: s, tab: (url) => s.tabs.find(t => t.url === url)};
}

test('15.1: a tab of a pinned folder arrives pinned, with its icon and name; a tab of the list arrives as one', () => {
  const {state, tab} = folderWindow();
  assert.equal(tab('https://in.test/').pinned, false, 'the control: the pin stands on the folder, not on the tab');
  assert.deepEqual(handoverActions(handedLook(state, tab('https://in.test/'))), [{type: 'tab.rename', title: 'Mine'}, {type: 'tab.pin'}, {type: 'tab.icon', icon: 'i:blue:star'}]);
  assert.deepEqual(handoverActions(handedLook(state, tab('https://pin.test/'))), [{type: 'tab.pin'}]);
  assert.deepEqual(handoverActions(handedLook(state, tab('https://loose.test/'))), []);
});

test('15.1: let go over a window that is there already, the tab made for it there gets the name, the mute, the pin and the icon, whatever was in front; a plain link changes nothing', () => {
  const {state, tab} = folderWindow(), look = handedLook(state, {...tab('https://in.test/'), muted: true});
  let there = createInitialState(); there = reduceBrowser(there, {type: 'tab.new', url: 'https://there.test/'}); there = reduceBrowser(there, {type: 'tab.pin', id: there.activeTabId});
  const had = there.tabs; there = reduceBrowser(there, {type: 'tab.new', url: 'https://in.test/', browserProfileId: there.activeBrowserProfileId});
  for (const step of arrivalActions(look, had, there.tabs)) there = reduceBrowser(there, step);
  assert.deepEqual(there.tabs.filter(t => t.url.startsWith('https:')).map(t => [t.url, t.pinned, t.customTitle ?? null, t.ownIcon ?? null, !!t.muted]), [['https://there.test/', true, null, null, false], ['https://in.test/', true, 'Mine', 'i:blue:star', true]]);
  assert.deepEqual(arrivalActions(null, had, there.tabs), []); assert.deepEqual(arrivalActions(look, there.tabs, there.tabs), [], 'the window took no tab: nothing else is touched');
  const opens = main.slice(main.indexOf('async openExternalURL('), main.indexOf('async openExternalURL(') + 900);
  assert.ok(opens.includes("arrivalActions(look,had,state.tabs))dispatch(step)")); assert.ok(main.includes('await controller.openExternalURL(url);'), 'a link from another app hands over nothing');
});
