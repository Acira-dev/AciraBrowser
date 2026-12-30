'use strict';
// "Window closed · Undo" opens a new window whose first tab is the closed window's first tab, so Rewind adopts it instead of making it again. Pinned tabs
// sort first, so that adopted tab is the first pinned one, and it came back unpinned (only the tabs Rewind made itself were pinned).
const test=require('node:test');const assert=require('node:assert/strict');
const fs=require('node:fs');const os=require('node:os');const path=require('node:path');
const {createInitialState,reduceBrowser}=require('../desktop/runtime.cjs');
const {createRewind}=require('../desktop/rewind/rewind.cjs');
const {entryFromTab}=require('../desktop/rewind/closed-log.cjs');
const model=require('../desktop/rewind/checkpoint-model.cjs');
const noTimers={setTimeout:()=>0,clearTimeout:()=>{},setInterval:()=>({unref(){}}),clearInterval:()=>{}};
const windowWith=urls=>{let s=createInitialState();for(const url of urls)s=reduceBrowser(s,{type:'tab.new',url});return s;};

test('reopening a closed window pins every pinned tab again, the first one included',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'acira-reopen-pinned-'));let opened=null;
 const make=(state,windowId)=>{const c={windowId,privateMode:false,closing:false,window:{isDestroyed:()=>false},state,get profileId(){return c.state.activeBrowserProfileId;},commitAction(a){c.state=reduceBrowser(c.state,a);return c.state;},ready:Promise.resolve(true)};return c;};
 const rw=createRewind({dir,timers:noTimers,openWindow:({initialURL})=>{let s=createInitialState();s=reduceBrowser(s,{type:'tab.navigate',tabId:s.activeTabId,url:initialURL});opened=make(s,'w3');return opened;}});
 let closing=windowWith(['https://a.test/','https://b.test/','https://c.test/','https://d.test/']);
 const id=url=>closing.tabs.find(t=>t.url===url).id;
 closing=reduceBrowser(closing,{type:'tab.pin',id:id('https://b.test/')});
 closing=reduceBrowser(closing,{type:'tab.pin',id:id('https://c.test/')});
 const order=closing.tabs.filter(t=>t.url.startsWith('https://')).map(t=>[t.url,t.pinned]);
 assert.deepEqual(order.map(([,pinned])=>pinned),[true,true,false,false],'pinned tabs lead the list');
 rw.windowClosed('w1',closing);
 await rw.reopenWindow('w1');
 assert.deepEqual(opened.state.tabs.map(t=>[t.url,t.pinned]),order,'the same tabs, the same two pinned, in the same order');
 rw.dispose();
});

test('15.1: a pin comes back with the icon the person gave it: the adopted first tab, a pin Rewind makes itself and a tab in a pinned folder',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'acira-reopen-icon-'));let opened=null;
 const make=(state,windowId)=>{const c={windowId,privateMode:false,closing:false,window:{isDestroyed:()=>false},state,get profileId(){return c.state.activeBrowserProfileId;},commitAction(a){c.state=reduceBrowser(c.state,a);return c.state;},ready:Promise.resolve(true)};return c;};
 const rw=createRewind({dir,timers:noTimers,openWindow:({initialURL})=>{let s=createInitialState();s=reduceBrowser(s,{type:'tab.navigate',tabId:s.activeTabId,url:initialURL});opened=make(s,'w3');return opened;}});
 let closing=windowWith(['https://a.test/','https://b.test/','https://c.test/','https://d.test/']);
 const id=(state,url)=>state.tabs.find(t=>t.url===url).id,act=action=>{closing=reduceBrowser(closing,action);};
 act({type:'tab.pin',id:id(closing,'https://b.test/')});act({type:'tab.pin',id:id(closing,'https://c.test/')});
 act({type:'tab.group.create',tabId:id(closing,'https://d.test/'),name:'Trips',color:'blue'});
 act({type:'tab.group.update',id:closing.tabGroups[0].id,patch:{pinned:true}});
 act({type:'tab.icon',id:id(closing,'https://b.test/'),icon:'i:blue:star'});act({type:'tab.icon',id:id(closing,'https://c.test/'),icon:'t::🌿'});act({type:'tab.icon',id:id(closing,'https://d.test/'),icon:'t:green:AB'});
 const icons=state=>['a','b','c','d'].map(name=>state.tabs.find(t=>t.url===`https://${name}.test/`)?.ownIcon||'');
 assert.deepEqual(icons(closing),['','i:blue:star','t::🌿','t:green:AB']);
 rw.windowClosed('w1',closing);
 await rw.reopenWindow('w1');
 assert.deepEqual(icons(opened.state),icons(closing));
 rw.dispose();
});

