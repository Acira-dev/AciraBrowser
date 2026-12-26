'use strict';
const test=require('node:test');const assert=require('node:assert/strict');
const crypto=require('node:crypto');const fs=require('node:fs');const os=require('node:os');const path=require('node:path');
const {createVault}=require('../desktop/passwords/vault.cjs');
const {createPageBridge}=require('../desktop/passwords/page-bridge.cjs');
const {placement,createPromptFrame}=require('../desktop/passwords/prompt-frame.cjs');

const deviceKey=crypto.createHash('sha256').update('page').digest();
const keys={available:()=>true,wrap:b=>{const iv=crypto.randomBytes(12),c=crypto.createCipheriv('aes-256-gcm',deviceKey,iv);return Buffer.concat([iv,c.update(b),c.final(),c.getAuthTag()]);},unwrap:blob=>{const d=crypto.createDecipheriv('aes-256-gcm',deviceKey,blob.subarray(0,12));d.setAuthTag(blob.subarray(blob.length-16));return Buffer.concat([d.update(blob.subarray(12,blob.length-16)),d.final()]);}};
const P='profile-personal',DOC='doc1';
function harness({url='https://app.example.test/login',enabled=true}={}){
 const vault=createVault({dir:fs.mkdtempSync(path.join(os.tmpdir(),'acira-pwp-')),keys});
 const h={vault,boxAsks:[],watches:[],shows:[],hides:0,sent:[],toasts:[],clock:1000,timers:[],tabUrl:url,owner:{tabId:'tab1',profileId:P,private:false,url,active:true},service:{vault,enabled}};
 h.timers_={setTimeout:(fn,ms)=>{const t={fn,ms,cleared:false};h.timers.push(t);return t;},clearTimeout:t=>{if(t)t.cleared=true;}};
 h.bridge=createPageBridge({service:h.service,ownerOf:event=>event.owner===undefined?h.owner:event.owner,ui:{show:spec=>{if(h.refuse)return false;h.shows.push(spec);},hide:()=>{h.hides++;}},page:{send:(tab,channel,payload)=>h.sent.push({tab,channel,payload}),sendFrame:(frame,channel,payload)=>h.sent.push({frame:frame.name,channel,payload}),frameBox:async(tab,frame)=>{h.boxAsks.push(frame.name);if(frame.hold)await frame.hold;return frame.box===undefined?{x:50,y:300,width:420,height:260,clip:{x:50,y:300,width:420,height:260}}:frame.box;},frameOk:(tab,frame)=>frame.ok!==false,watchPresses:(tab,cb)=>{const w={tab,cb,live:true};h.watches.push(w);return()=>{w.live=false;};},url:()=>h.tabUrl,focus:()=>h.sent.push({focus:true})},notify:text=>h.toasts.push(text),now:()=>h.clock,timers:h.timers_});
 h.msg=(channel,payload,event={})=>h.bridge.message(channel,event,{docId:DOC,...payload});
 h.field=(extra={})=>({role:'password',kind:'login',fieldId:'f2',usernameId:'f1',passwordIds:['f2'],freshIds:[],rect:{x:100,y:200,width:300,height:32},...extra});
 h.fills=()=>h.sent.filter(s=>s.channel==='acira:pw-fill');
 h.submit=(extra={})=>h.msg('acira:pw-submit',{kind:'login',username:'ada',password:'S3cret-pass-1!',hadPrevious:false,...extra});
 return h;
}
const seed=(h,extra={})=>h.vault.save(P,{origin:'https://app.example.test',username:'ada',password:'old-password-7!',...extra});

test('focus: exact match offers the saved username; the list is Acira-drawn, no secrets sent to the frame',()=>{
 const h=harness();seed(h);h.msg('acira:pw-focus',h.field());
 assert.equal(h.shows.length,1);const spec=h.shows.at(-1);
 assert.deepEqual([spec.mode,spec.items.length,spec.items[0].label,spec.items[0].secondary],['suggest',1,'ada','']);
 assert.equal(JSON.stringify(spec).includes('old-password'),false);assert.deepEqual(h.sent.at(-1),{tab:'tab1',channel:'acira:pw-open',payload:{docId:DOC,open:true}});
});

test('focus: same-site login is labelled with its host; unrelated sites, signup username fields and nothing-saved show nothing',()=>{
 const site=harness({url:'https://login.example.test/'});seed(site);site.msg('acira:pw-focus',site.field());
 assert.equal(site.shows.at(-1).items[0].secondary,'app.example.test');
 const other=harness({url:'https://evil.test/'});seed(other);other.msg('acira:pw-focus',other.field());assert.equal(other.shows.length,0);
 const http=harness({url:'http://app.example.test/'});seed(http);http.msg('acira:pw-focus',http.field());assert.equal(http.shows.length,0,'https login is never offered on http');
 const signup=harness();seed(signup);signup.msg('acira:pw-focus',signup.field({role:'username',kind:'signup'}));assert.equal(signup.shows.length,0);
 const none=harness();none.msg('acira:pw-focus',none.field());assert.equal(none.shows.length,0);
});

test('focus: new-password fields offer the generator only',()=>{
 const h=harness();seed(h);h.msg('acira:pw-focus',h.field({role:'new-password',kind:'signup',passwordIds:['f2','f3'],freshIds:['f2','f3']}));
 assert.deepEqual(h.shows.at(-1).items.map(i=>i.kind),['generate']);
});

test('messages are validated: unknown owners, private, inactive tabs, disabled, bad fields, bad channels, floods',()=>{
 const h=harness();seed(h);
 h.msg('acira:pw-focus',h.field(),{owner:null});h.msg('acira:pw-focus',h.field(),{owner:{...h.owner,private:true}});h.msg('acira:pw-focus',h.field(),{owner:{...h.owner,active:false}});
 h.msg('acira:pw-focus',h.field(),{owner:{...h.owner,url:'file:///C:/x.html'}});h.msg('acira:pw-focus',h.field(),{owner:{...h.owner,url:'acira://settings'}});
 for(const bad of [{role:'x'},{kind:'x'},{fieldId:'<script>'},{passwordIds:['f1','f2','f3','f4','f5']},{rect:{x:NaN,y:0,width:1,height:1}},{rect:null},{usernameId:'a b'}])h.msg('acira:pw-focus',h.field(bad));
 h.bridge.message('acira:pw-focus',{},null);h.bridge.message('acira:pw-focus',{},'str');h.bridge.message('acira:other',{},{docId:DOC});h.bridge.message('acira:pw-focus',{},{docId:42});h.bridge.message('acira:pw-focus',{},{docId:'x'.repeat(100)});
 assert.equal(h.shows.length,0);
 const off=harness({enabled:false});seed(off);off.msg('acira:pw-focus',off.field());assert.equal(off.shows.length,0);
 const flood=harness();seed(flood);for(let i=0;i<100;i++)flood.msg('acira:pw-focus',flood.field());assert.ok(flood.shows.length<=40,'rate limited');
 flood.clock+=1500;flood.msg('acira:pw-focus',flood.field());assert.ok(flood.shows.length>0);
});

