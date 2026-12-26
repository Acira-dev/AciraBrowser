'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {EventEmitter}=require('node:events');
const {createContextCommands,selectionURL,compact}=require('../desktop/browser-services/context-commands.cjs');
function setup(extra={}){let url='https://top.example/',owner={tabId:'clicked',profileId:'profile-A',searchEngine:'duckduckgo',private:false},dead=false;const calls=[],frame={url:'https://child.example/',isDestroyed:()=>dead,executeJavaScript:async script=>calls.push(['script',script])},wc=Object.assign(new EventEmitter(),{mainFrame:{},getURL:()=>url,isDestroyed:()=>dead,navigationHistory:{canGoBack:()=>false,canGoForward:()=>true},downloadURL:(...v)=>calls.push(['download',...v]),copyImageAt:(...v)=>calls.push(['image',...v]),inspectElement(){},session:{}});const service=createContextCommands({getContext:()=>owner,clipboard:{writeText:v=>calls.push(['clipboard',v])},openTab:v=>calls.push(['tab',v]),openWindow:v=>calls.push(['window',v]),command:v=>calls.push(['command',v]),...extra});return {service,wc,frame,calls,setOwner:v=>owner=v,navigate:()=>{url='https://elsewhere.example/';},destroy:()=>dead=true};}
test('context actions preserve clicked profile/tab and configured selection engine, rejecting stale navigation',async()=>{const f=setup(),items=f.service.build(f.wc,{frame:f.frame,linkURL:'https://destination.example/',selectionText:'a & b + c',editFlags:{canCopy:true}}),find=id=>items.find(i=>i.id===id);await find('link-tab').click();assert.deepEqual(f.calls[0],['tab',{url:'https://destination.example/',background:true,profileId:'profile-A',tabId:'clicked'}]);await find('link-private').click();assert.deepEqual(f.calls[1],['window',{url:'https://destination.example/',private:true}]);await find('selection-search').click();assert.equal(new URL(f.calls[2][1].url).searchParams.get('q'),'a & b + c');assert.equal(new URL(f.calls[2][1].url).hostname,'duckduckgo.com');f.navigate();await find('link-copy').click();assert.equal(f.calls.length,3);});
test('media and image enabled state reflects engine flags and frame is retained',async()=>{const f=setup(),items=f.service.build(f.wc,{frame:f.frame,srcURL:'https://media.example/movie.mp4',mediaType:'video',mediaFlags:{isPaused:true,hasAudio:false,canLoop:true,canSave:false,canToggleControls:true,canShowPictureInPicture:true}});assert.equal(items.find(i=>i.id==='media-save').enabled,false);assert.equal(items.find(i=>i.id==='media-mute').enabled,false);assert.equal(items.find(i=>i.id==='media-pip').enabled,true);await items.find(i=>i.id==='media-play').click();assert.equal(f.calls[0][0],'script');assert.match(f.calls[0][1],/movie.mp4/);f.frame.url='https://child.example/replaced';await items.find(i=>i.id==='media-play').click();assert.equal(f.calls.length,1);});
test('private context never opens a link in an ordinary session; unsafe URLs never become actions',()=>{const f=setup();f.setOwner({tabId:'private-tab',profileId:'private-1',private:true});const items=f.service.build(f.wc,{frame:f.frame,linkURL:'https://destination.example/'});assert.equal(items.some(i=>i.id==='link-private'),false);const empty=f.service.build(f.wc,{frame:f.frame,linkURL:'javascript:alert(1)',srcURL:'file:///secret',mediaType:'image'});assert.equal(empty.some(i=>i.id==='link-tab'||i.id==='image-tab'||i.id==='image-save'),false);assert.equal(selectionURL('x','google').startsWith('https://www.google.com/search'),true);assert.deepEqual(compact([{type:'separator'},false,{label:'A'},{type:'separator'},{type:'separator'}]),[{label:'A'}]);});
test('clean-copy is explicit, keeps original copy and never rewrites a signed destination',async()=>{const f=setup(),url='https://destination.example/article?lang=ar&utm_source=news#part',items=f.service.build(f.wc,{frame:f.frame,linkURL:url});await items.find(i=>i.id==='link-copy').click();assert.equal(f.calls.at(-1)[1],url);await items.find(i=>i.id==='link-copy-clean').click();assert.equal(f.calls.at(-1)[1],'https://destination.example/article?lang=ar#part');await items.find(i=>i.id==='link-tab').click();assert.equal(f.calls.at(-1)[1].url,url);assert.equal(f.service.build(f.wc,{frame:f.frame,linkURL:'https://destination.example/?signature=abc&utm_source=news'}).some(i=>i.id==='link-copy-clean'),false);});
test('configured custom selection target is native-validated and an invalid provider disables search without a fallback request',async()=>{
 const f=setup({resolveSelectionSearch:(_wc,text)=>({url:'https://own.example/?q='+encodeURIComponent(text),engineName:'Own & search'})}),item=f.service.build(f.wc,{frame:f.frame,selectionText:'!p literal'}).find(item=>item.id==='selection-search');assert.match(item.label,/Own && search/);await item.click();assert.equal(new URL(f.calls[0][1].url).hostname,'own.example');assert.equal(new URL(f.calls[0][1].url).searchParams.get('q'),'!p literal');for(const resolveSelectionSearch of [()=>{throw new Error('bad local configuration');},()=>({url:'javascript:alert(1)'})]){const blocked=setup({resolveSelectionSearch}),action=blocked.service.build(blocked.wc,{frame:blocked.frame,selectionText:'private terms'}).find(item=>item.id==='selection-search');assert.equal(action.enabled,false);await action.click();assert.equal(blocked.calls.length,0);}
});
test('native sameURL main or child navigation, private-owner change and session replacement revoke every captured context action',async()=>{
 const changes=[f=>f.wc.emit('did-start-navigation',{isMainFrame:true},f.wc.getURL(),false,true),f=>f.wc.emit('did-start-navigation',{isMainFrame:false},f.frame.url,false,false),f=>f.setOwner({tabId:'clicked',profileId:'profile-A',private:true}),f=>{f.wc.session={};}];
 for(const change of changes){const f=setup(),action=f.service.build(f.wc,{frame:f.frame,linkURL:'https://target.example/'}).find(item=>item.id==='link-tab');change(f);await action.click();assert.equal(f.calls.length,0);}
 const f=setup();f.service.build(f.wc,{frame:f.frame,linkURL:'https://target.example/'});f.service.build(f.wc,{frame:f.frame,linkURL:'https://target.example/'});assert.equal(f.wc.listenerCount('did-start-navigation'),2);
});
test('private or unknown dictionary ownership disables learning even when its click is invoked; password and invalid words expose no spelling action',async()=>{
 const f=setup();let learned=0;f.wc.session.isPersistent=()=>false;f.wc.session.addWordToSpellCheckerDictionary=()=>{learned++;return true;};f.setOwner({tabId:'clicked',profileId:'profile-A',private:true});let params={frame:f.frame,isEditable:true,misspelledWord:'AciraWord',dictionarySuggestions:['Acira']},action=f.service.build(f.wc,params).find(item=>item.id==='spelling-learn');assert.equal(action.enabled,false);assert.match(action.label,/private/);await action.click();assert.equal(learned,0);
 f.setOwner({tabId:'clicked',profileId:'profile-A'});f.wc.session.isPersistent=()=>true;action=f.service.build(f.wc,params).find(item=>item.id==='spelling-learn');assert.equal(action.enabled,false);await action.click();assert.equal(learned,0);
 for(const selected of [{...params,formControlType:'input-password'},{...params,misspelledWord:'two words'},{...params,misspelledWord:'x'.repeat(129)}])assert.equal(f.service.build(f.wc,selected).some(item=>item.id?.startsWith('spelling-')),false);
});
test('ordinary native dictionary false result gives truthful feedback while true is accepted; private switch before clicking never reaches native word API',async()=>{
 const feedback=[],f=setup({notify:message=>feedback.push(message)});let calls=0,accepted=false;f.wc.session.isPersistent=()=>true;f.wc.session.addWordToSpellCheckerDictionary=()=>{calls++;return accepted;};const params={frame:f.frame,isEditable:true,misspelledWord:'AciraWord',dictionarySuggestions:[null,'Acira']};let action=f.service.build(f.wc,params).find(item=>item.id==='spelling-learn');assert.equal(action.enabled,true);assert.match(action.toolTip,/system dictionary/);await action.click();assert.equal(feedback.length,1);assert.match(feedback[0],/could not be saved/);accepted=true;await action.click();assert.equal(calls,2);assert.equal(feedback.length,1);
 action=f.service.build(f.wc,params).find(item=>item.id==='spelling-learn');f.setOwner({tabId:'clicked',profileId:'profile-A',private:true});await action.click();assert.equal(calls,2);
});
test('link menu: "Open link in private tab" from an ordinary tab; a private tab keeps its links private and has no Peek',async()=>{
  const f=setup({peek:v=>f.calls.push(['peek',v])}),link={frame:f.frame,linkURL:'https://destination.example/'};
  let items=f.service.build(f.wc,link);await items.find(i=>i.id==='link-private-tab').click();
  assert.deepEqual(f.calls[0],['tab',{url:'https://destination.example/',background:false,profileId:'profile-A',tabId:'clicked',privacy:'private'}]);
  assert.ok(items.some(i=>i.id==='link-peek'),'an ordinary tab still can peek');
  const preview=items.find(i=>i.id==='link-peek');assert.deepEqual([preview.label,preview.shortcut],['Preview link','Alt+Click'],'the link menu says Preview link and shows its gesture');
  assert.equal(f.service.menu(f.wc,link).items.find(i=>i.id==='link-peek').shortcut,'Alt+Click','the gesture reaches the menu the interface draws');
  f.setOwner({tabId:'p',profileId:'profile-A',private:true,privateTab:true});items=f.service.build(f.wc,link);
  assert.equal(items.some(i=>i.id==='link-private-tab'||i.id==='link-private'||i.id==='link-peek'),false,'no second private offer, no Peek (it would use the ordinary session)');
  await items.find(i=>i.id==='link-tab').click();assert.deepEqual(f.calls.at(-1),['tab',{url:'https://destination.example/',background:true,profileId:'profile-A',tabId:'p',privacy:'private'}]);
  await items.find(i=>i.id==='link-window').click();assert.deepEqual(f.calls.at(-1),['window',{url:'https://destination.example/',profileId:'profile-A',tabId:'p',private:true}]); // the tab it came from goes with it (Payments P2c: main opens a link from a payment page beside it)
});

