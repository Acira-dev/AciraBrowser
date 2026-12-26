'use strict';
// SPDX-License-Identifier: AGPL-3.0-only
// Adapted from BrowserOS apps/app/entrypoints/glow.content/index.ts and apps/claw-app/modules/takeover/takeover-bar.ts @ a7e536e
// (Copyright 2025 BrowserOS, AGPL-3.0-or-later). Modified for Acira: no confetti, Acira colours and copy, closed shadow DOM, an isolated world
// and a CDP binding instead of a browser extension message channel; native agent design (96-native-agent-design.md §4.7): the edge glow left
// the page (the browser draws it above the page, glow-window.cjs) and the pill is the browser's own toast card.
//
// The in-page overlay of an agent tab: a bottom-centre pill ("Controlled by Acira  Take over  Go to chat  [Stop]") and the takeover bar
// ("You have the tab  Give back to agent  [Stop]": the browser's toast material, 28 px buttons radius 4, Stop in ink as on the pill). Its text is FIXED per mode: never the task (the person's own words), a site or an e-mail address, and the whole overlay is aria-hidden, so
// it is not part of the page's accessibility tree (an agent snapshot or a screen-reader dump of the page never contains it). It lives in an ISOLATED WORLD named 'acira-overlay' under its own debugger lease
// owner ('acira-overlay'), so the page's scripts cannot reach its objects. Its buttons talk to main through Runtime.addBinding scoped to that
// world (executionContextName): there is no page-visible API, and a call is accepted only from an execution context of that world and only
// for a click the browser itself generated (isTrusted). The only variable text is the account's short label (a profile name), never model output.
// Look: the browser's toast card and main-menu frost (pill-tokens.json, generated from src/styles by scripts/build-agent-glow.mjs: no colour is typed here)
// and Inter (a Latin cut, loaded as a FontFace from bytes, so no page CSP or network is involved).

const WORLD='acira-overlay',BINDING='__acira_overlay_call',OWNER='acira-overlay';
const ACTIONS=new Set(['stop','takeover','handback','chat','hold']); // 'hold' = "Not yet" on the countdown of an automatic continue (AUTO1)
const MAX_NOTE=300;
let LOOK=null;
function look(){
 if(LOOK)return LOOK;
 try{const raw=require('./pill-tokens.json');LOOK={tokens:raw.tokens||{},font:typeof raw.font==='string'?raw.font:''};}catch{LOOK={tokens:{light:{},dark:{}},font:''};}
 return LOOK;
}