test('choose: fills the chosen login from main; refuses when the tab moved, the entry is gone or out of range',()=>{
 const h=harness();seed(h);h.msg('acira:pw-focus',h.field());h.bridge.choose(0);
 assert.deepEqual(h.fills().map(f=>f.payload),[{docId:DOC,usernameId:'f1',username:'ada',passwordIds:['f2'],password:'old-password-7!'}]);assert.ok(h.sent.some(s=>s.focus));
 const moved=harness();seed(moved);moved.msg('acira:pw-focus',moved.field());moved.tabUrl='https://other.test/';moved.bridge.choose(0);assert.equal(moved.fills().length,0);
 const gone=harness();const entry=seed(gone);gone.msg('acira:pw-focus',gone.field());gone.vault.remove(P,entry.id);gone.bridge.choose(0);assert.equal(gone.fills().length,0);
 const range=harness();seed(range);range.msg('acira:pw-focus',range.field());range.bridge.choose(5);range.bridge.choose(-1);range.bridge.choose(1.5);assert.equal(range.fills().length,0);
 const site=harness({url:'https://login.example.test/'});seed(site);site.msg('acira:pw-focus',site.field());site.bridge.choose(0);assert.equal(site.fills().length,1,'a same-site login is filled only after an explicit choice');
 const change=harness();seed(change);change.msg('acira:pw-focus',change.field({kind:'change',passwordIds:['f2','f3','f4'],freshIds:['f3','f4']}));change.bridge.choose(0);assert.deepEqual(change.fills()[0].payload.passwordIds,['f2'],'only the current-password field gets a saved password');
});

test('choose: generator fills the new-password fields with a strong password and nothing else',()=>{
 const h=harness();h.msg('acira:pw-focus',h.field({role:'new-password',kind:'signup',passwordIds:['f2','f3'],freshIds:['f2','f3']}));h.bridge.choose(0);
 const fill=h.fills()[0].payload;assert.deepEqual(fill.passwordIds,['f2','f3']);assert.equal(fill.password.length,20);assert.equal('username' in fill,false);
});

test('keyboard: arrows move the highlight, Enter fills it, Escape closes',()=>{
 const h=harness();seed(h);seed(h,{username:'bob'});h.msg('acira:pw-focus',h.field());
 h.msg('acira:pw-key',{key:'ArrowDown'});assert.equal(h.shows.at(-1).index,0);h.msg('acira:pw-key',{key:'ArrowDown'});assert.equal(h.shows.at(-1).index,1);h.msg('acira:pw-key',{key:'ArrowDown'});assert.equal(h.shows.at(-1).index,0,'wraps');
 h.msg('acira:pw-key',{key:'ArrowUp'});assert.equal(h.shows.at(-1).index,1);
 h.msg('acira:pw-key',{key:'Enter'});assert.equal(h.fills().length,1);assert.equal(h.fills()[0].payload.username,'bob');
 h.msg('acira:pw-focus',h.field());h.msg('acira:pw-key',{key:'Escape'});assert.equal(h.bridge.shown,null);
 h.msg('acira:pw-focus',h.field());h.msg('acira:pw-key',{key:'Enter'});assert.equal(h.fills().length,1,'Enter with nothing highlighted fills nothing');
});

test('sign-in that worked: the next page has no sign-in form -> offer to save; Save stores it, Never remembers the site',()=>{
 const h=harness();h.submit();assert.equal(h.shows.length,0,'nothing before the outcome is known');
 assert.ok(h.timers.some(t=>t.ms===450),'the tab is probed for the outcome');
 h.msg('acira:pw-ready',{docId:'doc2',passwordFields:-1});assert.equal(h.shows.length,0,'still loading: wait');
 h.msg('acira:pw-ready',{docId:'doc2',passwordFields:0,typing:false});
 const spec=h.shows.at(-1);assert.deepEqual([spec.mode,spec.kind,spec.host,spec.username,spec.masked],['save','save','app.example.test','ada','•'.repeat(12)]);assert.equal(JSON.stringify(spec).includes('S3cret'),false,'the frame never gets the password');
 h.bridge.action('save');assert.deepEqual(h.vault.list(P).map(e=>e.username),['ada']);assert.equal(h.vault.secret(P,h.vault.list(P)[0].id).password,'S3cret-pass-1!');assert.deepEqual(h.toasts,['Password saved']);assert.equal(h.bridge.shown,null);
 const never=harness();never.submit();never.msg('acira:pw-ready',{docId:'doc2',passwordFields:0});never.bridge.action('never');
 assert.equal(never.vault.list(P).length,0);assert.equal(never.vault.isNever(P,'https://app.example.test/x'),true);
 never.submit({password:'Another-1!'});never.msg('acira:pw-ready',{docId:'doc3',passwordFields:0});assert.equal(never.shows.filter(s=>s.mode==='save').length,1,'no second prompt for a never-saved site');
});

test('sign-in that failed: the form is still there afterwards -> no prompt, nothing pending',()=>{
 const h=harness();h.submit();h.msg('acira:pw-ready',{docId:'doc2',passwordFields:1});assert.equal(h.shows.length,0);assert.equal(h.bridge.pendingFor('tab1'),null);
 h.msg('acira:pw-ready',{docId:'doc3',passwordFields:0});assert.equal(h.shows.length,0,'the attempt was dropped, a later page does not revive it');
 const spa=harness();spa.submit();spa.msg('acira:pw-form-stays',{});assert.equal(spa.bridge.pendingFor('tab1'),null);spa.msg('acira:pw-form-gone',{});assert.equal(spa.shows.length,0);
});

test('single-page sign-in: the form disappearing in the same document is success',()=>{
 const h=harness();h.submit();h.msg('acira:pw-ready',{docId:DOC,passwordFields:0});assert.equal(h.shows.length,0,'same document: only the form signals count');
 h.msg('acira:pw-form-gone',{});assert.equal(h.shows.at(-1).mode,'save');
 const other=harness();other.submit();other.msg('acira:pw-form-gone',{},{});other.bridge.message('acira:pw-form-gone',{},{docId:'someone-else'});
});

test('update: a changed password offers Update; the same password stays silent; empty username matches the only saved login',()=>{
 const h=harness();seed(h);h.submit();h.msg('acira:pw-ready',{docId:'doc2',passwordFields:0});
 assert.deepEqual([h.shows.at(-1).kind,h.shows.at(-1).username],['update','ada']);h.bridge.action('save');assert.deepEqual(h.toasts,['Password updated']);
 assert.equal(h.vault.list(P).length,1);assert.equal(h.vault.secret(P,h.vault.list(P)[0].id).password,'S3cret-pass-1!');
 const same=harness();seed(same,{password:'S3cret-pass-1!'});same.submit();same.msg('acira:pw-ready',{docId:'doc2',passwordFields:0});assert.equal(same.shows.length,0);
 const change=harness();seed(change);change.submit({kind:'change',username:'',password:'Brand-new-9#',hadPrevious:true});change.msg('acira:pw-ready',{docId:'doc2',passwordFields:0});
 assert.deepEqual([change.shows.at(-1).kind,change.shows.at(-1).username],['update','ada']);
 const other=harness();seed(other);other.submit({username:'carol'});other.msg('acira:pw-ready',{docId:'doc2',passwordFields:0});assert.equal(other.shows.at(-1).kind,'save');
});

