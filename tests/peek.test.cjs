'use strict';
const test=require('node:test');const assert=require('node:assert/strict');
const {EventEmitter}=require('node:events');
const {createInitialState,reduceBrowser}=require('../desktop/runtime.cjs');
const {createPeek,peekGeometry}=require('../desktop/rewind/peek.cjs');

class FakeContents extends EventEmitter{
 constructor(options){super();this.options=options;this.url='';this.destroyed=false;this.session=FakeContents.sessions[options?.webPreferences?.partition]??=new EventEmitter();this.ipc=new EventEmitter();this.sent=[];this.calls=[];this.canBack=false;this.navigationHistory={canGoBack:()=>this.canBack,goBack:()=>this.calls.push('back')};}
 loadURL(url){this.url=url;return Promise.resolve();}loadFile(){return Promise.resolve();}getURL(){return this.url;}getTitle(){return 'Title of '+this.url;}isLoading(){return false;}reload(){this.calls.push('reload');}stop(){this.calls.push('stop');}
 isDestroyed(){return this.destroyed;}close(){this.destroyed=true;}focus(){}insertCSS(){return Promise.resolve('css');}removeInsertedCSS(){return Promise.resolve();}send(...args){this.sent.push(args);}setWindowOpenHandler(fn){this.openHandler=fn;}setWebRTCIPHandlingPolicy(){}
}
FakeContents.prototype.isAudioMuted=function(){return this.muted===true;};FakeContents.prototype.setAudioMuted=function(v){this.muted=!!v;};
FakeContents.sessions={};
class FakeView{constructor(options){this.webContents=new FakeContents(options);this.bounds=null;this.radius=0;this.visible=true;}setBounds(b){this.bounds=b;}getBounds(){return this.bounds;}setBorderRadius(r){this.radius=r;}setBackgroundColor(){}setVisible(v){this.visible=v;}}
function harness(extra={}){
 let state=createInitialState();state=reduceBrowser(state,{type:'tab.navigate',tabId:state.activeTabId,url:'https://source.test/'});
 const children=[{page:true}],events=[];
 const win={isDestroyed:()=>false,contentView:{children,addChildView(v){const i=children.indexOf(v);if(i>=0)children.splice(i,1);children.push(v);},removeChildView(v){const i=children.indexOf(v);if(i>=0)children.splice(i,1);}}};
 const h={get state(){return state;},children,events,configured:[],select:id=>{state=reduceBrowser(state,{type:'tab.select',id});},dispatch:a=>{state=reduceBrowser(state,a);}};
 h.peek=createPeek({WebContentsView:FakeView,getWindow:()=>win,getState:()=>state,dispatch:a=>{state=reduceBrowser(state,a);h.peek.onState(state);},emit:e=>events.push(e),pageBounds:()=>({x:0,y:68,width:1200,height:800}),configure:(s,id)=>h.configured.push(id),pagePreload:'page.cjs',partitionOf:id=>state.browserProfiles.find(p=>p.id===id)?.partition,...extra});
 return h;
}

test('geometry: card centred at 78% x 86% of the page area; with room the page view is exactly the card (no ring) and the chip and column sit outside it; without room a 36px bar goes over the page',()=>{
 const g=peekGeometry({x:0,y:68,width:1200,height:800});
 assert.deepEqual(g.card,{x:132,y:56,width:936,height:688});assert.equal(g.layout,'rail');assert.equal(g.header,0);
 assert.deepEqual(g.view,{x:132,y:124,width:936,height:688},'the page view is the card itself, no ring');
 assert.equal(g.view.y,68+g.card.y);assert.equal(peekGeometry(null),null);
 // the column needs 54px beside the card (8 gap, 38 plate, 8 edge) and the chip 40px above it
 const room=peekGeometry({x:0,y:68,width:520,height:700});assert.equal(room.layout,'rail');assert.ok(room.card.x>=54&&room.card.y>=40);
 const thin=peekGeometry({x:0,y:68,width:480,height:700});assert.equal(thin.layout,'bar','too little room beside the card');assert.equal(thin.header,36);
 assert.deepEqual(thin.view,{x:thin.card.x,y:68+thin.card.y+36,width:thin.card.width,height:thin.card.height-36},'under the slim bar, on the card\'s sides and bottom');
 const low=peekGeometry({x:0,y:68,width:1200,height:540});assert.equal(low.layout,'bar','too little room above the card');
 assert.deepEqual(peekGeometry({x:0,y:68,width:480,height:700}).card,{x:53,y:49,width:374,height:602},'the card is the same size with or without the bar');
 const narrow=peekGeometry({x:0,y:68,width:500,height:600});assert.equal(narrow.card.width,390);assert.ok(narrow.card.x>=0&&narrow.card.x+narrow.card.width<=500,'the card stays inside a narrow page');
 assert.equal(peekGeometry({x:0,y:68,width:1200,height:800},{rtl:true}).rtl,true);
});

test('open: page view in the source profile session above a frame view; popups refused, tab links stay in the peek',async()=>{
 const h=harness(),source=h.state.activeTabId;
 assert.equal(h.peek.open({url:'https://docs.test/a',sourceTabId:source}).ok,true);
 const [frame,view]=h.children.slice(-2);
 assert.equal(view.webContents.options.webPreferences.partition,h.state.browserProfiles[0].partition);assert.equal(view.webContents.options.webPreferences.sandbox,true);
 assert.equal(view.radius,12,"the page view is curved like the page card");assert.equal(view.webContents.url,'https://docs.test/a');assert.equal(frame.webContents.options.webPreferences.preload.endsWith('peek-frame-preload.cjs'),true);
 assert.deepEqual(h.configured,['profile-personal']);
 assert.deepEqual(view.webContents.openHandler({url:'https://popup.test/',disposition:'new-window'}),{action:'deny'});
 assert.deepEqual(view.webContents.openHandler({url:'https://next.test/',disposition:'foreground-tab'}),{action:'deny'});
 await new Promise(r=>setImmediate(r));assert.equal(view.webContents.url,'https://next.test/','a new-tab link navigates the peek');
 assert.equal(h.events.at(-1).peek.sourceTabId,source);
 for(const bad of ['javascript:alert(1)','file:///C:/x','https://u:p@x.test/'])assert.equal(h.peek.open({url:bad,sourceTabId:source}).ok,false);
});

