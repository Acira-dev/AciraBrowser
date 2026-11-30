'use strict';
// A sign-in or payment window a page opened (window.open with a size) used to swallow every link that wanted a new window: Help, Privacy
// and Terms (target=_blank) did nothing. They now open as a tab beside the page that opened the window, behind the same click gate
// and pop-up ad judge as the page's own windows. 14.7: the window opens a window of its own only for an empty window or the site's
// own blob: address (a portal's PDF), behind the same click gate; a tab cannot keep either.
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const main=fs.readFileSync(path.join(__dirname,'../desktop/main.cjs'),'utf8');
// 14.7: the set-up is setUpPopup, shared by a tab's pop-up windows and the windows they open in turn (a blob: PDF, an empty window written into).
const at=main.indexOf("const setUpPopup=(popup,created,opener)=>{"),block=main.slice(at,main.indexOf("popup.webContents.on('will-navigate'",at));

test('a link in a pop-up window opens a tab of the opener, not nothing',()=>{
 assert.ok(at>0&&block.includes('popup.webContents.setWindowOpenHandler(details=>'),'the pop-up window has its own open handler');
 assert.ok(!block.includes("setWindowOpenHandler(()=>({action:'deny'}))"),'it no longer refuses everything');
 assert.match(block,/dispatch\(\{type:'tab\.new',url:details\.url,background:details\.disposition==='background-tab'&&state\.settings\.openTabsInFront!==true,browserProfileId:tab\.browserProfileId,afterId:tab\.id/,'the link becomes a tab beside the opener (in front when "Open new tabs in front" is on)');
});

test('only web addresses behind a click and the ad judge become tabs; only an empty or blob: window becomes a window of its own',()=>{
 assert.match(block,/!\/\^https\?:\\\/\\\/\/i\.test\(details\.url\)/,'web addresses only');
 assert.ok(block.includes('popupGate.attach(popup.webContents)')&&block.includes('popupGate.allow(popup.webContents,details)'),'a recent click or key press is needed');
 assert.ok(block.includes('contentBlocking?.popups?.judge(popup.webContents,details.url,false)'),'pop-up ads are judged as for the page');
 assert.ok(block.includes('windowClosing||entry.securedLocked'),'a closing window or a locked secured tab opens nothing');
 assert.equal((block.match(/return \{action:'allow'/g)||[]).length,1,'one way to a window of its own');
 assert.ok(block.includes("routeFromPopup(details.url)==='popup'&&popupGate.allow(popup.webContents,details))return {action:'allow'"),'only routeFromPopup\'s empty or blob: window, after a click or key press');
 assert.ok(block.includes("if(!windowClosing&&!entry.securedLocked&&require('./window-open-policy.cjs').routeFromPopup"),'never from a closing window or a locked secured tab');
 assert.ok(main.includes("wc.on('did-create-window',(popup,created)=>setUpPopup(popup,created,wc));"),'a tab\'s pop-up gets this set-up');
});