/** Runs inside the page's isolated world. Self-contained (serialised with toString): no closure variables. */
function pageRuntime(initial,binding,look){
 const KEY='__acira_overlay_v1';
 if(globalThis[KEY]){globalThis[KEY].apply(initial);return;}
 // The accent is the browser's own (--ed-blue from pill-tokens.json) or the person's chosen one (state.accent); only teach-by-showing has a light of its own (a recording red, r,g,b).
 const ACCENT={recording:'200,64,47'};
 let state=initial,host=null,shadow=null,refs={},lastRect='',barPos=null,autoTimer=0,leaveTimer=0;
 const send=payload=>{try{const call=globalThis[binding];if(typeof call==='function')call(JSON.stringify(payload));}catch{/* no binding yet */}};
 if(look&&look.font&&!globalThis.__acira_overlay_font){
  globalThis.__acira_overlay_font=true;
  try{const bin=atob(look.font),bytes=new Uint8Array(bin.length);for(let i=0;i<bin.length;i++)bytes[i]=bin.charCodeAt(i);const face=new FontFace('Acira Inter',bytes.buffer,{weight:'100 900'});document.fonts.add(face);face.load().catch(()=>{});}catch{/* the system font then */}
 }
 const decl=o=>Object.entries(o||{}).map(([k,v])=>k+':'+v).join(';');
 const tokens=(look&&look.tokens)||{};
 const css=`
  :host{all:initial}
  .root{${decl(tokens.light)};--accent:var(--ed-blue);--ink:var(--glow-text-1);--ink-2:var(--glow-text-2);--on-ink:var(--tf-solid)}
  .root[data-theme=dark]{${decl(tokens.dark)}}
  *{box-sizing:border-box;font-family:'Acira Inter','Inter',system-ui,sans-serif;font-feature-settings:'cv11','ss03';-webkit-font-smoothing:antialiased;letter-spacing:0;margin:0}
  [hidden]{display:none!important}
  .card{position:fixed;left:calc((100vw - var(--cover,0px)) / 2);bottom:24px;transform:translateX(-50%);display:flex;align-items:center;gap:8px;height:44px;max-width:calc(100vw - var(--cover,0px) - 32px);padding:0 8px 0 12px;border-radius:8px;
   background:var(--tf-solid);box-shadow:var(--menu-rim),var(--t-shadow);
   color:var(--ink);font:450 13px/18px 'Acira Inter','Inter',system-ui,sans-serif;white-space:nowrap;pointer-events:auto;isolation:isolate}
  .card::before{content:'';position:absolute;inset:0;z-index:-1;border-radius:inherit;background:var(--tf-inner);pointer-events:none}
  .card.needs{box-shadow:0 0 0 2px var(--accent),var(--t-shadow)}
  .dm{flex:none;width:16px;height:16px;display:grid;grid-template-columns:repeat(3,4px);gap:2px;place-content:center}
  .dm i{width:4px;height:4px;border-radius:1px;background:currentColor;opacity:.22;animation:dm 1.8s steps(1,end) infinite}
  .dm i:nth-child(1){animation-delay:0s}.dm i:nth-child(2){animation-delay:.2s}.dm i:nth-child(3){animation-delay:.4s}.dm i:nth-child(6){animation-delay:.6s}.dm i:nth-child(9){animation-delay:.8s}
  .dm i:nth-child(8){animation-delay:1s}.dm i:nth-child(7){animation-delay:1.2s}.dm i:nth-child(4){animation-delay:1.4s}.dm i:nth-child(5){animation:none;opacity:.6}
  @keyframes dm{0%{opacity:1}12%{opacity:.6}24%{opacity:.22}}
  .needs .dm{color:var(--accent)}
  .rec .dm{color:rgb(var(--c))}
  .needs .dm i{animation:beat 1.6s ease-in-out infinite;animation-delay:0s!important}
  .rec .dm i{animation:beat 1.6s ease-in-out infinite;animation-delay:0s!important;border-radius:50%}
  @keyframes beat{0%,100%{opacity:1}50%{opacity:.35}}
  .label{min-width:0;overflow:hidden;-webkit-mask-image:linear-gradient(90deg,#000 calc(100% - 24px),transparent);mask-image:linear-gradient(90deg,#000 calc(100% - 24px),transparent);padding-right:4px}
  .label.fits{-webkit-mask-image:none;mask-image:none}
  .acct{color:var(--ink-2);font-size:12px;line-height:16px;max-width:140px;overflow:hidden;text-overflow:ellipsis}
  .acct::before{content:'·';margin-right:6px}
  .sep{flex:none;width:1px;height:20px;margin:0 2px;background:linear-gradient(180deg,transparent,var(--menu-line) 30%,var(--menu-line) 70%,transparent)}
  button{flex:none;display:inline-flex;align-items:center;gap:6px;height:28px;padding:0 8px;border:0;border-radius:4px;background:transparent;color:var(--ink);font:500 13px/18px 'Acira Inter','Inter',system-ui,sans-serif;cursor:pointer;transition:background-color 120ms cubic-bezier(.2,0,0,1),opacity 120ms cubic-bezier(.2,0,0,1)}
  button:hover{background:var(--menu-hover)}
  button:active{transform:scale(.97)}
  button:focus-visible,input:focus-visible{outline:2px solid var(--accent);outline-offset:1px}
  button.ink{margin-left:4px;padding:0 10px;background:var(--ink);color:var(--on-ink)}
  button.ink:hover{background:var(--ink);opacity:.86}
  button b{width:8px;height:8px;border-radius:2px;background:currentColor}
  button.quiet{margin-left:0;background:transparent;box-shadow:inset 0 0 0 1px var(--menu-line)}
  button.quiet:hover{background:var(--menu-hover)}
  .bar{position:fixed;left:calc((100vw - var(--cover,0px)) / 2);bottom:8px;transform:translateX(-50%);width:min(760px,calc(100vw - var(--cover,0px) - 16px));padding:8px 8px 8px 12px;border-radius:8px;isolation:isolate;
   background:var(--tf-solid);box-shadow:var(--menu-rim),var(--t-shadow);color:var(--ink);pointer-events:auto}
  .bar.moved{bottom:auto;transform:none}
  .bar::before{content:'';position:absolute;inset:0;z-index:-1;border-radius:inherit;background:var(--tf-inner);pointer-events:none}
  .bar .main{display:flex;flex-wrap:wrap;align-items:center;gap:6px;min-height:40px} /* DSNB3 05: in a narrow page (a wide sidebar beside the page) the buttons drop under the words instead of being cut off */
  .bar .text{flex:1 1 160px;min-width:0;cursor:grab;user-select:none;touch-action:none}
  .bar .text.dragging{cursor:grabbing}
  .bar .title{font:500 13px/18px 'Acira Inter','Inter',system-ui,sans-serif;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden}
  .bar .noterow{display:none;margin-top:6px}
  .bar.noting .noterow{display:flex}
  .bar button.ink{margin-left:0}
  .bar input{flex:1 1 auto;min-width:0;text-overflow:ellipsis;height:28px;border:0;border-radius:4px;padding:0 8px;font:450 13px/18px 'Acira Inter','Inter',system-ui,sans-serif;color:var(--ink);background:transparent;box-shadow:inset 0 0 0 1px var(--menu-line)}
  .bar input::placeholder{color:var(--ink-2);text-overflow:ellipsis} /* DSNB3 05: a hint wider than the field ends in an ellipsis, the field keeps the room it has */
  .bar button.ready{box-shadow:0 0 0 2px var(--accent)}
  /* DSNB2 C-5: the card and the bar enter and leave like the glow window's pill (glow.html #pill): 240 ms (opacity ease-out, the move with one small settle), 160 ms out. The individual translate / scale properties never fight the centring transform; the entry replays whenever the element is shown again */
  .card,.bar{animation:oin 240ms cubic-bezier(.2,.9,.3,1.12) backwards,ofade 240ms cubic-bezier(.2,0,0,1) backwards}
  @keyframes oin{from{translate:0 8px;scale:.96}}
  @keyframes ofade{from{opacity:0}}
  .root.leaving .card,.root.leaving .bar{opacity:0;translate:0 8px;scale:.96;pointer-events:none;transition:opacity 160ms cubic-bezier(.4,0,1,1),translate 160ms cubic-bezier(.4,0,1,1),scale 160ms cubic-bezier(.4,0,1,1)}
  /* DSNB2 C-4: reduced motion: no enter / leave, and the mark rests (the unlit grid with its centre; the question and the recording keep one steady lit frame): the words and the ink Stop are the live signal */
  @media (prefers-reduced-motion:reduce){
   .card,.bar{animation:none}
   .root.leaving .card,.root.leaving .bar{transition:none;translate:none;scale:none}
   .dm i,.needs .dm i,.rec .dm i{animation:none!important}
   .needs .dm i,.rec .dm i{opacity:1}
   .dm i:nth-child(5){opacity:.6}
   .needs .dm i:nth-child(5),.rec .dm i:nth-child(5){opacity:1}
  }
 `;
 const make=(tag,props,...kids)=>{const node=document.createElement(tag);if(props)for(const[k,v]of Object.entries(props)){if(k==='class')node.className=v;else if(k==='text')node.textContent=v;else node.setAttribute(k,v);}for(const kid of kids)if(kid)node.append(kid);return node;};
 const click=(node,action,extra)=>node.addEventListener('click',event=>{if(!event.isTrusted)return;send({a:action,...(extra?extra():{})});});
 // Where the pill is (CSS px of the page): under the input guard the browser lets the mouse through there only (glow-window.cjs).
 // DSN-FIX2: while the person has the tab, the takeover bar (the floating island with Give back / Stop) is the one shown: its rectangle goes the same way, so the
 // glow's light is cut out around it (it sits in the bottom band) and follows it when it is dragged, grows (the note row) or the page resizes.
 const report=()=>{requestAnimationFrame(()=>{let r=null;const shown=refs&&(!refs.pill.hidden?refs.pill:!refs.bar.hidden?refs.bar:null);if(!leaveTimer&&host&&host.isConnected&&shown){const b=shown.getBoundingClientRect();r=[Math.round(b.left),Math.round(b.top),Math.round(b.width),Math.round(b.height)];}const k=JSON.stringify(r);if(k===lastRect)return;lastRect=k;send({a:'rect',r});});};
 function build(){
  host=document.createElement('div');
  host.style.cssText='all:initial;position:fixed;inset:0;z-index:2147483647;pointer-events:none;display:block';
  host.setAttribute('data-acira-overlay','1'); // lets a page-level observer (teach-by-showing) skip Acira's own buttons
  // Out of the page's accessibility tree: what an agent snapshot, a screen-reader dump or the page itself can read of the page must never include Acira's own indicator. The buttons stay
  // real, focusable buttons (aria-hidden only hides them from the tree), so the mouse and the keyboard still work.
  host.setAttribute('aria-hidden','true');host.setAttribute('role','presentation');
  shadow=host.attachShadow({mode:'closed'});
  const root=make('div',{class:'root'});
  const dm=make('span',{class:'dm'});for(let i=0;i<9;i++)dm.append(make('i'));
  const text=make('span',{class:'label'}),acct=make('span',{class:'acct'});
  const sep=make('span',{class:'sep'});
  const take=make('button',{type:'button',text:'Take over'}),chat=make('button',{type:'button',text:'Go to chat'});
  const stop=make('button',{type:'button',class:'ink'},make('b'),make('span',{text:'Stop'}));
  const pill=make('div',{class:'card'},dm,text,acct,sep,take,chat,stop);
  // VLT-3 / PRS-5: one 56 px row docked 8 px above the bottom edge (drag the text to move it off whatever the person is about to press). "Give back to agent" is the primary button, Stop the quiet outlined one.
  const title=make('div',{class:'title'}),text2=make('div',{class:'text'},title);
  const noteToggle=make('button',{type:'button',class:'quiet',text:'Add a note','aria-expanded':'false'});
  const note=make('input',{type:'text',placeholder:'Note for the agent (optional)','aria-label':'Note for the agent (optional)',maxlength:String(300)});
  const hold=make('button',{type:'button',class:'quiet',text:'Not yet'}); // AUTO1: shown only while the countdown to an automatic continue runs
  hold.hidden=true;
  const stopWord=make('span',{text:'Stop'});
  const back=make('button',{type:'button',class:'ink',text:'Give back to agent'}),stop2=make('button',{type:'button',class:'quiet'},make('b'),stopWord);
  // SHOP5: the offer on a site's tab (a refusal or a check) may be opened where the chat does not fit beside it: the bar then has the way back to the chat (the pill's own "Go to chat" action); only the offer bar shows it
  const toChat=make('button',{type:'button',class:'quiet',text:'Go to chat'});toChat.hidden=true;
  const bar=make('div',{class:'bar',role:'region','aria-label':'Takeover'},make('div',{class:'main'},text2,hold,noteToggle,toChat,back,stop2),make('div',{class:'noterow'},note));
  root.append(pill,bar);
  pill.addEventListener('animationend',report);bar.addEventListener('animationend',report); // DSNB2 C-5: the rectangle measured while the card is still entering is a little small and low (scale .96, 8 px down): it is measured again when the entry has settled
  // PAY-DARK 3 (23 Dec): the look is a constructed sheet adopted by the shadow root, not a <style> element: a page whose CSP has no style-src (the agent's own inert page sends default-src 'none', and
  // strict sites do the same) refused the element ("Applying inline style violates ...") and the pill stood there unstyled. A constructed sheet is not inline markup, so the page's CSP is kept as it is.
  let adopted=false;
  try{if(typeof CSSStyleSheet==='function'&&'adoptedStyleSheets' in shadow){const sheet=new CSSStyleSheet();sheet.replaceSync(css);shadow.adoptedStyleSheets=[sheet];adopted=true;}}catch{/* an engine without constructed sheets: the element below */}
  if(adopted)shadow.append(root);else shadow.append(make('style',{text:css}),root);
  click(take,'takeover');click(chat,'chat');click(toChat,'chat');click(stop,'stop');click(stop2,'stop');click(hold,'hold');
  noteToggle.addEventListener('click',event=>{if(!event.isTrusted)return;const on=!bar.classList.contains('noting');bar.classList.toggle('noting',on);noteToggle.setAttribute('aria-expanded',String(on));if(on)note.focus();});
  // drag the text to move the bar (clamped to the page; it stays where it was put until the overlay leaves)
  text2.addEventListener('pointerdown',event=>{if(!event.isTrusted||event.button!==0)return;const r=bar.getBoundingClientRect(),dx=event.clientX-r.left,dy=event.clientY-r.top;text2.classList.add('dragging');try{text2.setPointerCapture(event.pointerId);}catch{/* gone */}
   const move=e=>{const w=bar.offsetWidth,h=bar.offsetHeight,x=Math.min(Math.max(8,e.clientX-dx),Math.max(8,innerWidth-(state.cover>0?state.cover:0)-w-8)),y=Math.min(Math.max(8,e.clientY-dy),Math.max(8,innerHeight-h-8));bar.classList.add('moved');bar.style.left=x+'px';bar.style.top=y+'px';barPos={x,y};report();};
   const up=()=>{text2.classList.remove('dragging');text2.removeEventListener('pointermove',move);text2.removeEventListener('pointerup',up);text2.removeEventListener('pointercancel',up);};
   text2.addEventListener('pointermove',move);text2.addEventListener('pointerup',up);text2.addEventListener('pointercancel',up);});
  click(back,'handback',()=>({note:note.value.trim().slice(0,300)}));
  note.addEventListener('keydown',event=>{event.stopPropagation();});
  addEventListener('resize',report);
  try{new ResizeObserver(report).observe(bar);}catch{/* no observer: the render and resize reports still run */} // the note row opens, the title wraps
  // DSNB3 05: the pill's words fade out only when they really do not fit: measured again when the font arrives and whenever the words' own box changes (the first measure ran before Inter was there and faded the last letters of "Controlled by Acira")
  const fit=()=>{text.classList.toggle('fits',text.scrollWidth<=text.clientWidth+1);};
  try{new ResizeObserver(fit).observe(text);}catch{/* no observer: render() still measures */}
  try{document.fonts.ready.then(fit);}catch{/* no font set */}
  refs={root,pill,dm,text,acct,sep,take,chat,stop,bar,title,text2,back,note,hold,toChat,stopWord,noteToggle};
 }
 function render(){
  if(!host)return;
  const mode=state.mode;
  const needs=mode==='working'&&state.needs===true;
  refs.root.style.setProperty('--c',ACCENT.recording);
  if(state.accent)refs.root.style.setProperty('--accent','rgb('+state.accent+')');else refs.root.style.removeProperty('--accent'); /* the token: .root declares --accent as var(--ed-blue) */
  refs.root.dataset.theme=state.theme==='dark'?'dark':'light';
  refs.root.style.setProperty('--cover',(state.cover>0?state.cover:0)+'px');
  const control=mode==='user_control',rec=mode==='recording';
  // Settings > Acira > Behaviour > "Show the 'Controlled by agent' bar" (state.bar === false): the working pill goes; "Waiting for you" (a question) and the takeover bar (it holds Give back) never do
  refs.pill.hidden=control||(state.bar===false&&!needs&&!rec);refs.bar.hidden=!control;
  if(control&&barPos&&refs.bar.classList.contains('moved')){refs.bar.style.left=barPos.x+'px';refs.bar.style.top=barPos.y+'px';}
  refs.pill.classList.toggle('rec',rec);refs.pill.classList.toggle('needs',needs);
  if(control){
   // fixed text per reason: never the task, a site, an account or anything the model or the page said
   // 14.12 B6: one pair, "Take over" / "Give back"; the agent is the one that waits and reads again (H31). The words come in the browser's language from main (state.words, the catalogue);
   // English only where the catalogue is not at hand (a unit test)
   const w=state.words||{};
   const HELP={login:w.login||'The agent is paused. Finish signing in, then click Give back.',two_factor:w.two_factor||'The agent is paused. Enter your verification code, then click Give back.',captcha:w.captcha||'The agent is paused. Complete the check, then click Give back.',card_code:w.card_code||'Type the security code in the highlighted box, then press Give back.',other:w.other||'The agent is paused. Do what the page needs, then click Give back.'};
   const MORE={card_code:w.moreCard||'Acira never stores or sees the code. The agent reads the page again after you give it back and continues from where it stopped.'};
   const help=state.help==='offer'&&typeof state.offerTitle==='string'&&state.offerTitle?state.offerTitle:HELP[state.help];
   refs.title.textContent=state.ready?(w.ready||'Looks done. Give it back to the agent?'):help||w.youHave||'You have the tab';
   // the longer words are a tooltip, so the bar stays one row
   refs.text2.title=state.ready?(w.readyMore||'The page no longer asks for anything. Click Give back and the agent will read it again and continue.'):MORE[state.help]||(help?(w.helpMore||'The agent reads the page again after you give it back and continues from where it stopped.'):(w.pausedMore||'The agent is paused. When you are done, give the page back and it will read it again.'));
   refs.back.textContent=w.back||'Give back to agent';refs.stopWord.textContent=w.stop||'Stop';
   refs.noteToggle.textContent=w.addNote||'Add a note';refs.note.placeholder=w.note||'Note for the agent (optional)';refs.note.setAttribute('aria-label',w.note||'Note for the agent (optional)');
   refs.back.classList.toggle('ready',Boolean(state.ready));
   refs.toChat.hidden=state.help!=='offer'||state.ready===true;if(!refs.toChat.hidden)refs.toChat.textContent=state.chatWords||'Go to chat';
   // AUTO1: the block is gone and the page is quiet: the run continues by itself in a few seconds unless the person says "Not yet" (words from the catalogue, sent by main; a seconds line per remaining second)
   if(autoTimer){clearInterval(autoTimer);autoTimer=0;}
   const auto=state.auto||null;refs.hold.hidden=!auto;
   if(auto){refs.hold.textContent=auto.notYet||'Not yet';const paint=()=>{const lines=Array.isArray(auto.lines)?auto.lines:[],left=Math.max(1,Math.ceil((auto.endsAt-Date.now())/1000));refs.title.textContent=lines[Math.min(left,lines.length)-1]||('Continuing in '+left+'\u2026');};paint();autoTimer=setInterval(paint,250);}
   if(refs.note.dataset.mode!=='user_control'){refs.note.value='';}
  }else{
   // fixed text: never the task, a site or an account
   // 14.12 B6: the pill's words in the browser's language too (state.words, from the glow window's own keys and the presence menu's), English where the catalogue is not at hand
   const w=state.words||{};
   refs.text.textContent=rec?(w.teach||'The agent is watching you teach'):mode==='checking'?(w.checking||'Acira is checking an action'):needs?(w.waiting||'Waiting for you'):(w.controlled||'Controlled by agent'); // founder, 17 Dec: the agent is in control, whichever AI is connected (the glow window's pill says the same, glow.controlled)
   refs.take.hidden=mode==='checking'||rec||needs;refs.take.textContent=w.take||'Take over';
   refs.chat.hidden=rec;refs.chat.textContent=needs?(w.review||'Review'):(w.chat||'Go to chat');
   const pillStop=refs.stop.querySelector('span');if(pillStop)pillStop.textContent=w.stop||'Stop';
   refs.sep.hidden=rec;
   const account=state.account;refs.acct.hidden=rec||!account||!account.name;
   if(account&&account.name)refs.acct.textContent=account.name;
   requestAnimationFrame(()=>{refs.text.classList.toggle('fits',refs.text.scrollWidth<=refs.text.clientWidth+1);});
  }
  refs.note.dataset.mode=mode;
  report();
 }
 function mount(){
  if(!document.documentElement)return false;
  if(host&&host.isConnected)return true;
  if(!host)build();
  document.documentElement.appendChild(host);
  return true;
 }
 // DSNB2 C-5: leaving takes 160 ms (the card fades and sinks) unless the person asked for reduced motion; the geometry goes at once (the glow's cut and the input guard do not wait for the fade), and a state that arrives meanwhile cancels the leave
 function unmount(){
  if(autoTimer){clearInterval(autoTimer);autoTimer=0;}
  const shown=!!(host&&host.isConnected&&refs&&refs.root&&((refs.pill&&!refs.pill.hidden)||(refs.bar&&!refs.bar.hidden)));
  let still=false;try{still=typeof matchMedia==='function'&&matchMedia('(prefers-reduced-motion: reduce)').matches;}catch{/* no media query: animate */}
  lastRect='';send({a:'rect',r:null});
  if(shown&&!still){refs.root.classList.add('leaving');leaveTimer=setTimeout(()=>{leaveTimer=0;if(refs.root)refs.root.classList.remove('leaving');if(host)host.remove();},160);return;}
  if(host){host.remove();}
 }
 const api={
  apply(next){
   if(leaveTimer){clearTimeout(leaveTimer);leaveTimer=0;if(refs.root)refs.root.classList.remove('leaving');}
   state=next;
   if(!state||state.mode==='off'){unmount();return;}
   lastRect=''; // DSN-FIX3: every state the overlay applies re-sends the island's rectangle, so main converges even if a report was lost or cleared
   if(mount())render();
  },
 };
 Object.defineProperty(globalThis,KEY,{value:api,configurable:true});
 if(state&&state.mode!=='off'){
  if(mount())render();
  else new MutationObserver((_records,observer)=>{if(mount()){render();observer.disconnect();}}).observe(document,{childList:true});
 }
 // a page that re-creates its <html> (document.open, some SPAs) loses the overlay: re-attach on the next frame
 addEventListener('pageshow',()=>{if(state&&state.mode!=='off')api.apply(state);});
}