test('Tor link tabs are offered only where the bundled engine is supported; ordinary private tabs remain available',()=>{
 // The bundled Tor exists for Windows, Mac (Apple chip and Intel) and 64-bit Intel/AMD Linux; not for ARM Linux or other systems. The machine running
 // the test must not decide the answer, so each case names its processor.
 for(const [platform,arch,tor] of [['darwin','arm64',true],['darwin','x64',true],['linux','x64',true],['linux','arm64',false],['win32','x64',true],['win32','arm64',true],['freebsd','x64',false]]){
  const f=setup({platform,arch}),items=f.service.build(f.wc,{frame:f.frame,linkURL:'https://destination.example/'});
  assert.equal(items.some(i=>i.id==='link-tor-tab'),tor,platform+' '+arch);
  assert.ok(items.some(i=>i.id==='link-private-tab'));
 }
});

test('page menu rows show the live key of the command they run (and editing rows the system keys)',()=>{
 const live={back:'Alt+←',reload:'Ctrl+Shift+Y'},f=setup({keyFor:id=>live[id],platform:'win32'});
 const keys=Object.fromEntries(f.service.menu(f.wc,{frame:f.frame,editFlags:{}}).items.filter(i=>i.id).map(i=>[i.id,i.shortcut]));
 assert.equal(keys.back,'Alt+←');assert.equal(keys.reload,'Ctrl+Shift+Y');assert.equal(keys.print,undefined,'a cleared key shows nothing');
 const selection=Object.fromEntries(f.service.menu(f.wc,{frame:f.frame,selectionText:'words',editFlags:{canCopy:true,canSelectAll:true}}).items.filter(i=>i.id).map(i=>[i.id,i.shortcut]));
 assert.equal(selection['selection-copy'],'Ctrl+C');
});