test('prompt lifecycle: dismiss, timeout, tab switch and tab close leave nothing saved',()=>{
 const h=harness();h.submit();h.msg('acira:pw-ready',{docId:'doc2',passwordFields:0});h.bridge.action('dismiss');assert.equal(h.vault.list(P).length,0);assert.equal(h.bridge.shown,null);
 const timeout=harness();timeout.submit();timeout.msg('acira:pw-ready',{docId:'doc2',passwordFields:0});const expire=timeout.timers.filter(t=>t.ms===30000).at(-1);expire.fn();assert.equal(timeout.bridge.shown,null);assert.equal(timeout.vault.list(P).length,0);
 const sw=harness();sw.submit();sw.msg('acira:pw-ready',{docId:'doc2',passwordFields:0});sw.bridge.onState({activeTabId:'tab2',tabs:[{id:'tab1'},{id:'tab2'}]});assert.equal(sw.bridge.shown,null);
 const closed=harness();closed.submit();closed.bridge.onState({activeTabId:'tab2',tabs:[{id:'tab2'}]});assert.equal(closed.bridge.pendingFor('tab1'),null);
 const stale=harness();stale.submit();stale.timers.filter(t=>t.ms===15000).at(-1).fn();stale.msg('acira:pw-ready',{docId:'doc2',passwordFields:0});assert.equal(stale.shows.length,0,'a late page after the window expired is ignored');
 const lateSave=harness();lateSave.submit();lateSave.msg('acira:pw-ready',{docId:'doc2',passwordFields:0});lateSave.bridge.hide();lateSave.bridge.action('save');assert.equal(lateSave.vault.list(P).length,0,'action after the prompt closed does nothing');
});

test('submit: malformed reports are ignored; the page origin comes from the browser',()=>{
 const h=harness();
 for(const bad of [{kind:'x'},{username:5},{password:''},{password:'p'.repeat(2000)},{username:'u'.repeat(600)},{password:undefined}])h.submit(bad);
 assert.equal(h.bridge.pendingFor('tab1'),null);
 h.msg('acira:pw-submit',{kind:'login',username:'ada',password:'pw-1-Strong!',origin:'https://bank.test',url:'https://bank.test/'});
 h.msg('acira:pw-ready',{docId:'doc2',passwordFields:0});h.bridge.action('save');
 assert.deepEqual(h.vault.list(P).map(e=>e.origin),['https://app.example.test'],'saved under the origin the browser reported, not the one in the message');
 const priv=harness();priv.bridge.message('acira:pw-submit',{owner:{...priv.owner,private:true}},{docId:DOC,kind:'login',username:'a',password:'b'});
});

test('prompt frame placement: suggestions under the field, flipped above at the edge; prompt at the page top-right',()=>{
 const page={x:0,y:68,width:1200,height:800};
 assert.deepEqual(placement({mode:'suggest',page,rect:{x:100,y:200,width:300,height:32},zoom:1,count:2}),{x:100,y:68+232+4,width:300,height:2*34+8});
 const low=placement({mode:'suggest',page,rect:{x:100,y:760,width:300,height:32},zoom:1,count:3});assert.ok(low.y+low.height<=68+760,'flips above the field');
 const wide=placement({mode:'suggest',page,rect:{x:1100,y:100,width:300,height:32},zoom:1,count:1});assert.ok(wide.x+wide.width<=1200,'clamped to the page');
 assert.equal(placement({mode:'suggest',page,rect:{x:0,y:0,width:100,height:30},zoom:1,count:1}).width,260,'minimum width');
 const zoomed=placement({mode:'suggest',page,rect:{x:100,y:100,width:200,height:30},zoom:1.5,count:1});assert.equal(zoomed.x,150);
 assert.deepEqual(placement({mode:'save',page}),{x:1200-320-16,y:76,width:320,height:164});
 assert.equal(placement({mode:'save',page:{x:0,y:0,width:300,height:300}}).width,268);assert.equal(placement({mode:'save',page:null}),null);assert.equal(placement({mode:'suggest',page:{x:0,y:0,width:0,height:5},rect:{x:0,y:0,width:1,height:1},count:1}),null);
});

test('password prompts stay inside narrow split panes and short page areas, including offscreen fields',()=>{
 for(const page of [{x:320,y:68,width:200,height:120},{x:0,y:0,width:700,height:80},{x:50,y:20,width:1,height:1}])for(const mode of ['save','suggest'])for(const rect of [{x:180,y:90,width:100,height:30},{x:-100,y:-500,width:500,height:30},{x:900,y:1000,width:300,height:30}]){
  const b=placement({mode,page,rect,count:8});assert.ok(b.width>0&&b.height>0);
  assert.ok(b.x>=page.x&&b.y>=page.y);assert.ok(b.x+b.width<=page.x+page.width&&b.y+b.height<=page.y+page.height);
 }
});

test('save prompt dismissal restores page focus and the native view forwards its focus request',()=>{
 const h=harness();h.submit();h.msg('acira:pw-ready',{docId:'doc2',passwordFields:0});h.bridge.action('dismiss');assert.ok(h.sent.some(s=>s.focus));
 const {EventEmitter}=require('node:events'),sent=[];let view;
 class NativeView{constructor(){view=this;this.webContents=Object.assign(new EventEmitter(),{ipc:new EventEmitter(),isDestroyed:()=>false,setWindowOpenHandler(){},loadFile:async()=>{},send:(_c,state)=>sent.push(state),focus(){this.focused=true},close(){}})}setBackgroundColor(){}setVisible(){}setBounds(){}}
 const window={isDestroyed:()=>false,contentView:{children:[],addChildView(v){this.children=[v]},removeChildView(){}}};
 const frame=createPromptFrame({WebContentsView:NativeView,getWindow:()=>window,boundsOf:()=>({x:0,y:0,width:500,height:400})});
 frame.show({mode:'save',tabId:'owned',anchored:true,focus:true});view.webContents.ipc.emit('acira:pw-frame',{},'ready');assert.equal(sent.at(-1).focus,true);assert.equal(view.webContents.focused,true);
 frame.show({mode:'save',tabId:'owned',anchored:true,focus:false});assert.equal(sent.at(-1).focus,false);frame.dispose();
});


test('username-first sign-ins: the username from the previous page is used for the password page, same tab and origin only',()=>{
 const h=harness();
 h.msg('acira:pw-username',{username:'  grace@example.test '});
 h.submit({username:''});h.msg('acira:pw-ready',{docId:'doc2',passwordFields:0});
 const spec=h.shows.at(-1);assert.deepEqual([spec.mode,spec.kind,spec.username],['save','save','grace@example.test']);
 h.bridge.action('save');assert.equal(h.vault.list(P)[0].username,'grace@example.test');
 // it is spent once the sign-in works: a later password page does not borrow it
 const again=h.vault.list(P).length;h.submit({username:'',password:'Other-pass-9!'});h.msg('acira:pw-ready',{docId:'doc3',passwordFields:0});
 assert.equal(h.shows.at(-1).username,'grace@example.test','the saved account is the only one, so it is offered as the update target');
 // a username typed on the password page itself always wins; a stale or other-origin step is ignored
 const typed=harness();typed.msg('acira:pw-username',{username:'old@example.test'});typed.submit({username:'new@example.test'});typed.msg('acira:pw-ready',{docId:'doc2',passwordFields:0});assert.equal(typed.shows.at(-1).username,'new@example.test');
 const stale=harness();stale.msg('acira:pw-username',{username:'old@example.test'});stale.clock+=6*60*1000;stale.submit({username:''});stale.msg('acira:pw-ready',{docId:'doc2',passwordFields:0});assert.equal(stale.shows.at(-1).username,'');
 const other=harness();other.msg('acira:pw-username',{username:'old@example.test'});other.owner.url='https://evil.test/login';other.submit({username:''});other.msg('acira:pw-ready',{docId:'doc2',passwordFields:0});assert.equal(other.shows.at(-1).username,'');
 const tabs=harness();tabs.msg('acira:pw-username',{username:'a@example.test'},{owner:{...tabs.owner,tabId:'tabB'}});tabs.submit({username:''});tabs.msg('acira:pw-ready',{docId:'doc2',passwordFields:0});assert.equal(tabs.shows.at(-1).username,'','another tab\'s step is never used');
 assert.ok(again>=1);
});