const pageSource=state=>`(${pageRuntime.toString()})(${JSON.stringify(state)},${JSON.stringify(BINDING)},${JSON.stringify(look())});`;

/** The account's short label for the chip: a profile name, plain and at most 24 characters. An e-mail address (or anything with an @) is shown as just "Account". */
function accountLabel(name){
 if(typeof name!=='string')return '';
 const text=name.replace(/[\u0000-\u001f\u007f<>]/g,' ').replace(/\s+/g,' ').trim();
 if(!text)return '';
 if(text.includes('@'))return 'Account';
 return text.length>24?text.slice(0,23)+'…':text;
}

/** SHOP2: the offer on the tab of a site that refused the task ("do its check yourself, then Give back"): the bar's one line from the catalogue (main's own translator; never text of the page or the model). English where the catalogue is not at hand (a unit test). */
function offerWords(){
 try{const {tm}=require('../tm.cjs');return tm('agent.handover.offerBar',{action:tm('agent.handover.giveBack')});}catch{return 'This site won\u2019t let the agent in. Do its check yourself, then click "Give back to agent".';}
}

/** SHOP5: the offer bar's way back to the chat: the pill's own label for the same action, from the catalogue (main's translator). English where the catalogue is not at hand (a unit test). */
function chatWords(){
 try{const {tm}=require('../tm.cjs');return tm('agent.presence.goToChat');}catch{return 'Go to chat';}
}