test('a Link preview\'s page menu: the same items for the tab it came from, Open link beside that tab, downloads start from that tab, no Print or Save page',async()=>{
 const f=setup({peek:()=>{}}),from=[];
 f.setOwner({tabId:'source',profileId:'profile-A',private:false,preview:true,searchEngine:'duckduckgo',downloadURL:url=>from.push(url)});
 const link={frame:f.frame,linkURL:'https://destination.example/file.zip'},ids=items=>items.map(i=>i.id).filter(Boolean);
 let items=f.service.build(f.wc,link);
 for(const id of ['link-tab','link-foreground','link-peek','link-window','link-private-tab','link-private','link-save','link-copy'])assert.ok(ids(items).includes(id),'the link menu has '+id);
 await items.find(i=>i.id==='link-tab').click();
 assert.deepEqual(f.calls.at(-1),['tab',{url:'https://destination.example/file.zip',background:true,profileId:'profile-A',tabId:'source'}],'Open link in new tab opens beside the source tab, in its profile');
 await items.find(i=>i.id==='link-save').click();
 assert.deepEqual(from,['https://destination.example/file.zip'],'Save link as starts the download from the source tab (the preview\'s own page cancels downloads)');
 assert.equal(f.calls.some(c=>c[0]==='download'),false,'not from the preview page itself');
 const page=f.service.build(f.wc,{frame:f.frame});
 assert.equal(ids(page).some(id=>['print','save-page','save-pdf'].includes(id)),false,'Print and Save page would act on the page the preview came from');
 for(const id of ['back','forward','reload','inspect'])assert.ok(ids(page).includes(id),id+' is still in the page menu');
 const tabMenu=(f.setOwner({tabId:'tab',profileId:'profile-A',private:false}),ids(f.service.build(f.wc,{frame:f.frame})));
 for(const id of ['print','save-page','save-pdf'])assert.ok(tabMenu.includes(id),'a tab keeps '+id);
});