test('a link that downloads is cancelled in the peek and says so; Download starts it from the source tab; other contents are untouched',()=>{
 const downloads=[],h=harness({download:(id,url)=>downloads.push([id,url])}),source=h.state.activeTabId;h.peek.open({url:'https://docs.test/file',sourceTabId:source});
 const view=h.children.at(-1),cancelled=[];const item={cancel:()=>cancelled.push(true),getFilename:()=>'report.pdf',getURL:()=>'https://docs.test/files/report.pdf'};
 view.webContents.session.emit('will-download',{},item,{other:true});assert.equal(cancelled.length,0);
 view.webContents.session.emit('will-download',{},item,view.webContents);assert.equal(cancelled.length,1);
 const frameState=h.children.at(-2).webContents.sent.at(-1)[1];assert.deepEqual(frameState.download,{name:'report.pdf',url:'https://docs.test/files/report.pdf'},'the card says a file downloads, by its name and address');
 assert.equal(frameState.notice,'','no toast over it');assert.equal(view.visible,false,'the blank page view is hidden');
 assert.equal(frameState.labels.download,'Download');assert.equal(frameState.labels.downloadTitle,'This link downloads a file');
 h.children.at(-2).webContents.ipc.emit('acira:peek-frame',{},'download');
 assert.deepEqual(downloads,[[source,'https://docs.test/files/report.pdf']],'Download starts it from the tab the peek came from');assert.equal(h.peek.active,false,'and the peek closes');
 h.peek.open({url:'https://docs.test/file',sourceTabId:source});const again=h.children.at(-1);again.webContents.session.emit('will-download',{},item,again.webContents);
 const tabs=h.state.tabs.length;h.children.at(-2).webContents.ipc.emit('acira:peek-frame',{},'tab');
 assert.equal(h.state.tabs.length,tabs+1,'Open as tab opens the file link in a tab of its own');assert.equal(h.state.tabs.find(t=>t.id===h.state.activeTabId).url,'https://docs.test/files/report.pdf');assert.equal(h.peek.active,false);assert.equal(again.webContents.destroyed,true,'the blank peek page is not kept');
});

test('a link that fails shows the address, the reason and Try again instead of a blank card; Try again loads it again',()=>{
 const h=harness();h.peek.open({url:'https://nowhere.invalid/page',sourceTabId:h.state.activeTabId});
 const [frame,view]=h.children.slice(-2);frame.webContents.ipc.emit('acira:peek-frame',{},'entered');
 view.webContents.emit('did-fail-load',{},-3,'ERR_ABORTED','https://nowhere.invalid/page',true);assert.equal(frame.webContents.sent.at(-1)[1].failure,null,'an aborted load is no failure');
 view.webContents.emit('did-fail-load',{},-105,'ERR_NAME_NOT_RESOLVED','https://nowhere.invalid/page',false);assert.equal(frame.webContents.sent.at(-1)[1].failure,null,'nor is a frame inside the page');
 view.webContents.emit('did-fail-load',{},-105,'ERR_NAME_NOT_RESOLVED','https://nowhere.invalid/page',true);
 const state=frame.webContents.sent.at(-1)[1];
 assert.deepEqual(state.failure,{title:'This site can’t be reached',message:'nowhere.invalid’s server IP address could not be found.',code:'ERR_NAME_NOT_RESOLVED',url:'https://nowhere.invalid/page'});
 assert.equal(view.visible,false,'the white error page stays hidden');assert.equal(state.labels.tryAgain,'Try again');
 view.webContents.url='about:blank';frame.webContents.ipc.emit('acira:peek-frame',{},'retry');assert.equal(view.webContents.url,'https://nowhere.invalid/page','Try again loads the link again');
 view.webContents.emit('did-start-navigation',{isMainFrame:true,isSameDocument:false});const retrying=frame.webContents.sent.at(-1)[1];
 assert.equal(retrying.failure,null);assert.equal(retrying.revealed,false,'the loader shows while it tries');
 view.webContents.emit('dom-ready');assert.equal(view.visible,true,'a page that loads shows');
});


test('Esc, a click outside, closing or leaving the source tab close the peek',()=>{
 const h=harness(),source=h.state.activeTabId;
 h.peek.open({url:'https://a.test/',sourceTabId:source});let view=h.children.at(-1);
 let prevented=false;view.webContents.emit('before-input-event',{preventDefault:()=>{prevented=true;}},{type:'keyDown',key:'Escape'});
 assert.equal(prevented,true);assert.equal(h.peek.active,false);assert.equal(view.webContents.destroyed,true);assert.equal(h.events.at(-1).peek,null);
 h.peek.open({url:'https://a.test/',sourceTabId:source});const frame=h.children.at(-2);frame.webContents.ipc.emit('acira:peek-frame',{},'close');assert.equal(h.peek.active,false);
 h.peek.open({url:'https://a.test/',sourceTabId:source});h.peek.handle({type:'peek.open',url:'https://b.test/'});assert.equal(h.children.at(-1).webContents.url,'https://b.test/','second peek replaces the first');
 const shownView=h.children.at(-1);h.peek.onState({...h.state,activeTabId:'other'});assert.equal(h.peek.active,false,'leaving the tab hides it');assert.ok(!h.children.includes(shownView),'its page is off the window');assert.equal(shownView.webContents.destroyed,false,'and alive');
});

test('Open as tab keeps the same WebContents; Open in split puts it beside the source',()=>{
 const h=harness(),source=h.state.activeTabId;
 h.peek.open({url:'https://docs.test/page',sourceTabId:source});const view=h.children.at(-1);
 const result=h.peek.handle({type:'peek.promote'});assert.equal(result.ok,true);
 const tab=h.state.tabs.find(t=>t.id===result.tabId);assert.equal(tab.url,'https://docs.test/page');assert.equal(h.state.activeTabId,tab.id);
 assert.equal(h.peek.adopt(tab.id),view,'ensurePage gets the peek view');assert.equal(h.peek.adopt(tab.id),null,'only once');
 assert.equal(view.webContents.destroyed,false);assert.equal(view.radius,0);assert.equal(h.children.includes(h.children.find(c=>c.webContents?.options?.webPreferences?.partition==='acira-peek-frame')),false,'frame removed');
 h.select(source);h.peek.handle({type:'peek.open',url:'https://beside.test/'});
 const split=h.peek.handle({type:'peek.split'});assert.equal(split.ok,true);
 assert.deepEqual(h.state.windowUi.split.tabIds,[source,split.tabId]);
});

test('Open in split view: the peeked page is the current pane and has the keyboard; closing it leaves the page it came from (and the reverse)',()=>{
 const run=()=>{
  const h=harness(),source=h.state.activeTabId;
  // A tab right of the source: closing by tab order would land there instead of on the split's other pane.
  h.dispatch({type:'tab.new',url:'https://neighbour.test/',background:true,afterId:source});
  h.peek.open({url:'https://docs.test/page',sourceTabId:source});const view=h.children.at(-1);let focused=0;view.webContents.focus=()=>{focused++;};
  const split=h.peek.handle({type:'peek.split'});assert.equal(split.ok,true);
  assert.deepEqual(h.state.windowUi.split.tabIds,[source,split.tabId]);
  assert.equal(h.state.activeTabId,split.tabId,'the peeked page is the current pane, so Ctrl+W / Close tab mean it');
  assert.ok(focused>0,'the keyboard stays with the peeked page');
  assert.deepEqual(h.state.tabs.map(t=>t.url),['https://source.test/','https://docs.test/page','https://neighbour.test/']);
  return {h,source,peeked:split.tabId};
 };
 {const {h,source,peeked}=run();h.dispatch({type:'tab.close',id:peeked});
  assert.equal(h.state.tabs.some(t=>t.id===peeked),false,'the peeked tab closes');assert.equal(h.state.activeTabId,source,'the original page remains');assert.equal(h.state.windowUi.split,null,'back to one page');}
 {const {h,source,peeked}=run();h.dispatch({type:'tab.close',id:source});
  assert.equal(h.state.tabs.some(t=>t.id===source),false);assert.equal(h.state.activeTabId,peeked,'closing the original leaves the peeked page');assert.equal(h.state.windowUi.split,null);}
 {const {h,source,peeked}=run();h.dispatch({type:'split.remove',tabId:peeked});
  assert.equal(h.state.activeTabId,source,'the pane x on the peeked pane leaves the original on screen');assert.equal(h.state.windowUi.split,null);}
});