/** AUTO1: the countdown's words from the catalogue (the main process's own translator), one line per remaining second, and the "Not yet" button. English where the catalogue is not at hand (a unit test). */
function autoWords(){
 const seconds=Array.from({length:10},(_,i)=>i+1);
 try{const {tm}=require('../tm.cjs');return{notYet:tm('agent.handover.notYet'),lines:seconds.map(n=>tm('agent.handover.countdown',{seconds:n}))};}catch{return{notYet:'Not yet',lines:seconds.map(n=>'Continuing in '+n+(n===1?' second':' seconds')+'\u2026')};}
}

/** 14.12 B6: the takeover bar's own words (its button, Stop, its line per reason and the longer words), from the catalogue in the browser's language (main's translator; fixed per reason, never
 *  text of the page or the model). Nothing where the catalogue is not at hand (a unit test): the page keeps its English. */
function barWords(){
 try{
  const {tm}=require('../tm.cjs');
  // a catalogue without these keys answers with the key itself: then the page keeps its English, never a key name
  const t=k=>{const v=tm(k);return typeof v==='string'&&v&&v!==k?v:undefined;};
  const back=t('agent.handover.giveBack');if(!back)return null;
  const out={back,stop:t('pn.busy.stop'),take:t('agent.presence.takeOver'),chat:t('agent.presence.goToChat'),review:t('agent.presence.review'),controlled:t('glow.controlled'),checking:t('glow.checking'),waiting:t('glow.waiting'),teach:t('agent.handover.teach'),addNote:t('agent.handover.addNote'),note:t('pn.run.StatusLine.noteForAciraOptional'),youHave:t('agent.handover.youHaveTheTab'),login:t('agent.handover.help.login'),two_factor:t('agent.handover.help.two_factor'),captcha:t('agent.handover.help.captcha'),card_code:t('agent.handover.help.card_code'),other:t('agent.handover.help.other'),moreCard:t('agent.handover.more.card_code'),ready:t('agent.handover.ready'),readyMore:t('agent.handover.readyMore'),helpMore:t('agent.handover.helpMore'),pausedMore:t('agent.handover.pausedMore')};
  for(const k of Object.keys(out))if(out[k]===undefined)delete out[k];
  return out;
 }catch{return null;}
}