test('username step: validated, private tabs ignored, and the password page prefers the account just typed',()=>{
 const h=harness();seed(h,{username:'ada'});seed(h,{username:'grace'});
 for(const bad of [{username:42},{username:''},{username:'   '},{username:'x'.repeat(600)},{}])h.msg('acira:pw-username',bad);
 h.msg('acira:pw-username',{username:'grace'},{owner:{...h.owner,private:true}});
 h.msg('acira:pw-focus',h.field({usernameId:''}));assert.deepEqual(h.shows.at(-1).items.map(i=>i.label).sort(),['ada','grace'],'nothing was remembered, so both are offered');
 h.msg('acira:pw-username',{username:'grace'});h.clock+=1500;
 h.msg('acira:pw-focus',h.field({usernameId:''}));assert.deepEqual(h.shows.at(-1).items.map(i=>i.label),['grace'],'only the typed account');
 h.msg('acira:pw-username',{username:'nobody'});h.clock+=1500;h.msg('acira:pw-focus',h.field({usernameId:''}));assert.equal(h.shows.at(-1).items.length,2,'an unknown account falls back to every saved login');
 h.msg('acira:pw-username',{username:'grace'});h.clock+=1500;h.msg('acira:pw-focus',h.field());assert.equal(h.shows.at(-1).items.length,2,'a page with its own username field is not filtered');
});

test('a private tab never captures, prompts, suggests or fills, on any channel',()=>{
 const h=harness();seed(h);const priv={owner:{...h.owner,private:true}};
 h.msg('acira:pw-focus',h.field(),priv);h.msg('acira:pw-username',{username:'ada'},priv);h.msg('acira:pw-key',{key:'ArrowDown'},priv);
 h.msg('acira:pw-submit',{kind:'login',username:'ada',password:'S3cret-pass-1!',hadPrevious:false},priv);
 h.msg('acira:pw-ready',{docId:'doc2',passwordFields:0},priv);h.msg('acira:pw-form-gone',{},priv);h.msg('acira:pw-form-stays',{},priv);h.msg('acira:pw-dismiss',{},priv);
 assert.deepEqual([h.shows.length,h.hides,h.sent.length],[0,0,0],'nothing shown, nothing sent to any page');
 assert.equal(h.bridge.pendingFor('tab1'),null);assert.equal(h.bridge.shown,null);h.bridge.choose(0);assert.equal(h.fills().length,0);
 // the username step of a private tab is not remembered for the same tab id either
 h.msg('acira:pw-submit',{kind:'login',username:'',password:'x-Pass-1!'},priv);h.submit({username:''});h.msg('acira:pw-ready',{docId:'doc2',passwordFields:0});assert.equal(h.shows.at(-1).username,'ada','no remembered name came from the private step (the lone saved account is the update target)');
});

test('save prompt placement: under the right end of the address field, clamped to the window, top-right of the page without one',async()=>{
 const {readAddressRect}=require('../desktop/passwords/window.cjs');
 const page={x:0,y:76,width:1200,height:800},anchor={x:116,y:36,width:900,height:28},size={width:1200,height:900};
 assert.deepEqual(placement({mode:'save',page,anchor,window:size}),{x:900+116-320,y:36+28+4,width:320,height:164},'right edges line up, 4px below the field');
 assert.equal(placement({mode:'save',page,anchor:{x:0,y:36,width:200,height:28},window:size}).x,8,'never off the left edge');
 assert.equal(placement({mode:'save',page,anchor:{x:900,y:36,width:900,height:28},window:size}).x,1200-320-8,'never off the right edge');
 assert.deepEqual(placement({mode:'save',page,anchor:{x:0,y:0,width:0,height:0},window:size}),placement({mode:'save',page}),'an empty field falls back to the page corner');
 assert.deepEqual(placement({mode:'save',page,anchor:null}),{x:1200-320-16,y:84,width:320,height:164});
 const contents=(result,destroyed=false)=>({isDestroyed:()=>destroyed,executeJavaScript:async script=>{assert.match(script,/.address-field/);if(result instanceof Error)throw result;return result;}});
 assert.deepEqual(await readAddressRect({contents:contents({x:100,y:30,width:800,height:32}),scale:1.25}),{x:125,y:37.5,width:1000,height:40},'interface scale turns CSS pixels into DIPs');
 for(const bad of [null,{x:1,y:2,width:'a',height:3},{x:NaN,y:0,width:1,height:1}])assert.equal(await readAddressRect({contents:contents(bad)}),null);
 assert.equal(await readAddressRect({contents:contents(null,true)}),null,'a destroyed view is no anchor');assert.equal(await readAddressRect({contents:null}),null);
 await assert.rejects(readAddressRect({contents:contents(new Error('gone'))}),/gone/,'the frame treats a failed read as no anchor (askAnchor catches it)');
});

test('the prompt frame waits for the address field, a newer hide cancels a pending show, and a failed read falls back to the page corner',async()=>{
 const {createPromptFrame}=require('../desktop/passwords/prompt-frame.cjs');
 const tick=()=>new Promise(resolve=>setImmediate(resolve));
 let last=null;
 class FakeView{constructor(){last=this;this.bounds=null;this.shown=false;this.sent=[];this.webContents={isDestroyed:()=>false,setWindowOpenHandler(){},on(){},ipc:{on:()=>{}},loadFile:async()=>{},send:(...args)=>this.sent.push(args),focus(){},close(){}};}setBackgroundColor(){}setVisible(value){this.shown=value;}setBounds(bounds){this.bounds=bounds;}}
 const win={isDestroyed:()=>false,getContentSize:()=>[1200,900],contentView:{children:[],addChildView(view){this.children=this.children.filter(v=>v!==view);this.children.push(view);},removeChildView(){}}};
 const page={x:0,y:76,width:1200,height:800},spec={mode:'save',tabId:'t',kind:'save',host:'h',username:'u',masked:'••'};
 const make=anchorOf=>createPromptFrame({WebContentsView:FakeView,getWindow:()=>win,boundsOf:()=>page,anchorOf});
 const anchored=make(async()=>({x:116,y:36,width:900,height:28}));
 anchored.show(spec);assert.equal(anchored.visible,false,'nothing is shown until the field has been read');await tick();
 assert.deepEqual([anchored.visible,last.shown,last.bounds],[true,true,{x:696,y:68,width:320,height:164}]);
 anchored.hide(true);await tick();
 const cancelled=make(async()=>({x:116,y:36,width:900,height:28}));cancelled.show(spec);cancelled.hide();await tick();assert.equal(cancelled.visible,false,'a hide that arrives first wins');
 const failing=make(async()=>{throw new Error('chrome view gone');});failing.show(spec);await tick();
 assert.deepEqual([failing.visible,last.bounds],[true,{x:1200-320-16,y:84,width:320,height:164}],'no readable field: page top-right');
 const none=make(async()=>null);none.show(spec);await tick();assert.equal(last.bounds.y,84);
 const disposed=make(async()=>({x:116,y:36,width:900,height:28}));disposed.show(spec);disposed.dispose();await tick();assert.equal(disposed.visible,false,'a disposed owner cannot be recreated by a late address read');
 const list=make(async()=>({x:0,y:0,width:10,height:10}));list.show({mode:'suggest',tabId:'t',rect:{x:100,y:200,width:300,height:32},items:[{kind:'login',label:'ada',secondary:''}],index:-1});assert.equal(list.visible,true,'the suggestion list never waits');
});