test('requests are validated',()=>{
 const h=harness();
 assert.throws(()=>h.peek.handle({type:'peek.nope'}));assert.throws(()=>h.peek.handle({type:'peek.close',extra:1}));assert.throws(()=>h.peek.handle(null));
 assert.deepEqual(h.peek.handle({type:'peek.state'}),{ok:true,peek:null,parked:[]});assert.deepEqual(h.peek.handle({type:'peek.promote'}),{ok:false,code:'closed'});
});

test('the preview grows from the clicked link: a window point becomes a point on the card, clamped',()=>{
 const {cardOrigin}=require('../desktop/rewind/peek.cjs');
 const g=peekGeometry({x:0,y:68,width:1200,height:800});
 assert.deepEqual(cardOrigin(g,{x:300,y:300}),{x:168,y:176});
 assert.deepEqual(cardOrigin(g,{x:-50,y:5000}),{x:0,y:g.card.height},'outside the card clamps to its edge');
 assert.equal(cardOrigin(g,null),null);assert.equal(cardOrigin(null,{x:1,y:1}),null);assert.equal(cardOrigin(g,{x:NaN,y:1}),null);
});

test('the Peek tip shows once, on the third background-tab link, and never after Peek was used',()=>{
 const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
 const {createPeekHint,TEXT}=require('../desktop/rewind/peek-hint.cjs');
 const file=path.join(fs.mkdtempSync(path.join(os.tmpdir(),'acira-peekhint-')),'peek-hint.json'),shown=[];
 const hint=createPeekHint({file});
 assert.equal(hint.note(t=>shown.push(t)),false);assert.equal(hint.note(t=>shown.push(t)),false);
 assert.equal(hint.note(t=>shown.push(t)),true);assert.deepEqual(shown,[TEXT]);assert.match(TEXT,/Alt-click a link, or press and hold it/);
 assert.equal(hint.note(t=>shown.push(t)),false,'once ever');assert.equal(createPeekHint({file}).done,true,'remembered across runs');
 const other=path.join(path.dirname(file),'b.json'),used=createPeekHint({file:other});used.seen();
 for(let i=0;i<5;i++)assert.equal(used.note(()=>shown.push('x')),false,'someone who used Peek never gets the tip');
});

// ---- R3 zen-extras: Alt+click, header (title, address, Back, Reload), Open as tab / split, keys, morph from the link ----

test('the card grows from the link: its box on the card, clamped inside it; a link beside the card grows it from the nearest edge',()=>{
 const {cardLink}=require('../desktop/rewind/peek.cjs');
 const g=peekGeometry({x:0,y:68,width:1200,height:800});
 // The link at window (400,300), 120x18: its box relative to the card (card at frame x 132, y 56; frame y 68).
 assert.deepEqual(cardLink(g,{x:430,y:310,rect:{x:400,y:300,width:120,height:18}}),{x:268,y:176,width:120,height:18});
 assert.deepEqual(cardLink(g,{x:430,y:310}),{x:298,y:186,width:1,height:1},'no link box: the clicked point');
 const beside=cardLink(g,{x:20,y:200,rect:{x:10,y:190,width:60,height:16}});
 assert.equal(beside.x,0);assert.ok(beside.width>=1&&beside.width<=2,'a link left of the card starts at the card edge');
 const above=cardLink(g,{x:600,y:70,rect:{x:560,y:68,width:80,height:14}});assert.equal(above.y,0);
 assert.equal(cardLink(null,{x:1,y:1}),null);assert.equal(cardLink(g,{x:NaN,y:1}),null);
 const wide=cardLink(g,{x:600,y:300,rect:{x:0,y:300,width:5000,height:20}});assert.ok(wide.x+wide.width<=g.card.width,'a link wider than the card is cut to it');
});

test('keys: Esc closes; Ctrl+Enter opens as a tab; Ctrl+Shift+Enter beside this page; Ctrl+W, Alt+Left, F5 and Ctrl+R',()=>{
 const {peekKey}=require('../desktop/rewind/peek.cjs'),k=(key,mods={})=>peekKey({type:'keyDown',key,control:false,alt:false,meta:false,shift:false,...mods},'win32');
 assert.equal(k('Escape'),'close');assert.equal(k('Escape',{shift:true}),null,'Esc with a modifier is the page\'s');
 assert.equal(k('Enter',{control:true}),'tab');assert.equal(k('Enter',{control:true,shift:true}),'split');assert.equal(k('Enter'),null,'a plain Enter belongs to the page');assert.equal(k('Enter',{control:true,alt:true}),null);
 assert.equal(k('w',{control:true}),'close');assert.equal(k('ArrowLeft',{alt:true}),'back');assert.equal(k('ArrowLeft'),null);
 assert.equal(k('F5'),'reload');assert.equal(k('r',{control:true}),'reload');assert.equal(k('R',{control:true,shift:true}),null);
 assert.equal(peekKey({type:'keyUp',key:'Escape'},'win32'),null);assert.equal(peekKey({type:'keyDown',key:'Escape',isAutoRepeat:true},'win32'),null,'holding a key repeats nothing');
 assert.equal(peekKey({type:'keyDown',key:'Enter',meta:true},'darwin'),'tab','Cmd+Enter on a Mac');assert.equal(peekKey({type:'keyDown',key:'Enter',control:true},'darwin'),null);
});

test('Ctrl+Enter from the page keeps the same page as a tab; Ctrl+Shift+Enter puts it beside the source; both from the frame too',()=>{
 const mod=process.platform==='darwin'?{meta:true}:{control:true};
 let h=harness(),source=h.state.activeTabId;
 h.peek.open({url:'https://docs.test/page',sourceTabId:source});const view=h.children.at(-1);
 let prevented=false;view.webContents.emit('before-input-event',{preventDefault:()=>{prevented=true;}},{type:'keyDown',key:'Enter',...mod});
 assert.equal(prevented,true);assert.equal(h.peek.active,false);const tab=h.state.tabs.find(t=>t.url==='https://docs.test/page');assert.ok(tab,'a tab holds the page');assert.equal(h.state.activeTabId,tab.id);assert.equal(h.peek.adopt(tab.id),view);
 h=harness();source=h.state.activeTabId;h.peek.open({url:'https://beside.test/',sourceTabId:source});const frame=h.children.at(-2);
 frame.webContents.emit('before-input-event',{preventDefault:()=>{}},{type:'keyDown',key:'Enter',...mod,shift:true});
 assert.equal(h.peek.active,false);assert.deepEqual(h.state.windowUi.split.tabIds,[source,h.state.tabs.find(t=>t.url==='https://beside.test/').id]);
});