/** Only plain, short, known fields reach the page. */
function cleanState(input){
 const mode=['off','working','checking','user_control','recording'].includes(input&&input.mode)?input.mode:'off';
 const out={mode};
 // B6: the pill's and the bar's words in the browser's language (fixed catalogue keys), in every mode: the pill shows while the agent works
 if(mode!=='off'){const words=barWords();if(words)out.words=words;}
 // The text of the indicator is FIXED per mode (see render): a label from the caller (the run's title is the person's own words) never reaches the page.
 // The account is named by its short label only (no colour, no disc), and only when it is not the home profile.
 const account=input.account;
 const short=account&&account.home===true?'':accountLabel(account&&account.name);
 if(short)out.account={name:short};
 // HUM-1/3: why Acira paused (a fixed code; the banner copy is fixed per code) and whether the wall is gone. Only for the user_control banner.
 // EDGES: the part of the page (CSS px from its right edge) the side panel lies over: the pill and the bar keep to the rest
 const cover=Math.round(Number(input.cover));if(cover>0&&cover<20000)out.cover=cover;
 if(mode==='user_control'){
  if(['login','two_factor','captcha','other','card_code','offer'].includes(input.help))out.help=input.help;
  if(out.help==='offer'){out.offerTitle=offerWords();out.chatWords=chatWords();} // SHOP2: an offer, not a pause: its own line instead of "Acira is paused"; SHOP5: and the way back to the chat
  if(input.ready===true)out.ready=true;
  // AUTO1: the countdown to an automatic continue: when it ends (ms since the epoch) and its words, in the browser's language, from the catalogue (never text of the page or the model)
  if(input.auto&&Number.isFinite(input.auto.endsAt))out.auto={endsAt:Math.round(input.auto.endsAt),...autoWords()};
 }
 // The look: the browser's theme, the finish's accent (as r,g,b) and "Waiting for you" (the run waits on the person; working only).
 if(input.theme==='dark'||input.theme==='light')out.theme=input.theme;
 if(typeof input.accent==='string'&&/^#[0-9a-fA-F]{6}$/.test(input.accent)){const n=parseInt(input.accent.slice(1),16);out.accent=[(n>>16)&255,(n>>8)&255,n&255].join(',');}
 if(mode==='working'&&input.needs===true)out.needs=true;
 // Behaviour > Show the 'Controlled by agent' bar: only an explicit false hides it (the page never receives anything else)
 if(input.bar===false)out.bar=false;
 return out;
}

/**
 * createOverlay({host, locate, contentsOf, pageDebugger, log, onPillRect?}) -> {set(tabId, state), clear(tabId), onAction(handler), dispose()}
 * Action handlers get {tabId, runId?, mode, action:'stop'|'takeover'|'handback'|'chat', note?}. onPillRect(tabId, {x,y,width,height}|null): where the pill is (CSS px), for the input guard. mode is the overlay mode the tab is in (set by the host, not the page):
 * 'recording' (teach-by-showing) has no run, no Take over and no glow; only Stop is accepted there.
 */
function createOverlay({host,locate,contentsOf,pageDebugger,log=()=>{},onPillRect=null,settings=null}){
 const barShown=()=>require('./behaviour.cjs').enabled(settings,'behaviour.controlledBar');
 const tabs=new Map();        // tabId -> {wc, lease, state, scriptId, contexts:Set, onMessage}
 const pending=new Map();     // tabId -> the tail of its queue of updates, while one is still running
 const handlers=new Set();
 const pdFor=loc=>(loc&&loc.adapter&&loc.adapter.pageDebugger)||pageDebugger;

 /** DSN-FIX2: the page can no longer say its pill / island went (its document went): main says it, so the glow keeps no stale cut. */
 function gone(tabId){if(typeof onPillRect==='function'){try{onPillRect(tabId,null);}catch{/* the guard keeps its last rectangle */}}}
 function parseCall(rec,tabId,params){
  if(!params||params.name!==BINDING||!rec.contexts.has(params.executionContextId))return;
  let message;try{message=JSON.parse(String(params.payload||''));}catch{return;}
  if(message&&message.a==='rect'){ // geometry only, not an action: no click needed
   const r=Array.isArray(message.r)&&message.r.length===4&&message.r.every(Number.isFinite)?{x:message.r[0],y:message.r[1],width:message.r[2],height:message.r[3]}:null;
   if(typeof onPillRect==='function'){try{onPillRect(tabId,r);}catch{/* the guard keeps its last rectangle */}}
   return;
  }
  if(!message||!ACTIONS.has(message.a))return;
  const note=typeof message.note==='string'?message.note.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g,' ').slice(0,MAX_NOTE):undefined;
  const mode=rec.state&&rec.state.mode;
  if(mode==='recording'&&message.a!=='stop')return; // teach-by-showing has no Take over / Give back: only Stop
  const runId=mode==='recording'?undefined:host&&host.claimRunId?host.claimRunId(tabId):undefined;
  for(const handler of [...handlers]){try{handler({tabId,runId,mode,action:message.a,...(note?{note}:{})});}catch(error){log('overlay action handler failed',error&&error.message);}}
 }

 async function open(tabId){
  const loc=locate(tabId),wc=loc&&contentsOf(loc.entry);
  if(!wc)throw new Error('That tab is not available.');
  const lease=pdFor(loc).acquire(wc,OWNER);
  if(!lease)throw new Error('This tab is being inspected by another tool.');
  const rec={wc,lease,state:{mode:'off'},scriptId:null,contexts:new Set(),onMessage:null};
  rec.onMessage=(_event,method,params)=>{
   if(method==='Runtime.executionContextCreated'&&params&&params.context&&params.context.name===WORLD)rec.contexts.add(params.context.id);
   else if(method==='Runtime.executionContextDestroyed'&&params)rec.contexts.delete(params.executionContextId);
   else if(method==='Runtime.executionContextsCleared'){rec.contexts.clear();gone(tabId);} // a new document: its overlay reports afresh once drawn
   else if(method==='Runtime.bindingCalled')parseCall(rec,tabId,params);
  };
  lease.on('message',rec.onMessage);
  lease.onDetach(()=>{tabs.delete(tabId);});
  try{
   await lease.sendCommand('Page.enable');
   await lease.sendCommand('Runtime.enable');
   await lease.sendCommand('Runtime.addBinding',{name:BINDING,executionContextName:WORLD});
  }catch(error){await teardown(tabId,rec);throw error;}
  tabs.set(tabId,rec);
  return rec;
 }

 async function teardown(tabId,rec){
  tabs.delete(tabId); // no "gone" here: an ordinary leave first told the page (apply off -> it reports none); a lost lease leaves the island drawn, so its cut stays
  try{rec.lease.removeListener('message',rec.onMessage);}catch{/* gone */}
  if(!rec.lease.over){
   if(rec.scriptId)await rec.lease.sendCommand('Page.removeScriptToEvaluateOnNewDocument',{identifier:rec.scriptId}).catch(()=>{});
   await rec.lease.sendCommand('Runtime.removeBinding',{name:BINDING}).catch(()=>{});
  }
  try{rec.lease.release();}catch{/* gone */}
 }

 async function apply(tabId,state){
  const clean=cleanState({...state,bar:barShown()});
  let rec=tabs.get(tabId);
  if(clean.mode==='off'){
   if(!rec)return;
   // remove the DOM from the current document, then let go
   const contextId=await currentWorld(rec).catch(()=>null);
   if(contextId)await rec.lease.sendCommand('Runtime.evaluate',{contextId,expression:`globalThis.__acira_overlay_v1&&globalThis.__acira_overlay_v1.apply({mode:'off'})`}).catch(()=>{});
   await teardown(tabId,rec);
   return;
  }
  if(!rec)rec=await open(tabId);
  rec.state=clean;
  // future documents of this tab get the overlay at document start; the current document is updated now
  if(rec.scriptId)await rec.lease.sendCommand('Page.removeScriptToEvaluateOnNewDocument',{identifier:rec.scriptId}).catch(()=>{});
  const added=await rec.lease.sendCommand('Page.addScriptToEvaluateOnNewDocument',{source:pageSource(clean),worldName:WORLD});
  rec.scriptId=added&&added.identifier||null;
  const contextId=await currentWorld(rec);
  await rec.lease.sendCommand('Runtime.evaluate',{contextId,expression:pageSource(clean)});
 }

 /** The isolated world of the main frame of the current document (created on demand). */
 async function currentWorld(rec){
  const tree=await rec.lease.sendCommand('Page.getFrameTree');
  const frameId=tree&&tree.frameTree&&tree.frameTree.frame&&tree.frameTree.frame.id;
  if(!frameId)throw new Error('No frame');
  const world=await rec.lease.sendCommand('Page.createIsolatedWorld',{frameId,worldName:WORLD,grantUniveralAccess:false});
  if(world&&world.executionContextId)rec.contexts.add(world.executionContextId);
  return world.executionContextId;
 }

 return{
  /** Serialised per tab so a quick working -> off -> working never interleaves. */
  set(tabId,state){
   // 14.10: ONE queue per tab. The record's own tail (set when open() stored it, before the first apply had drawn) let an update made in that moment run beside the
   // first: two scripts added (the first never removed), and 'off' could tear down while 'working' was still drawing, leaving the pill on the page.
   const previous=pending.get(tabId)||Promise.resolve();
   const next=previous.catch(()=>{}).then(()=>apply(tabId,state));
   const tail=next.catch(()=>{});
   pending.set(tabId,tail);
   tail.then(()=>{if(pending.get(tabId)===tail)pending.delete(tabId);});
   return next;
  },
  clear(tabId){const rec=tabs.get(tabId);if(rec)void teardown(tabId,rec);},
  onAction(handler){handlers.add(handler);return()=>handlers.delete(handler);},
  /** Test hook: the isolated-world execution context of a tab (null when the overlay is off). */
  _world:async tabId=>{const rec=tabs.get(tabId);return rec?currentWorld(rec):null;},
  _lease:tabId=>{const rec=tabs.get(tabId);return rec?rec.lease:null;},
  dispose(){for(const [tabId,rec] of [...tabs])void teardown(tabId,rec);handlers.clear();},
 };
}
module.exports={createOverlay,pageRuntime,pageSource,cleanState,accountLabel,WORLD,BINDING,OWNER};