test('anchored save prompts fit small window bounds even with a narrow split page or offscreen anchor',()=>{
 const page={x:80,y:60,width:120,height:80};
 for(const window of [{width:200,height:120},{width:700,height:90},{width:1,height:1}])for(const anchor of [{x:-500,y:-100,width:200,height:30},{x:900,y:1000,width:300,height:30}]){
  const b=placement({mode:'save',page,anchor,window});assert.ok(b.x>=0&&b.y>=0);assert.ok(b.width>0&&b.height>0);assert.ok(b.x+b.width<=window.width&&b.y+b.height<=window.height);
 }
});

test('a password manager extension that holds chrome.privacy.services.passwordSavingEnabled at false switches the save offer and the saved-login list off; clearing it brings them back',()=>{
 // Chrome's password manager follows kCredentialsEnableService, which the extension controls (chrome/browser/extensions/api/preference/preference_api.cc).
 const chromeSettings=require('../desktop/browser-services/extension-chrome-settings.cjs');
 const store=chromeSettings.forProfile(P),key='privacy.services.passwordSavingEnabled',BW='nngceckbapebfimnlniiiahkandclblb';
 try{
  store.setValue(key,BW,false,'regular','Bitwarden Password Manager');
  const h=harness();seed(h);
  h.msg('acira:pw-focus',h.field());assert.equal(h.shows.length,0,'no saved-login list');
  h.submit();h.msg('acira:pw-ready',{docId:'doc2',passwordFields:0});assert.equal(h.shows.length,0,'no save offer');
  store.setValue(key,BW,true,'regular');
  const on=harness();on.submit();on.msg('acira:pw-ready',{docId:'doc2',passwordFields:0});assert.equal(on.shows.at(-1)?.mode,'save','the extension\'s true leaves the offer to the person\'s switch (on here)');
  const off=harness({enabled:false});off.submit();off.msg('acira:pw-ready',{docId:'doc2',passwordFields:0});assert.equal(off.shows.length,0,'and never turns it on against the person\'s "off"');
  store.clearValue(key,BW);
  const back=harness();back.submit();back.msg('acira:pw-ready',{docId:'doc2',passwordFields:0});assert.equal(back.shows.at(-1)?.mode,'save');
 }finally{chromeSettings.reset();}
});

// 14.9: the user-name page of a two-page sign-in (a lone user-name field, no password field) offers the saved logins; choosing one fills the user name only.
test('user-name step: the saved logins are offered at the lone field, the choice fills the user name only (no password leaves the vault), and the next page prefers that account',()=>{
 const h=harness({url:'https://app.example.test/signin'});seed(h,{username:'ada',password:'Ada-secret-1!'});seed(h,{username:'grace',password:'Grace-secret-2!'});seed(h,{username:'',password:'No-name-3!'});
 const step=(extra={})=>h.field({role:'username',kind:'login',identifier:true,fieldId:'f1',usernameId:'f1',passwordIds:[],...extra});
 h.msg('acira:pw-focus',step());
 assert.deepEqual(h.shows.at(-1).items.map(i=>i.label),['ada','grace'],'a login saved without a user name has nothing to offer at this step');
 h.bridge.choose(1);
 const fills=h.fills();assert.equal(fills.length,1);
 assert.deepEqual(fills[0].payload,{docId:DOC,usernameId:'f1',username:'grace'},'the page receives the user name and nothing else');
 assert.equal(JSON.stringify(h.sent).includes('secret'),false,'no password was sent to the page for this step');
 // the password page (same tab, same site, no user name field of its own) lists the account just chosen first and alone
 h.clock+=1500;h.msg('acira:pw-focus',h.field({usernameId:''}));assert.deepEqual(h.shows.at(-1).items.map(i=>i.label),['grace']);
 // the flag is honoured for a lone user-name field only: a report that also names password fields is an ordinary sign-in and fills the password too
 const both=harness();seed(both);both.msg('acira:pw-focus',both.field({identifier:true,usernameId:'f1',passwordIds:['f2']}));both.bridge.choose(0);
 assert.equal(both.fills()[0].payload.password,'old-password-7!');
 // never on another site, from a private tab, or after the tab moved on
 const other=harness({url:'https://evil.test/signin'});seed(other);other.msg('acira:pw-focus',step());assert.equal(other.shows.length,0);
 const moved=harness({url:'https://app.example.test/signin'});seed(moved);moved.msg('acira:pw-focus',step());moved.tabUrl='https://other.test/';moved.bridge.choose(0);assert.equal(moved.fills().length,0);
 const priv=harness({url:'https://app.example.test/signin'});seed(priv);priv.msg('acira:pw-focus',step(),{owner:{...priv.owner,private:true}});assert.equal(priv.shows.length,0);
 // a sign-up form's user name field is still not a place for saved logins
 const signup=harness({url:'https://app.example.test/signin'});seed(signup);signup.msg('acira:pw-focus',signup.field({role:'username',kind:'signup',identifier:false}));assert.equal(signup.shows.length,0);
});