test('Back and Reload are commands of the header: Back only when the peek can go back; Reload reloads, Stop stops',()=>{
 const h=harness();h.peek.open({url:'https://a.test/',sourceTabId:h.state.activeTabId});
 const view=h.children.at(-1),frame=h.children.at(-2),say=command=>frame.webContents.ipc.emit('acira:peek-frame',{},command);
 say('back');assert.deepEqual(view.webContents.calls,[],'nothing to go back to');
 view.webContents.canBack=true;say('back');say('reload');say('stop');assert.deepEqual(view.webContents.calls,['back','reload','stop']);
 assert.equal(h.peek.active,true,'the header buttons leave the peek open');
 assert.match(require('node:fs').readFileSync(require('node:path').join(__dirname,'../desktop/rewind/peek-frame-preload.cjs'),'utf8'),/'back','reload','stop'/);
});

test('the frame is told the title, the address, Back, the link box, the speed, the accent, the words and the keys',()=>{
 const h=harness(),source=h.state.activeTabId;
 h.peek.open({url:'https://docs.test/a/b?x=1',sourceTabId:source,origin:{x:400,y:300,rect:{x:380,y:292,width:90,height:16}}});
 const view=h.children.at(-1),frame=h.children.at(-2);view.webContents.canBack=true;view.webContents.emit('page-title-updated');
 const s=frame.webContents.sent.filter(x=>x[0]==='acira:peek-frame-state').at(-1)[1];
 assert.equal(s.title,'Title of https://docs.test/a/b?x=1');assert.equal(s.url,'https://docs.test/a/b?x=1');assert.equal(s.canGoBack,true);assert.equal(s.loading,false);
 assert.deepEqual(s.link,{x:248,y:168,width:90,height:16});assert.equal(s.speed,'premium');assert.equal(s.accent,'#3b6eea');
 assert.deepEqual(Object.keys(s.labels).sort(),['back','close','copied','copy','download','downloadTitle','frameLabel','notSecure','openAsTab','openInSplit','reload','stop','tryAgain']);
 assert.equal(s.labels.openAsTab,'Open as tab');assert.equal(s.labels.openInSplit,'Open in split view');assert.equal(s.labels.back,'Back');
 assert.match(s.keys.tab,/^(Ctrl|Cmd)\+Enter$/);assert.equal(s.keys.close,'Esc');
 assert.equal(s.layout,'rail');assert.equal(s.header,0);assert.equal(s.dir,'ltr');
});

test('Off and reduced motion tell the frame so; only a real accent colour reaches it',()=>{
 const build=options=>{const h=harness();const children=[];const win={isDestroyed:()=>false,contentView:{children,addChildView(v){children.push(v);},removeChildView(){}}};
  const peek=createPeek({WebContentsView:FakeView,getWindow:()=>win,getState:()=>h.state,dispatch:()=>{},pageBounds:()=>({x:0,y:68,width:1200,height:800}),pagePreload:'p.cjs',partitionOf:()=>'persist:x',...options});
  peek.open({url:'https://a.test/',sourceTabId:h.state.activeTabId});return children[0].webContents.sent.filter(x=>x[0]==='acira:peek-frame-state').at(-1)[1];};
 const off=build({reducedMotion:()=>true,accent:()=>'#E11D48'});assert.equal(off.speed,'off');assert.equal(off.reducedMotion,true);assert.equal(off.accent,'#E11D48');
 const fast=build({motionSpeed:()=>'fast',accent:()=>'javascript:alert(1)'});assert.equal(fast.speed,'fast');assert.equal(fast.accent,'#3b6eea');
});

test('the Peek words come from the catalogs, in the app language, and the hint toast is an exact catalog sentence',()=>{
 const en=require('../src/i18n/en.json'),{TEXT}=require('../desktop/rewind/peek-hint.cjs');
 for(const id of ['peek.frameLabel','peek.openAsTab','peek.openInSplit','peek.download','peek.downloadTitle','peek.hint'])assert.equal(typeof en[id],'string',id);
 assert.equal(en['peek.hint'],TEXT,'the toast text reverse-maps to peek.hint, so it shows translated');
 const {setLanguage,tm}=require('../desktop/tm.cjs');setLanguage('de');
 try{
  const h=harness();h.peek.open({url:'https://a.test/',sourceTabId:h.state.activeTabId});
  const frame=h.children.at(-2),s=frame.webContents.sent.filter(x=>x[0]==='acira:peek-frame-state').at(-1)[1];
  assert.equal(s.labels.openAsTab,tm('peek.openAsTab'));assert.notEqual(s.labels.openAsTab,'Open as tab');assert.equal(s.labels.back,tm('app.back'));assert.equal(s.labels.openAsTab,'Als Tab öffnen');
 }finally{setLanguage('en');}
});

// Item 17, the Link preview marker: the sidebar draws a card with the preview's site icon beside the source's icon, so the peek-state event carries it.
test('the preview\'s site icon: the icon kept for its site shows at once, the page\'s own icon replaces it, a new document clears it, a late answer is dropped',()=>{
 const asked=[],stored={'https://docs.test/a':'data:image/png;base64,KEPT','https://next.test/b':'data:image/png;base64,NEXTKEPT'};
 const h=harness({storedIcon:(profile,url)=>stored[url]||'',resolveIcon:(wc,options)=>asked.push({wc,...options})}),source=h.state.activeTabId;
 h.peek.open({url:'https://docs.test/a',sourceTabId:source});
 const view=h.children.at(-1).webContents;
 assert.equal(h.events.at(-1).peek.favicon,'data:image/png;base64,KEPT','a site seen before shows its kept icon from the first event');
 assert.equal(h.events.at(-1).peek.sourceTabId,source);
 view.emit('page-favicon-updated',{},['https://docs.test/icon.png','data:image/png;base64,x','javascript:alert(1)']);
 assert.equal(asked.length,1);assert.deepEqual(asked[0].announced,['https://docs.test/icon.png'],'only web addresses are asked for');
 assert.equal(asked[0].pageUrl,'https://docs.test/a');assert.equal(asked[0].current(),true);
 asked[0].deliver({data:'data:image/png;base64,OWN',url:'https://docs.test/icon.png'});
 assert.equal(h.events.at(-1).peek.favicon,'data:image/png;base64,OWN','the page\'s own icon replaces the kept one');
 // the same publish carries it again (layout changes), and the frame's own state is not widened by it
 h.peek.relayout();assert.equal(h.events.at(-1).peek.favicon,'data:image/png;base64,OWN');
 // a new document: the kept icon of the new site, not the old page's
 view.url='https://next.test/b';view.emit('did-navigate',{});
 assert.equal(h.events.at(-1).peek.favicon,'data:image/png;base64,NEXTKEPT','a new document clears the old icon for the new site\'s kept one');
 view.emit('page-favicon-updated',{},['https://next.test/i.png']);const second=asked.at(-1);
 view.url='https://third.test/c';view.emit('did-navigate',{});
 assert.equal(second.current(),false,'an answer for the previous document is no longer wanted');
 second.deliver({data:'data:image/png;base64,LATE',url:'https://next.test/i.png'});
 assert.equal(h.events.at(-1).peek.favicon,'','a late answer neither shows nor is kept');
 // too heavy for an event: dropped
 view.emit('page-favicon-updated',{},['https://third.test/i.png']);asked.at(-1).deliver({data:'data:image/png;base64,'+'A'.repeat(70000),url:'x'});
 assert.equal(h.events.at(-1).peek.favicon,'');
 assert.equal(h.peek.handle({type:'peek.state'}).peek.favicon,'','the state request carries it too');
 h.peek.close();assert.equal(h.events.at(-1).peek,null,'closing sends peek null: the card slides back');
});