test('a Link preview from a private or Tor tab keeps its links private or Tor',async()=>{
 const f=setup();
 f.setOwner({tabId:'source',profileId:'profile-A',private:true,privateTab:true,tor:true,preview:true,downloadURL:()=>{}});
 const items=f.service.build(f.wc,{frame:f.frame,linkURL:'https://destination.example/'});
 await items.find(i=>i.id==='link-tab').click();assert.deepEqual(f.calls.at(-1),['tab',{url:'https://destination.example/',background:true,profileId:'profile-A',tabId:'source',privacy:'tor'}]);
 await items.find(i=>i.id==='link-window').click();assert.deepEqual(f.calls.at(-1),['window',{url:'https://destination.example/',profileId:'profile-A',tabId:'source',private:true,tor:true}]);
 assert.equal(items.some(i=>['link-private-tab','link-private','link-tor-tab','link-peek'].includes(i.id)),false);
});

test('13.5: Save image as is offered for an image whose address is data: or blob:, and saves that address; never for other schemes or a missing image', async () => {
  const data = 'data:image/png;base64,iVBORw0KGgo=', blob = 'blob:https://page.example/5b9e1b2a-0000-4000-8000-000000000000';
  for (const src of [data, blob]) {
    const f = setup(), items = f.service.build(f.wc, {frame: f.frame, srcURL: src, mediaType: 'image', hasImageContents: true});
    const save = items.find(i => i.id === 'image-save');
    assert.ok(save, src.slice(0, 10) + ' offers Save image as');
    assert.equal(save.enabled, true);
    assert.equal(items.some(i => i.id === 'image-tab'), false, 'but no tab: Acira opens only http and https addresses in a tab');
    // 14.9 (Devansh): Copy image address copies that address, as Chromium does for any valid src
    const copyAddress = items.find(i => i.id === 'image-copy-url');
    assert.ok(copyAddress && copyAddress.enabled, src.slice(0, 10) + ' offers Copy image address');
    await copyAddress.click();
    assert.deepEqual(f.calls.at(-1), ['clipboard', src]);
    await save.click();
    assert.deepEqual(f.calls.at(-1), ['download', src], 'it saves that address');
  }
  const f = setup(), unloaded = f.service.build(f.wc, {frame: f.frame, srcURL: data, mediaType: 'image', hasImageContents: false}).find(i => i.id === 'image-save');
  assert.equal(unloaded.enabled, false, 'an image that has not loaded cannot be saved, as for any other address');
  for (const src of ['data:text/html,<b>x</b>', 'javascript:alert(1)', 'file:///etc/passwd', 'ftp://x.example/a.png']) {
    const g = setup();
    assert.equal(g.service.build(g.wc, {frame: g.frame, srcURL: src, mediaType: 'image', hasImageContents: true}).some(i => i.id === 'image-save'), false, JSON.stringify(src.slice(0, 20)));
  }
  // 14.9: a picture with image contents and no address at all has a data: address too long to travel with the click; Chromium saves it through the page (ExecSaveAs
  // is_large_data_url), so does Acira (tests/page-menu-save-image.test.cjs)
  const long = setup().service.build(setup().wc, {frame: setup().frame, srcURL: '', mediaType: 'image', hasImageContents: true});
  assert.equal(long.filter(i => i.id === 'image-save').length, 1, 'no address, image contents: Save image as, through the page');
  const g = setup();
  assert.equal(g.service.build(g.wc, {frame: g.frame, srcURL: data, mediaType: 'video', mediaFlags: {canSave: true}}).some(i => i.id === 'image-save'), false, 'a video is not an image');
  const web = setup().service.build(setup().wc, {frame: setup().frame, srcURL: 'https://img.example/a.png', mediaType: 'image', hasImageContents: true});
  assert.equal(web.filter(i => i.id === 'image-save').length, 1, 'an ordinary image still has exactly one Save image as');
});