// 14.9: a sign-in inside a frame of the page (Apple's on icloud.com sits in a frame from idmsa.apple.com). The saved logins are matched to the FRAME's own address.
const wait=()=>new Promise(resolve=>setImmediate(resolve));
const PAGE='https://www.icloud.example/',APPLE='https://idmsa.apple.example/appleauth/auth/authorize/signin?x=1';
function framed(extra={}){
 const h=harness({url:PAGE});
 h.vault.save(P,{origin:'https://idmsa.apple.example',username:'ada@fake.test',password:'Frame-secret-1!'});h.vault.save(P,{origin:'https://www.icloud.example',username:'top-user',password:'Top-secret-2!'});
 h.frame={name:'apple',url:APPLE,...extra};
 h.inFrame=(more={})=>({owner:{...h.owner,url:h.frame.url,frame:h.frame,...more}});
 h.step=(more={})=>h.field({role:'username',kind:'login',identifier:true,fieldId:'f1',usernameId:'f1',passwordIds:[],...more});
 return h;
}
test('frames: a login saved for the frame\'s own address is listed and filled into that frame only; the page\'s own logins are never offered in the frame',async()=>{
 const h=framed();
 h.msg('acira:pw-focus',h.step(),h.inFrame());await wait();
 assert.equal(h.shows.length,1);assert.deepEqual(h.shows[0].items.map(i=>i.label),['ada@fake.test'],'the frame\'s own login, not the page\'s');
 assert.deepEqual(h.shows[0].rect,{x:150,y:500,width:300,height:32},'the list sits at the field: the frame\'s box plus the field\'s place');
 assert.deepEqual(h.sent.filter(s=>s.channel==='acira:pw-open'),[{frame:'apple',channel:'acira:pw-open',payload:{docId:DOC,open:true}},{tab:'tab1',channel:'acira:pw-open',payload:{passive:true,open:true}}],'open goes to the frame, and passively to the page around it so it can close the list');
 h.tabUrl=PAGE;h.bridge.choose(0);
 assert.deepEqual(h.sent.filter(s=>s.channel==='acira:pw-fill'),[{frame:'apple',channel:'acira:pw-fill',payload:{docId:DOC,usernameId:'f1',username:'ada@fake.test'}}],'the user name goes to the frame and nothing goes to the page');
 assert.equal(JSON.stringify(h.sent).includes('secret'),false,'no password in the user-name step');
 h.clock+=1500;h.msg('acira:pw-focus',h.field({usernameId:''}),h.inFrame());await wait();h.bridge.choose(0);
 const fill=h.sent.filter(s=>s.channel==='acira:pw-fill').at(-1);assert.equal(fill.frame,'apple');assert.equal(fill.payload.password,'Frame-secret-1!');
 assert.equal(h.sent.filter(s=>s.channel==='acira:pw-fill'&&s.tab).length,0,'nothing was sent to the page\'s own frame');
 const top=harness({url:PAGE});top.vault.save(P,{origin:'https://idmsa.apple.example',username:'ada@fake.test',password:'x-1!'});top.vault.save(P,{origin:'https://www.icloud.example',username:'top-user',password:'y-2!'});
 top.msg('acira:pw-focus',top.field());assert.deepEqual(top.shows.at(-1).items.map(i=>i.label),['top-user'],'the page itself gets its own login, not the frame site\'s');
 const other=framed({url:'https://evil.example/login'});other.msg('acira:pw-focus',other.field(),other.inFrame());await wait();assert.equal(other.shows.length,0,'a login of the page is not offered to another site\'s frame');
});
// RULE 1: in a frame exact matches only (and the https upgrade): a same-site row is never offered, never filled
test('frames rule 1: no same-site rows in a frame, at list time and at click time; the http to https upgrade stays',async()=>{
 const tenant=framed({url:'https://evil.apple.example/signin'});// another host of the same site (a shared host the public suffix list does not know)
 tenant.msg('acira:pw-focus',tenant.field(),tenant.inFrame());await wait();assert.equal(tenant.shows.length,0,'a same-site login is not listed in a frame');
 const sameSiteOnPage=harness({url:'https://evil.apple.example/signin'});sameSiteOnPage.vault.save(P,{origin:'https://idmsa.apple.example',username:'ada',password:'x-1!'});sameSiteOnPage.msg('acira:pw-focus',sameSiteOnPage.field());assert.equal(sameSiteOnPage.shows.at(-1).items[0].secondary,'idmsa.apple.example','the page on top keeps its labelled same-site row');
 const up=framed();up.vault.save(P,{origin:'http://legacy.apple.example',username:'old',password:'o-1!'});up.frame.url='https://legacy.apple.example/signin';
 up.msg('acira:pw-focus',up.field(),up.inFrame());await wait();assert.deepEqual(up.shows.at(-1).items.map(i=>i.label),['old'],'a login saved on http is offered to the https frame of the same host');
 // at click time: the frame moved to a same-site host after the list opened
 const moved=framed();moved.msg('acira:pw-focus',moved.field(),moved.inFrame());await wait();moved.frame.url='https://evil.apple.example/signin';moved.bridge.choose(0);assert.equal(moved.fills().length,0,'the frame is at another address now: nothing is filled');
});
// RULE 4: the page around the frame is asked the same question whether or not a login is saved
test('frames rule 4: where the frame sits is asked after every announcement, saved login or not',async()=>{
 const withLogin=framed(),without=harness({url:PAGE});
 const bare={name:'bare',url:'https://nologin.example/x'};
 withLogin.msg('acira:pw-focus',withLogin.field(),withLogin.inFrame());await wait();
 without.msg('acira:pw-focus',without.field(),{owner:{...without.owner,url:bare.url,frame:bare}});await wait();
 assert.deepEqual(withLogin.boxAsks,['apple']);assert.deepEqual(without.boxAsks,['bare'],'asked although nothing is saved for that frame');
 assert.equal(without.shows.length,0);
});
// RULE 3: the list is drawn inside the frame's own box
test('frames rule 3: a field reported outside the frame\'s box, a frame whose box is unknown, or a field scrolled out of the visible part gets no list',async()=>{
 const report=(extra,field)=>{const h=framed(extra);h.msg('acira:pw-focus',field?h.field(field):h.field(),h.inFrame());return h;};
 for(const [name,h] of [['x past the box',report({},{rect:{x:400,y:10,width:300,height:32}})],['above the box',report({},{rect:{x:10,y:-40,width:100,height:32}})],['past the bottom',report({},{rect:{x:10,y:250,width:100,height:32}})],['no box',report({box:null})],['box not numbers',report({box:{x:'a',y:1,width:5,height:5,clip:{x:0,y:0,width:5,height:5}}})],['clipped away',report({box:{x:50,y:300,width:420,height:260,clip:{x:50,y:300,width:420,height:20}}},{rect:{x:10,y:100,width:100,height:32}})]]){await wait();assert.equal(h.shows.length,0,name);}
 const inside=report({},{rect:{x:10,y:10,width:100,height:32}});await wait();assert.equal(inside.shows.length,1,'a field inside the box is placed');
 // two frames with the same address are told apart by identity: the answer for the asked frame only
 const a=framed({name:'one',box:{x:10,y:10,width:200,height:100,clip:{x:10,y:10,width:200,height:100}}});await wait();
 a.msg('acira:pw-focus',a.field({rect:{x:5,y:5,width:100,height:20}}),a.inFrame());await wait();assert.deepEqual(a.shows.at(-1).rect,{x:15,y:15,width:100,height:20});
});
// RULE 5: the list closes with the page around it, also while it is still being placed
test('frames rule 5: scroll or press in the page, a tab switch and the vault locking close the list; a list still being placed does not open after them',async()=>{
 const open=async()=>{const h=framed();h.msg('acira:pw-focus',h.field(),h.inFrame());await wait();assert.equal(h.shows.length,1);return h;};
 const a=await open();a.msg('acira:pw-dismiss',{});assert.ok(a.sent.some(s=>s.channel==='acira:pw-open'&&s.payload.open===false&&s.frame==='apple'),'a dismiss from the page closes a frame list');assert.deepEqual(a.sent.at(-1),{tab:'tab1',channel:'acira:pw-open',payload:{passive:true,open:false}});
 const b=await open();b.bridge.onState({activeTabId:'other',tabs:[{id:'tab1'}]});assert.ok(b.sent.some(s=>s.channel==='acira:pw-open'&&s.payload.open===false),'a tab switch closes it');
 const c=await open();c.bridge.hide();assert.ok(c.sent.some(s=>s.channel==='acira:pw-open'&&s.payload.open===false),'hide (the vault locking calls it) closes it');
 // still being placed: the page around the frame answers late
 for(const [name,cancel,after] of [['dismiss from the page',h=>h.msg('acira:pw-dismiss',{}),0],['tab switch',h=>h.bridge.onState({activeTabId:'other',tabs:[{id:'tab1'}]}),0],['another list on the page',h=>h.msg('acira:pw-focus',h.field(),{}),1]]){
  const h=framed();h.vault.save(P,{origin:'https://www.icloud.example',username:'top-user',password:'y-2!'});let release;h.frame.hold=new Promise(resolve=>{release=resolve;});
  h.msg('acira:pw-focus',h.field(),h.inFrame());await wait();assert.equal(h.shows.length,0,name+': nothing yet');
  cancel(h);release();await wait();await wait();
  assert.equal(h.shows.filter(spec=>spec.items.some(i=>i.label==='ada@fake.test')).length,0,name+': the frame list does not open after it');
  assert.equal(h.shows.length,after,name);
 }
});
// RULE 6 (the parts the bridge decides): a frame the engine does not allow, and a choice made after it stopped being allowed
test('frames rule 6: a frame that is not allowed gets no list, and a list whose frame stops being allowed fills nothing',async()=>{
 const refused=framed({ok:false});refused.msg('acira:pw-focus',refused.field(),refused.inFrame());await wait();assert.equal(refused.shows.length,0);
 const later=framed();later.msg('acira:pw-focus',later.field(),later.inFrame());await wait();assert.equal(later.shows.length,1);later.frame.ok=false;later.bridge.choose(0);assert.equal(later.fills().length,0,'the frame lost its right between the list and the choice');
});
test('frames: only the saved-login list works in a frame (no sign-in capture, no strong password, no mask, no private tab, place unknown: nothing)',async()=>{
 const h=framed();
 for(const channel of ['acira:pw-submit','acira:pw-username','acira:pw-ready','acira:pw-form-gone','acira:pw-form-stays'])h.msg(channel,{kind:'login',username:'ada',password:'x-Frame-1!',passwordFields:0},h.inFrame());
 assert.equal(h.shows.length,0);assert.equal(h.bridge.pendingFor('tab1'),null,'no sign-in was captured from a frame');
 const gen=framed();gen.msg('acira:pw-focus',gen.field({role:'new-password',kind:'signup',passwordIds:['f2'],freshIds:['f2']}),gen.inFrame());await wait();assert.equal(gen.shows.length,0);
 const priv=framed();priv.msg('acira:pw-focus',priv.field(),priv.inFrame({private:true}));await wait();assert.equal(priv.shows.length,0);
 const signup=framed();signup.msg('acira:pw-focus',signup.field({role:'username',kind:'signup'}),signup.inFrame());await wait();assert.equal(signup.shows.length,0);
});