test('a preview with no icon service or a failing one still opens; the card keeps its globe',()=>{
 const h=harness({resolveIcon:()=>{throw new Error('boom');},storedIcon:()=>{throw new Error('boom');}}),source=h.state.activeTabId;
 assert.equal(h.peek.open({url:'https://docs.test/a',sourceTabId:source}).ok,true);
 const view=h.children.at(-1).webContents;view.emit('page-favicon-updated',{},['https://docs.test/icon.png']);
 assert.equal(h.events.at(-1).peek.favicon,'');assert.equal(h.events.at(-1).peek.url,'https://docs.test/a');
});

// Right-click inside the preview: the page menu a tab has, for the tab the preview came from.
test('right-click in the preview asks for the page menu for the source tab, over where the preview page is; nothing after it closes or when it shows an error card',()=>{
 const asked=[],h=harness({contextMenu:call=>asked.push(call)}),source=h.state.activeTabId;
 h.peek.open({url:'https://docs.test/a',sourceTabId:source});
 const view=h.children.at(-1),params={x:40,y:30,linkURL:'https://x.test/'};
 assert.equal(h.peek.sourceOf(view.webContents),source,'the preview\'s own page knows its tab');
 assert.equal(h.peek.sourceOf({isDestroyed:()=>false}),null,'any other contents is not a preview page');
 view.webContents.emit('context-menu',{},params);
 assert.equal(asked.length,1);assert.equal(asked[0].wc,view.webContents);assert.equal(asked[0].sourceTabId,source);assert.equal(asked[0].params,params);assert.deepEqual(asked[0].bounds,view.bounds,'the menu opens over the page view');
 // a page that failed to load shows the card's own error state, a file link its download notice: no page menu behind them
 view.webContents.emit('did-fail-load',{},-105,'ERR_NAME_NOT_RESOLVED','https://docs.test/a',true);view.webContents.emit('context-menu',{},params);assert.equal(asked.length,1,'not over an error card');
 h.peek.close();
 view.webContents.emit('context-menu',{},params);assert.equal(asked.length,1,'a closed preview has no menu');
 assert.equal(h.peek.sourceOf(view.webContents),null);
});

test('a menu that cannot be built never breaks the preview',()=>{
 const h=harness({contextMenu:()=>{throw new Error('boom');}}),source=h.state.activeTabId;h.peek.open({url:'https://docs.test/a',sourceTabId:source});
 const view=h.children.at(-1);assert.doesNotThrow(()=>view.webContents.emit('context-menu',{},{x:1,y:1}));assert.equal(h.peek.active,true);
});

// Founder-reported by a tester in 13.3 (Windows): the preview's menu stayed open, and a second right-click did nothing. A tab's page closes the open menu on every
// press (main.cjs ensurePage, before-mouse-event); the preview's page and frame did not.
test('a press in the preview or in its frame closes the preview\'s page menu; so does closing or opening it as a tab; moving or letting go does not',()=>{
 let gone=0;const h=harness({dismissMenu:()=>{gone++;}}),source=h.state.activeTabId;
 h.peek.open({url:'https://docs.test/a',sourceTabId:source});
 const frame=h.children.at(-2),view=h.children.at(-1);
 view.webContents.emit('before-mouse-event',{},{type:'mouseMove'});view.webContents.emit('before-mouse-event',{},{type:'mouseUp',button:'left'});frame.webContents.emit('before-mouse-event',{},{type:'mouseMove'});
 assert.equal(gone,0,'moving over the preview or letting go leaves the menu');
 view.webContents.emit('before-mouse-event',{},{type:'mouseDown',button:'left'});assert.equal(gone,1,'a click elsewhere in the preview closes it');
 view.webContents.emit('before-mouse-event',{},{type:'mouseDown',button:'right'});assert.equal(gone,2,'a right-click closes the old menu first, so the new one opens at the new place');
 frame.webContents.emit('before-mouse-event',{},{type:'mouseDown',button:'left'});assert.equal(gone,3,'a click on the card\'s header or the backdrop around it');
 h.peek.close();assert.equal(gone,4,'closing the preview takes its menu with it');
 frame.webContents.emit('before-mouse-event',{},{type:'mouseDown',button:'left'});assert.equal(gone,4,'the frame lingers a moment to shrink the card away: a press on it then is no press in a preview');
 h.peek.open({url:'https://docs.test/b',sourceTabId:source});assert.equal(h.peek.promote('tab').ok,true);assert.equal(gone,5,'opening it as a tab takes its menu with it');
 assert.equal(h.peek.close(),false);assert.equal(gone,5,'nothing is open: nothing to close');
});

test('the preview\'s page loading another document or crashing closes the preview\'s page menu; a frame inside it or a move within the page does not',()=>{
 let gone=0;const h=harness({dismissMenu:()=>{gone++;}}),source=h.state.activeTabId;
 h.peek.open({url:'https://docs.test/a',sourceTabId:source});const view=h.children.at(-1);
 view.webContents.emit('did-start-navigation',{isMainFrame:false,isSameDocument:false});assert.equal(gone,0,'a frame inside the page');
 view.webContents.emit('did-start-navigation',{isMainFrame:true,isSameDocument:true});assert.equal(gone,0,'a move within the same document (an anchor, pushState)');
 view.webContents.emit('did-start-navigation',{isMainFrame:true,isSameDocument:false});assert.equal(gone,1,'another document in the page');
 view.webContents.emit('did-start-navigation',{},'https://docs.test/b',false,true);assert.equal(gone,2,'the older positional form of the same event');
 view.webContents.emit('render-process-gone',{},{reason:'crashed'});assert.equal(gone,3,'the page\'s process ended');
 h.peek.close();view.webContents.emit('did-start-navigation',{isMainFrame:true,isSameDocument:false});view.webContents.emit('render-process-gone',{},{reason:'crashed'});assert.equal(gone,4,'only the close itself after that: the closed preview\'s page is not listened to');
});

test('a menu that cannot be closed never breaks the preview',()=>{
 const h=harness({dismissMenu:()=>{throw new Error('boom');}}),source=h.state.activeTabId;h.peek.open({url:'https://docs.test/a',sourceTabId:source});
 const view=h.children.at(-1);assert.doesNotThrow(()=>view.webContents.emit('before-mouse-event',{},{type:'mouseDown',button:'left'}));
 assert.equal(h.peek.active,true);assert.equal(h.peek.close(),true);assert.equal(h.peek.active,false);
});