test('15.1: Rewind reads only a real own icon, a new one is a new moment, and records without one stay as they were',()=>{
 let state=windowWith(['https://b.test/']);const tab=state.tabs.find(t=>t.url==='https://b.test/');
 const profileId=state.activeBrowserProfileId,plain=model.project(state=reduceBrowser(state,{type:'tab.pin',id:tab.id}),profileId);
 const worn=reduceBrowser(state,{type:'tab.icon',id:tab.id,icon:'i:blue:star'}),payload=model.project(worn,profileId);
 assert.equal('own' in plain.tabs[0],false);assert.equal(payload.tabs[0].own,'i:blue:star');
 assert.notEqual(model.payloadHash(plain),model.payloadHash(payload));
 const read=own=>model.readCheckpoint({...model.makeCheckpoint({payload,profileId,windowId:'w1',reason:'periodic',label:'',epoch:0,now:()=>1}),tabs:[{...payload.tabs[0],own}]},profileId).tabs[0].own;
 assert.equal(read('i:blue:star'),'i:blue:star');for(const wrong of ['<b>',7,{},'','i:blue:'+'x'.repeat(90)])assert.equal(read(wrong),undefined);
 const entry=entryFromTab(worn,worn.tabs.find(t=>t.id===tab.id));assert.equal(entry.own,'i:blue:star');
});

test('15.1: every tab comes back with the name the person gave it: from a closed window (pinned, loose, in a folder) and as a single closed tab; the page\'s own title stays under it',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'acira-reopen-name-'));let opened=null;
 const make=(state,windowId)=>{const c={windowId,privateMode:false,closing:false,window:{isDestroyed:()=>false},state,get profileId(){return c.state.activeBrowserProfileId;},commitAction(a){c.state=reduceBrowser(c.state,a);return c.state;},ready:Promise.resolve(true)};return c;};
 const rw=createRewind({dir,timers:noTimers,openWindow:({initialURL})=>{let s=createInitialState();s=reduceBrowser(s,{type:'tab.navigate',tabId:s.activeTabId,url:initialURL});opened=make(s,'w3');return opened;}});
 let closing=windowWith(['https://a.test/','https://b.test/','https://c.test/','https://d.test/']);
 const id=(state,url)=>state.tabs.find(t=>t.url===url).id,act=action=>{closing=reduceBrowser(closing,action);};
 for(const tab of closing.tabs)act({type:'tab.update',id:tab.id,patch:{title:'Page '+tab.url.slice(8,9)}});
 act({type:'tab.pin',id:id(closing,'https://b.test/')});act({type:'tab.group.create',tabId:id(closing,'https://d.test/'),name:'Trips',color:'blue'});
 for(const [name,title] of [['b','Bank'],['c','Mum\'s birthday'],['d','Flights']])act({type:'tab.rename',id:id(closing,`https://${name}.test/`),title});
 const names=state=>['a','b','c','d'].map(name=>{const tab=state.tabs.find(t=>t.url===`https://${name}.test/`);return [tab?.customTitle??null,tab?.title];});
 assert.deepEqual(names(closing),[[null,'Page a'],['Bank','Page b'],['Mum\'s birthday','Page c'],['Flights','Page d']]);
 rw.windowClosed('w1',closing);await rw.reopenWindow('w1');
 assert.deepEqual(names(opened.state).map(([name])=>name),names(closing).map(([name])=>name));assert.equal(names(opened.state)[2][1],'Page c');
 rw.dispose();
 // one closed tab, over the log on disk
 const {createClosedLog}=require('../desktop/rewind/closed-log.cjs'),log=createClosedLog({dir,now:()=>1000}),profileId=closing.activeBrowserProfileId,tab=closing.tabs.find(t=>t.url==='https://c.test/');
 log.record(profileId,[entryFromTab(closing,tab)]);log.flush();
 const again=createClosedLog({dir,now:()=>1000}).load(profileId)[0];assert.equal(again.name,'Mum\'s birthday');assert.equal(again.title,'Page c');
 const back=createRewind({dir,now:()=>1000,timers:noTimers,openWindow:()=>null}),window=make(windowWith(['https://a.test/']),'w9');
 const answer=back.handle({type:'rewind.reopen',ids:[again.id]},{state:()=>window.state,dispatch:window.commitAction,windowId:'w9',privateMode:false});
 assert.equal(answer.rewind.ok,true,JSON.stringify(answer));
 assert.equal(window.state.tabs.find(t=>t.url==='https://c.test/').customTitle,'Mum\'s birthday');
 back.dispose();
});

test('15.1: a new name is a new moment; records without one stay as they were, and what is no name is none',()=>{
 let state=windowWith(['https://b.test/']);const tab=state.tabs.find(t=>t.url==='https://b.test/'),profileId=state.activeBrowserProfileId,plain=model.project(state,profileId);
 const payload=model.project(reduceBrowser(state,{type:'tab.rename',id:tab.id,title:'Bank'}),profileId);
 assert.equal('name' in plain.tabs[0],false);assert.equal(payload.tabs[0].name,'Bank');assert.notEqual(model.payloadHash(plain),model.payloadHash(payload));
 const read=name=>model.readCheckpoint({...model.makeCheckpoint({payload,profileId,windowId:'w1',reason:'periodic',label:'',epoch:0,now:()=>1}),tabs:[{...payload.tabs[0],name}]},profileId).tabs[0].name;
 assert.equal(read('Bank'),'Bank');assert.equal(read('x'.repeat(900)).length,300);for(const wrong of [7,{},'',' \u0000 ',null])assert.equal(read(wrong),undefined);
});