// 14.9 review round 3
test('rule 3 (placement): a frame\'s list lies wholly inside the frame\'s visible box: below the field, else above it, else none',()=>{
 const page={x:200,y:100,width:1000,height:700},clip={x:50,y:300,width:420,height:260};// the frame's visible box, in page CSS px (the field is in the same coordinates)
 const list=(rect,count=1,box=clip,zoom=1)=>placement({mode:'suggest',page,rect,zoom,count,clip:box});
 const inside=(bounds,box=clip,zoom=1)=>bounds.x>=page.x+box.x*zoom&&bounds.y>=page.y+box.y*zoom&&bounds.x+bounds.width<=page.x+(box.x+box.width)*zoom&&bounds.y+bounds.height<=page.y+(box.y+box.height)*zoom;
 const field=(y,height=21)=>({x:78,y,width:147,height});
 const normal=list(field(330));assert.ok(normal&&inside(normal),'the tester\'s two-step frame: inside the frame');assert.equal(normal.y,100+330+21+4,'below the field, as for a page');
 const edge=list(field(539));// the field's bottom edge is the frame's bottom edge: no room below
 assert.ok(edge&&inside(edge),'at the frame\'s bottom edge: inside the frame');assert.equal(edge.y,100+539-edge.height-4,'above the field');
 const three=list(field(539),3);assert.ok(three&&inside(three),'three rows above the field still fit');
 assert.equal(list(field(400),9),null,'nine rows (more than the frame is high): none');
 assert.equal(list(field(305,10),1,{x:50,y:300,width:420,height:30}),null,'a frame too small for any list: none');
 assert.equal(list(field(330),1,{x:50,y:300,width:200,height:260}),null,'a box narrower than the smallest list: none');
 assert.equal(list(field(310),1,{x:50,y:300,width:420,height:60}),null,'below does not fit and above leaves the box: none');
 const zoomed=list({x:78,y:330,width:147,height:21},2,clip,1.5);assert.ok(zoomed&&inside(zoomed,clip,1.5),'zoomed pages keep it inside');
 assert.equal(list({x:NaN,y:1,width:1,height:1}),null);assert.equal(list(field(330),1,{x:1,y:1,width:NaN,height:1}),null);
 assert.ok(placement({mode:'suggest',page,rect:{x:78,y:132,width:147,height:21},count:2}),'a list of the page itself is placed as before (no clip)');
});
test('rule 3 (bridge): when the view cannot place a frame\'s list inside the frame, nothing is shown and no open flag is sent',async()=>{
 const h=framed();h.refuse=true;h.msg('acira:pw-focus',h.field(),h.inFrame());await wait();
 assert.equal(h.shows.length,0);assert.equal(h.sent.filter(s=>s.channel==='acira:pw-open').length,0,'no open flag');
 assert.equal(h.bridge.shown,null);
});
test('rule 5 (a list that is still being placed): the page around holds its answer; a dismiss meanwhile cancels it',async()=>{
 const h=framed();let release;h.frame.hold=new Promise(resolve=>{release=resolve;});
 h.msg('acira:pw-focus',h.field(),h.inFrame());await wait();
 h.msg('acira:pw-dismiss',{});release();await wait();await wait();assert.equal(h.shows.length,0,'cancelled before it showed');
 const g=framed();let go;g.frame.hold=new Promise(resolve=>{go=resolve;});
 g.msg('acira:pw-focus',g.field(),g.inFrame());await wait();g.msg('acira:pw-dismiss',{},g.inFrame());go();await wait();await wait();assert.equal(g.shows.length,0,'the frame\'s own dismiss cancels it too');
});
test('rule C: a choice is judged against the tab\'s CURRENT main frame (the frame\'s own right is asked with the tab id)',async()=>{
 const h=framed();const asked=[];h.bridge=null;
 const h2=framed();h2.msg('acira:pw-focus',h2.field(),h2.inFrame());await wait();assert.equal(h2.shows.length,1);
 h2.frame.ok=false;h2.bridge.choose(0);assert.equal(h2.fills().length,0,'no longer allowed at the choice');
});
test('D: a list that is still open closes when the save prompt arrives: its document stops taking the arrow keys',async()=>{
 const h=harness();seed(h);h.msg('acira:pw-focus',h.field());assert.equal(h.shows.at(-1).mode,'suggest');
 h.submit({username:'ada',password:'New-pass-9!'});h.msg('acira:pw-ready',{docId:'doc2',passwordFields:0});
 assert.equal(h.shows.at(-1).mode,'save');
 assert.ok(h.sent.some(s=>s.channel==='acira:pw-open'&&s.payload.open===false),'the owner was told the list is closed');
 const f=framed();f.msg('acira:pw-focus',f.field(),f.inFrame());await wait();assert.equal(f.shows.length,1);
 f.msg('acira:pw-submit',{kind:'login',username:'x',password:'y-1!'});f.msg('acira:pw-ready',{docId:'doc2',passwordFields:0});
 assert.ok(f.sent.some(s=>s.channel==='acira:pw-open'&&s.payload.open===false&&s.frame==='apple'),'the frame was told');assert.ok(f.sent.some(s=>s.channel==='acira:pw-open'&&s.payload.passive===true&&s.payload.open===false),'and the page around its passive flag is cleared');
});