test('main closes only the preview\'s own page menu when the preview asks (a press in it, or it going away), never another open popup',()=>{
 const main=require('node:fs').readFileSync(require('node:path').join(__dirname,'../desktop/main.cjs'),'utf8');
 assert.match(main,/dismissMenu:\(\)=>\{if\(previewMenuUp\(layout\.overlay,pageContextMenu\)\)closeOverlay\(\);\}/,'only a page-context overlay that was opened from the preview');
 assert.match(main,/wc\.on\('before-mouse-event',\(_event,input\)=>\{[^]*?if\(input\.type==='mouseDown'\)\{if\(!questionToast\.holdsQuestion\(layout\.overlay\)\)closeOverlay\(false,false,undefined,'dismiss'\);/,'a tab\'s page keeps closing any open menu on a press (17 Nov: named a dismissal, the answer of a question card waiting for one; 17 Dec: never the notice of a task that waits for the person)');
 // 13.4: a menu belongs to the page it was opened over (the tab's page or the preview's page)
 assert.match(main,/pageContextMenu=\{tabId,run:menu\.run,at:Date\.now\(\),owner:wc\.id,/,'the menu knows its page');
 assert.match(main,/function closePageMenuOf\(wc\)\{try\{if\(pageMenuOf\(layout\.overlay,pageContextMenu,wc\.id\)\)\{closeOverlay\(\);return true;\}\}catch\{[^}]*\}return false;\}/,'only a page-context overlay opened over that very page (14.6 D197: it says whether it closed one, so a side panel page can close its own menu first)');
 assert.match(main,/wc\.on\('did-start-navigation',event=>\{if\(event\.isMainFrame&&!event\.isSameDocument\)\{closePageMenuOf\(wc\);/,'a tab page loading another document');
 assert.match(main,/wc\.on\('render-process-gone',\(_e,details\)=>\{closePageMenuOf\(wc\);/,'a tab page crashing');
 assert.match(main,/wc\.on\('destroyed',\(\)=>\{closePageMenuOf\(wc\);pageFullscreen\.leave\(entry\);\}\);/,'a tab page going away');
});

test('main wires one page menu for tabs and the preview: the same function, the source tab as owner, downloads from it, no extension rows',()=>{
 const main=require('node:fs').readFileSync(require('node:path').join(__dirname,'../desktop/main.cjs'),'utf8');
 assert.match(main,/wc\.on\('context-menu',\(_event,params\)=>\{if\(entry\.securedLocked\)return;showPageContextMenu\(wc,params,tab\.id,entry\.view\.getBounds\(\)\);\}\);/,'a tab\'s page shows the menu through the shared function');
 assert.match(main,/function showPageContextMenuNow\(wc,params,tabId,box,preview=false\)\{const menu=contextCommands\.menu\(wc,params\);if\(!menu\|\|!chromeView\|\|chromeView\.webContents\.isDestroyed\(\)\)return contextCommands\.popup\(wc,params,Menu,mainWindow\);pageContextMenu=\{tabId,run:menu\.run,at:Date\.now\(\),owner:wc\.id,\.\.\.\(preview\?\{preview:true\}:\{\}\),/);
 assert.match(main,/contextMenu:\(\{wc,params,sourceTabId,bounds\}\)=>showPageContextMenu\(wc,params,sourceTabId,bounds,true\)/,'the preview shows it for the tab it came from, marked as the preview\'s own menu');
 assert.match(main,/getContext:wc=>\{const from=peek\.sourceOf\(wc\),id=pageOwner\(pages,wc\)\|\|from,/,'the preview\'s page is owned by its source tab');
 assert.match(main,/extensionItems:\(wc,params\)=>peek\.sourceOf\(wc\)\?\[\]:/,'no extension rows for a preview page');
});

test('after a menu closes over the preview the keyboard goes back to the preview\'s page, not to the page behind it; never to an error card or a closed preview',()=>{
 const h=harness(),source=h.state.activeTabId;h.peek.open({url:'https://docs.test/a',sourceTabId:source});
 const view=h.children.at(-1),frame=h.children.at(-2);
 assert.equal(h.peek.focusTarget(),null,'not shown yet');
 view.webContents.emit('dom-ready');frame.webContents.ipc.emit('acira:peek-frame',{},'entered');
 assert.equal(h.peek.focusTarget(),view.webContents,'shown: its own page');
 view.webContents.emit('did-fail-load',{},-105,'ERR_NAME_NOT_RESOLVED','https://docs.test/a',true);
 assert.equal(h.peek.focusTarget(),null,'an error card holds the screen');
 h.peek.close();assert.equal(h.peek.focusTarget(),null);
 const main=require('node:fs').readFileSync(require('node:path').join(__dirname,'../desktop/main.cjs'),'utf8');
 assert.match(main,/function restoreVisibleFocus\(\)\{const preview=peek\.focusTarget\(\),entry=pages\.get\(state\.activeTabId\);[^]*?if\(preview\)focusContents\(preview\);else if\(entry&&/);
});

// Beta 14.0, the mini player (EDICT, Discord, 19 Nov): a player opened in a link preview is a now-playing card, and keeps being one as a tab.
test('a preview\'s page is attached to the media listener by the preview\'s own id, and its sound travels with the preview\'s state',()=>{
 const attached=[];const h=harness({attachMedia:(id,wc,send,options)=>attached.push({id,wc,send,options})}),source=h.state.activeTabId;
 h.peek.open({url:'https://video.test/watch',sourceTabId:source});
 assert.equal(attached.length,1);assert.equal(attached[0].id,'peek:'+source);assert.equal(attached[0].wc,h.children.at(-1).webContents);
 assert.equal(attached[0].options.unseen(),false,'a preview is in front: never an unseen page');
 assert.equal(h.events.at(-1).peek.media,undefined,'nothing plays yet: the state says nothing of media');
 attached[0].send({media:'playing',mediaAt:41});
 const playing=h.events.at(-1).peek;assert.equal(playing.media,'playing');assert.equal(playing.mediaAt,41);assert.equal(playing.mediaId,'peek:'+source);assert.equal(playing.muted,false);
 assert.deepEqual(h.peek.mediaTabs(),[{id:'peek:'+source,media:'playing',mediaAt:41}],'Alt+P reads it like a tab\'s sound');
 attached[0].send({media:'paused'});assert.equal(h.events.at(-1).peek.media,'paused');assert.equal(h.peek.mediaTabs()[0].media,'paused');
 attached[0].send({media:null});assert.equal(h.events.at(-1).peek.media,undefined);assert.deepEqual(h.peek.mediaTabs(),[]);
 assert.equal(h.peek.handle({type:'peek.state'}).peek.media,undefined,'the state answer carries it too');
});

test('the card\'s mute reaches the preview\'s page; opened as a tab it stays muted; a closed preview has no sound row',()=>{
 const attached=[];const h=harness({attachMedia:(id,wc,send)=>attached.push({id,send})}),source=h.state.activeTabId;
 h.peek.open({url:'https://video.test/watch',sourceTabId:source});const view=h.children.at(-1);attached[0].send({media:'playing',mediaAt:5});
 assert.deepEqual(h.peek.handle({type:'peek.mute',muted:true}),{ok:true});assert.equal(view.webContents.muted,true);assert.equal(h.events.at(-1).peek.muted,true);
 assert.throws(()=>h.peek.handle({type:'peek.mute',muted:true,extra:1}),/Unexpected/);assert.deepEqual(h.peek.handle({type:'peek.mute',muted:'yes'}),{ok:false});
 const result=h.peek.handle({type:'peek.promote'});assert.equal(result.ok,true);
 assert.equal(h.state.tabs.find(t=>t.id===result.tabId).muted,true,'the page was muted: the tab it became is too (the tab\'s own state would unmute the page)');
 assert.deepEqual(h.peek.mediaTabs(),[],'no preview, no preview row');assert.equal(h.events.at(-1).peek,null);
});

test('main keeps the open preview\'s volume level (prune lists its id) and gives the preview\'s page to the media listener',()=>{
 const h=harness({attachMedia:()=>{}}),source=h.state.activeTabId;
 assert.deepEqual(h.peek.mediaIds(),[]);h.peek.open({url:'https://video.test/watch',sourceTabId:source});assert.deepEqual(h.peek.mediaIds(),['peek:'+source]);h.peek.close();assert.deepEqual(h.peek.mediaIds(),[]);
 const main=require('node:fs').readFileSync(require('node:path').join(__dirname,'../desktop/main.cjs'),'utf8');
 assert.match(main,/mediaControls\.prune\(\[\.\.\.state\.tabs\.map\(t=>t\.id\),\.\.\.sidePanelSites\.siteIds\(\),\.\.\.peek\.mediaIds\(\)\]\)/);
 assert.match(main,/attachMedia:\(id,wc,send,options\)=>mediaControls\.attach\(id,wc,send,options\)/);
 assert.match(main,/if\(adopted&&!wc\.isDestroyed\(\)&&wc\.isCurrentlyAudible\(\)\)send\(\{audible:true\}\)/,'an adopted page that is already audible shows its sound badge at once');
});

// 14.6 (EDICT, Windows, 26 Nov): "the Peek window always closes when I switch tabs, it should remain". A preview belongs to the tab it was opened from.
const tick=()=>new Promise(r=>setTimeout(r,5));
function twoTabs(extra={}){
 const shown={value:true},focused=[],h=harness({shows:id=>shown.value&&h.state.activeTabId===id,focusPage:wc=>focused.push(wc),...extra}),a=h.state.activeTabId;
 h.dispatch({type:'tab.new',url:'https://other.test/'});const b=h.state.activeTabId;h.select(a);
 const open=(url='https://docs.test/a',tab=a)=>{h.peek.open({url,sourceTabId:tab});const [frame,view]=h.children.slice(-2);const shots=[];view.webContents.capturePage=()=>{shots.push(1);return Promise.resolve({isEmpty:()=>false,toJPEG:()=>Buffer.from('picture-of-'+url)});};
  frame.webContents.ipc.emit('acira:peek-frame',{},'entered');view.webContents.emit('dom-ready');return {frame,view,shots};};
 // what main does on a switch: the committed state (peek.onState), then the interface's layout, whose pages it places before restore()
 const go=tab=>{h.select(tab);h.peek.onState(h.state);};
 const told=frame=>frame.webContents.sent.filter(x=>x[0]==='acira:peek-frame-state').map(x=>x[1]);
 return {h,a,b,open,go,told,shown,focused};
}

test('14.6: switching away hides the preview without closing it: same page alive, both views off the window, the frame back to how it stood before opening',async()=>{
 const {h,a,b,open,go,told}=twoTabs(),{frame,view,shots}=open();assert.equal(view.visible,true);
 go(b);
 assert.equal(view.webContents.destroyed,false,'the page lives on');assert.equal(frame.webContents.destroyed,false,'so does its card');
 assert.ok(!h.children.includes(view)&&!h.children.includes(frame),'nothing of it covers the other tab');
 assert.equal(h.peek.active,false);assert.equal(h.events.at(-1).peek,null);assert.deepEqual(told(frame).at(-1),{park:true});
 assert.equal(shots.length,1,'a picture of the page is asked for, for the way back');
 assert.equal(h.peek.restore(),false,'nothing comes back while another tab is on screen');assert.ok(!h.children.includes(view));
});

test('14.6: coming back shows it as it was: the same page (no reload), over its tab only once the layout shows that tab, on its own opening round the picture it was left with, with the keyboard',async()=>{
 const {h,a,b,open,go,told,shown,focused}=twoTabs(),{frame,view}=open();let loads=0;const load=view.webContents.loadURL.bind(view.webContents);view.webContents.loadURL=url=>{loads++;return load(url);};
 go(b);await tick();go(a);
 assert.ok(!h.children.includes(view),'not on the state alone: the old tab may still be on screen');shown.value=false;assert.equal(h.peek.restore(),false,'nor while the layout does not show the tab');shown.value=true;
 assert.equal(h.peek.restore(),true);assert.equal(h.children.at(-1),view);assert.equal(h.children.at(-2),frame,'the same two views, on top');assert.equal(loads,0,'no reload');assert.equal(view.webContents.destroyed,false);
 assert.equal(view.visible,false,'the page view waits for the card, as on opening');
 const sized=[],set=view.setBounds.bind(view);view.setBounds=box=>{sized.push([box.height,view.visible]);set(box);};
 const back=told(frame).filter(m=>m.returnSeq===1);assert.equal(back[0].still,'data:image/jpeg;base64,'+Buffer.from('picture-of-https://docs.test/a').toString('base64'),'the card opens round the picture of the page');
 assert.equal(back[0].url,'https://docs.test/a');
 frame.webContents.ipc.emit('acira:peek-frame',{},'entered');assert.equal(view.visible,true,'then the page itself');
 const full=view.bounds.height;assert.deepEqual(sized.slice(-2),[[full-1,true],[full,true]],'woken as it is shown: one pixel, then its own size (a page photographed as it left gives no new frame until its size changes)');assert.deepEqual(focused,[view.webContents],'the keyboard is back in it, through main\'s focus gate');
 assert.ok(told(frame).slice(told(frame).indexOf(back[0])+1).every(m=>m.still===undefined),'the picture is sent once');
 // and again: leave and come back a second time
 go(b);go(a);h.peek.restore();assert.equal(told(frame).at(-1).returnSeq,2);assert.equal(h.children.at(-1),view);
});

test('14.6: each tab keeps its own preview, and Esc, the close button or a click outside close only the one on screen',()=>{
 const {h,a,b,open,go}=twoTabs(),one=open('https://docs.test/a',a);go(b);const two=open('https://docs.test/b',b);
 assert.equal(one.view.webContents.destroyed,false,'opening one on another tab does not close the first');assert.deepEqual(h.peek.mediaIds().sort(),['peek:'+a,'peek:'+b].sort());
 two.view.webContents.emit('before-input-event',{preventDefault:()=>{}},{type:'keyDown',key:'Escape'});assert.equal(two.view.webContents.destroyed,true);assert.equal(one.view.webContents.destroyed,false,'the hidden one is not touched');
 go(a);assert.equal(h.peek.restore(),true);assert.equal(h.children.at(-1),one.view);
 one.frame.webContents.ipc.emit('acira:peek-frame',{},'close');assert.equal(one.view.webContents.destroyed,true);go(b);go(a);assert.equal(h.peek.restore(),false,'a closed preview stays closed');
});

test('14.6: closing the tab closes its hidden preview; Open as tab still keeps the same page after a return; the window closing closes them all',()=>{
 const {h,a,b,open,go}=twoTabs(),one=open();go(b);
 h.dispatch({type:'tab.close',id:a});h.peek.onState(h.state);assert.equal(one.view.webContents.destroyed,true,'its tab is gone, so is it');assert.equal(one.frame.webContents.destroyed,true);
 const t=twoTabs(),kept=t.open();t.go(t.b);t.go(t.a);t.h.peek.restore();kept.frame.webContents.ipc.emit('acira:peek-frame',{},'entered');const before=t.h.state.tabs.length;kept.frame.webContents.ipc.emit('acira:peek-frame',{},'tab');
 assert.equal(t.h.state.tabs.length,before+1);assert.equal(kept.view.webContents.destroyed,false,'the same page became the tab');
 const w=twoTabs(),x=w.open();w.go(w.b);const y=w.open('https://docs.test/b',w.b);w.h.peek.closeAll();assert.equal(x.view.webContents.destroyed,true);assert.equal(y.view.webContents.destroyed,true);assert.deepEqual(w.h.peek.mediaIds(),[]);
});

test('14.6: a hidden preview that plays keeps its now-playing row, and its mute reaches that page',()=>{
 let send;const {h,a,b,open,go}=twoTabs({attachMedia:(_id,_wc,s)=>{send=s;}}),one=open();send({media:'playing',mediaAt:7});
 go(b);
 const event=h.events.at(-1);assert.equal(event.peek,null);assert.equal(event.parked.length,1);assert.deepEqual([event.parked[0].sourceTabId,event.parked[0].media,event.parked[0].mediaId,event.parked[0].mediaAt],[a,'playing','peek:'+a,7]);
 assert.deepEqual(h.peek.mediaTabs(),[{id:'peek:'+a,media:'playing',mediaAt:7}],'Alt+P and the main sound still see it');
 assert.deepEqual(h.peek.handle({type:'peek.mute',muted:true,sourceTabId:a}),{ok:true});assert.equal(one.view.webContents.muted,true);assert.deepEqual(h.peek.handle({type:'peek.mute',muted:true}),{ok:false},'without a tab it means the shown one: none here');
 send({media:'paused'});assert.equal(h.events.at(-1).parked[0].media,'paused','changes while hidden are told');send({media:null});assert.deepEqual(h.events.at(-1).parked,[]);
 assert.equal(h.peek.sourceOf(one.view.webContents),a,'the hidden page is still known as the tab\'s');
});

test('14.6: tab sleep treats a hidden preview as a hidden tab: listed, checked by the same page record, let go with its place kept, and reopened (reloaded) when its tab is shown',async()=>{
 const {h,a,b,open,go}=twoTabs(),one=open();assert.deepEqual(h.peek.sleepTabs(),[],'the one on screen never sleeps');assert.equal(h.peek.sleepEntry('peek:'+a),null);
 go(b);
 const [listed]=h.peek.sleepTabs();assert.deepEqual([listed.id,listed.url,listed.contentKind,listed.loading],['peek:'+a,'https://docs.test/a','web',false]);
 const entry=h.peek.sleepEntry('peek:'+a);assert.equal(entry.view,one.view);assert.equal(entry.privateTab,false);assert.deepEqual(entry.capture,[]);assert.equal(h.peek.sleepEntry('peek:'+a),entry,'one record, so a freeze is remembered');
 const sent=[];entry.frozen=true;entry.freezeLease={sendCommand:(m,p)=>{sent.push([m,p.state]);return Promise.resolve();},release:()=>sent.push(['released'])};
 go(a);h.peek.restore();await tick();assert.deepEqual(sent,[['Page.setWebLifecycleState','active'],['released']],'a frozen one is woken before it is shown');go(b);
 one.view.webContents.executeJavaScript=()=>Promise.resolve([0,420]);
 assert.deepEqual(await h.peek.discard('peek:'+a),{slept:true});assert.equal(one.view.webContents.destroyed,true,'its page is closed');assert.equal(one.frame.webContents.destroyed,true);assert.deepEqual(h.peek.sleepTabs(),[]);assert.deepEqual(h.peek.mediaIds(),[]);
 assert.deepEqual(await h.peek.discard('peek:'+a),{slept:false,reason:'gone'});
 go(a);assert.equal(h.peek.restore(),true);const fresh=h.children.at(-1);assert.notEqual(fresh,one.view);assert.equal(fresh.webContents.url,'https://docs.test/a','reloaded, as a slept tab is');
 const ran=[];fresh.webContents.executeJavaScript=code=>{ran.push(code);return Promise.resolve();};fresh.webContents.emit('did-finish-load');assert.deepEqual(ran,['scrollTo(0,420)'],'where it was read to');
});

test('14.6: main brings a hidden preview back after the layout\'s pages are placed, keeps the fast switch off for it, closes them all with the window, and sleeps them as tabs',()=>{
 const main=require('node:fs').readFileSync(require('node:path').join(__dirname,'../desktop/main.cjs'),'utf8');
 assert.match(main,/for\(const \[id,entry\] of presentation\)\{[\s\S]*?\n[^\n]*peek\.restore\(\);pageFrames\.relayout\(\);/,'after the pages are placed, under this layout\'s dimming and popups');
 assert.match(main,/shows:id=>layout\.visible!==false&&Boolean\(layout\.views\?\.some\(view=>view\.tabId===id\)\),focusPage:wc=>focusContents\(wc\),mediaSeen:id=>mediaControls\.seen\(id\)/);
 assert.match(main,/pageFullscreen\.any\(\)\|\|peekOpen\|\|peek\.active\|\|peek\.holds\(state\.activeTabId\),/,'no early presentation of a page whose preview is about to come back');
 assert.match(main,/peek\.closeAll\(\);extensionPanel\.destroy\(\)/,'the window closing');
 assert.match(main,/function setFrozen\(id,frozen\)\{return \(pageFreezer\|\|=createFreezer\(\{entryOf:key=>pages\.get\(key\)\|\|peek\.sleepEntry\(key\),/);
 assert.match(main,/t\.contentKind==='web'&&pages\.has\(t\.id\)&&!t\.error\),\.\.\.peek\.sleepTabs\(\)\]/);
 assert.match(main,/async protectedReason\(tab,choice,context\)\{const entry=pages\.get\(tab\.id\)\|\|peek\.sleepEntry\(tab\.id\),/,'the same keep-awake rules as a tab');
 assert.match(main,/async sleep\(id\)\{if\(peek\.sleepEntry\(id\)\)return peek\.discard\(id\);/);
});

test('14.6: the frame stands as before opening when parked, and returns on its own opening round the picture (no loader, nothing fetched)',()=>{
 const html=require('node:fs').readFileSync(require('node:path').join(__dirname,'../desktop/rewind/peek-frame.html'),'utf8');
 assert.match(html,/default-src 'none'; font-src 'self';/,'the frame still loads nothing but its font');
 assert.match(html,/if\(state\.park\)\{reset\(\);return;\}/);assert.match(html,/state\.still\.startsWith\('data:image\/jpeg;base64,'\)/);
 assert.match(html,/createImageBitmap\(new Blob\(\[bytes\],\{type:'image\/jpeg'\}\)\)\.then\(/,'decoded from the bytes handed over, then the opening starts');assert.match(html,/if\(latest&&latest\.geometry&&!started&&!leaving\)enter\(latest\);/,'the same opening function, from the same link');
 assert.match(html,/body\.pictured #matrix,body\.pictured #host\{visibility:hidden\}/,'no loader over the picture');
 assert.match(html,/<canvas id="still" aria-hidden="true" hidden><\/canvas>/);
 assert.match(html,/if\(!still\)return;\n holding=true;/,'with no picture it opens as it first did, loader and all');assert.match(html,/comeBack\(state\);if\(holding\)return;\}/);
});