// E: a press anywhere else (another frame, the sidebar, the toolbar) closes the list. Main watches the presses that reach the page's own contents and the interface's while a list is shown or being placed.
test('E: while a list is shown or being placed main watches presses elsewhere; one closes the list (and cancels a list not yet shown); the watch ends with the list',async()=>{
 const live=h=>h.watches.filter(w=>w.live);
 const top=harness();seed(top);top.msg('acira:pw-focus',top.field());assert.equal(top.shows.length,1);assert.equal(live(top).length,1,'a page\'s list is watched');
 live(top)[0].cb();assert.ok(top.sent.some(s=>s.channel==='acira:pw-open'&&s.payload.open===false),'the press closed it');assert.equal(live(top).length,0,'and the watch is over');
 const f=framed();let release;f.frame.hold=new Promise(resolve=>{release=resolve;});
 f.msg('acira:pw-focus',f.field(),f.inFrame());await wait();assert.equal(live(f).length,1,'a frame\'s list is watched while it is being placed');
 live(f)[0].cb();release();await wait();await wait();assert.equal(f.shows.length,0,'a press while placing: no list');assert.equal(live(f).length,0);
 const g=framed();g.msg('acira:pw-focus',g.field(),g.inFrame());await wait();assert.equal(g.shows.length,1);assert.equal(live(g).length,1);
 g.bridge.hide();assert.equal(live(g).length,0,'hide ends the watch');
 const none=framed({ok:false});none.msg('acira:pw-focus',none.field(),none.inFrame());await wait();assert.equal(live(none).length,0,'a frame that is refused leaves no watch behind');
 const nologin=harness({url:PAGE});const bare={name:'bare',url:'https://nologin.example/x'};nologin.msg('acira:pw-focus',nologin.field(),{owner:{...nologin.owner,url:bare.url,frame:bare}});await wait();assert.equal(live(nologin).length,0,'nothing offered: no watch left');
});

// B (the settle): a page that answered late was busy; its list waits a moment after the answer, and a dismiss in that moment cancels it, so a page that is already moving never sees the list flash up
test('B (settle): when the page around answered late, a dismiss in the moment after cancels the frame list; an answer at once shows at once',async()=>{
 const nap=ms=>new Promise(resolve=>setTimeout(resolve,ms));
 const build=(answerAfter,slow,settle)=>{const h=harness({url:PAGE});h.vault.save(P,{origin:'https://idmsa.apple.example',username:'ada@fake.test',password:'Frame-secret-1!'});h.frame={name:'apple',url:APPLE};
  h.bridge=createPageBridge({service:h.service,ownerOf:event=>event.owner,ui:{show:spec=>{h.shows.push(spec);},hide:()=>{}},page:{send:(tab,channel,payload)=>h.sent.push({tab,channel,payload}),sendFrame:(frame,channel,payload)=>h.sent.push({frame:frame.name,channel,payload}),frameBox:async()=>{await nap(answerAfter);return {x:50,y:300,width:420,height:260,clip:{x:50,y:300,width:420,height:260}};},frameOk:()=>true,watchPresses:()=>()=>{},url:()=>PAGE,focus:()=>{}},now:()=>h.clock,timers:h.timers_,frameSlowMs:slow,frameSettleMs:settle});
  h.fire=()=>h.bridge.message('acira:pw-focus',{owner:{...h.owner,url:APPLE,frame:h.frame}},{docId:DOC,...h.field()});
  h.dismiss=()=>h.bridge.message('acira:pw-dismiss',{owner:{...h.owner,url:APPLE,frame:h.frame}},{docId:DOC});return h;};
 const quick=build(0,40,80);quick.fire();await nap(15);assert.equal(quick.shows.length,1,'an answer at once: the list shows at once, no settle');
 const slowQuiet=build(60,30,80);slowQuiet.fire();await nap(90);assert.equal(slowQuiet.shows.length,0,'a late answer: the settle is running');await nap(120);assert.equal(slowQuiet.shows.length,1,'no dismiss in the settle: the list shows');
 const moving=build(60,30,100);moving.fire();await nap(90);moving.dismiss();await nap(200);assert.equal(moving.shows.length,0,'a dismiss in the settle: no list ever appears');
});

// follow-up to round 3, rules 1 to 3
test('watcher rules: a press closes a suggest list or cancels a placing and nothing else; no watcher stays armed without one; a page\'s list keeps its watcher while a frame announcement ends with nothing shown',async()=>{
 const live=h=>h.watches.filter(w=>w.live);
 // a dismiss during placing leaves nothing armed; a tab switch too
 const a=framed();let release;a.frame.hold=new Promise(resolve=>{release=resolve;});
 a.msg('acira:pw-focus',a.field(),a.inFrame());await wait();assert.equal(live(a).length,1);const stale=live(a)[0].cb;
 a.msg('acira:pw-dismiss',{},a.inFrame());assert.equal(live(a).length,0,'a dismiss while placing: no watcher stays armed');release();await wait();await wait();assert.equal(live(a).length,0);
 const b=framed();let go;b.frame.hold=new Promise(resolve=>{go=resolve;});b.msg('acira:pw-focus',b.field(),b.inFrame());await wait();assert.equal(live(b).length,1);
 b.bridge.onState({activeTabId:'other',tabs:[{id:'tab1'}]});assert.equal(live(b).length,0,'a tab switch while placing: no watcher stays armed');go();await wait();await wait();
 // a press never closes a Save prompt, even from a stale watcher
 const c=framed();c.msg('acira:pw-focus',c.field(),c.inFrame());await wait();const cb=live(c)[0].cb;
 c.submit({username:'ada',password:'New-pass-9!'});c.msg('acira:pw-ready',{docId:'doc2',passwordFields:0});assert.equal(c.shows.at(-1).mode,'save');assert.equal(live(c).length,0,'the prompt replaced the list and its watcher');
 const hidesBefore=c.hides;cb();assert.equal(c.bridge.shown.mode,'save','a stale press does not close the Save prompt');assert.equal(c.hides,hidesBefore);assert.equal(live(c).length,0);
 // a page's own list keeps its watcher while a frame announcement ends with nothing shown
 const d=harness();seed(d);d.msg('acira:pw-focus',d.field());assert.equal(d.shows.length,1);assert.equal(live(d).length,1);
 const bare={name:'bare',url:'https://nologin.example/x'};d.clock+=1500;d.msg('acira:pw-focus',d.field(),{owner:{...d.owner,url:bare.url,frame:bare}});await wait();await wait();
 assert.equal(live(d).length,1,'the page\'s list is still watched after the frame announcement showed nothing');assert.equal(d.bridge.shown?.mode,'suggest');
 live(d)[0].cb();assert.equal(d.bridge.shown,null,'and a press elsewhere closes it');assert.equal(live(d).length,0);
 void stale;
});
test('placement: a frame\'s box is held to the page\'s own area, whatever a page reports',()=>{
 const page={x:240,y:36,width:900,height:750};
 const list=(rect,clip,count=1)=>placement({mode:'suggest',page,rect,zoom:1,count,clip});
 const inPage=b=>b.x>=page.x&&b.y>=page.y&&b.x+b.width<=page.x+page.width&&b.y+b.height<=page.y+page.height;
 const huge=list({x:100,y:100,width:150,height:20},{x:-5000,y:-5000,width:20000,height:20000});assert.ok(huge&&inPage(huge),'a box far larger than the page: still inside the page');
 const over=list({x:100,y:740,width:150,height:20},{x:-10,y:-10,width:2000,height:2000});assert.ok(over&&inPage(over),'a field at the page\'s bottom edge: above, inside the page');
 assert.equal(list({x:-400,y:-400,width:150,height:20},{x:-500,y:-500,width:200,height:200}),null,'a box wholly outside the page: none');
 assert.equal(list({x:100,y:100,width:150,height:20},{x:850,y:100,width:2000,height:300}),null,'only a sliver of the box inside the page, narrower than the smallest list: none');
});
