'use strict';
// Password content script, registered for every frame of a profile session (session.registerPreloadScript) and active in http(s) pages:
// in the main frame fully, in a frame inside the page (an embedded sign-in such as Apple's on icloud.com) only for the saved-login list
// (focus, keys, dismiss, fill): such a frame never captures a submit, never reports a user name step, and main matches saved logins to the
// FRAME's own address, never to the page around it. A frame offers the list only after the person's own trusted click or key press in that frame
// (never because a script focused a field), and the page around it answers main's question "where is that frame" by the engine's frame identity.
// It runs in Electron's isolated world: page scripts can't see its variables or its IPC.
//  - It observes sign-in forms (real user actions only) and tells the main process what was submitted; it never decides what to
//    save, which origin a login belongs to, or what to fill: the origin comes from the browser process, the fill from main.
//  - It reports focus on username/password fields so main can show the suggestion list (a separate native view).
//  - It fills fields when main says so, using the native value setter + input/change events so frameworks notice.
//  - Email masks: it also reports focus on an email-address field outside a sign-in form (role 'email') so main can offer "Use an email mask"
//    when the person has connected a mask service. It reports the field's place and kind only, never its value; main drops it otherwise.
// Heuristics follow Chromium's form parsing in spirit: a visible <input type=password> defines a sign-in form; the username is
// the closest preceding visible text/email/tel field (autocomplete=username and name/id hints win); one password field is a
// sign-in, two (or autocomplete=new-password) a sign-up, three a change-password form. A lone user-name field that names itself one
// (autocomplete=username, or a name or id such as login, identifier, account) on a page with no password field is the first step of a
// two-page sign-in: it is reported with `identifier:true`, and main fills that step with the user name only. Fields inside open shadow
// roots (web components) are looked at too; the page's own forms are scanned as before.
const {ipcRenderer}=require('electron');

if(/^https?:$/.test(location.protocol)){
 const topFrame=process.isMainFrame===true,FRAME_CHANNELS=new Set(['acira:pw-focus','acira:pw-dismiss','acira:pw-key']);
 const docId=Math.random().toString(36).slice(2)+Date.now().toString(36),bornAt=Date.now();let settledAt=document.readyState==='complete'?bornAt:0;
 const ids=new WeakMap(),elements=new Map();let counter=0,open=false,passive=false,placingUntil=0,lastSubmit=0,sentFocusAt=0,quietUntil=0;
 const MAX_USER=512,MAX_PASSWORD=1024;
 const send=(channel,payload)=>{if(!topFrame&&!FRAME_CHANNELS.has(channel))return;try{ipcRenderer.send(channel,{docId,...payload});}catch{}};
 const idOf=el=>{let id=ids.get(el);if(!id){id=`f${++counter}`;ids.set(el,id);elements.set(id,new WeakRef(el));if(elements.size>400)for(const [key,ref] of elements){if(!ref.deref())elements.delete(key);if(elements.size<=300)break;}}return id;};
 const byId=id=>elements.get(id)?.deref()||null;
 const tokens=el=>String(el.getAttribute('autocomplete')||'').toLowerCase().split(/\s+/).filter(Boolean);
 const visible=el=>{
  if(!el||!el.isConnected||el.disabled)return false;
  const rect=el.getBoundingClientRect();if(rect.width<2||rect.height<2)return false;
  const style=getComputedStyle(el);return style.visibility!=='hidden'&&style.display!=='none'&&style.opacity!=='0';
 };
 const isInput=el=>el instanceof HTMLInputElement;
 const isPassword=el=>isInput(el)&&el.type==='password';
 const isTextLike=el=>isInput(el)&&['text','email','tel','number',''].includes(el.type)&&!el.readOnly;
 /** The parent of a node in the composed tree: out of a shadow root into its host. */
 const hostParent=node=>node.parentNode instanceof ShadowRoot?node.parentNode.host:node.parentNode;
 /** The form around a field, also from inside a shadow root; else the whole page. */
 const scopeOf=el=>{if(el.form)return el.form;for(let node=hostParent(el);node;node=hostParent(node))if(node instanceof HTMLFormElement)return node;return document.body;};
 /** A field in a shadow tree (a web component): its form is searched through the open shadow roots below it. Light-DOM pages never pay for that. */
 const inShadow=el=>el.getRootNode() instanceof ShadowRoot;
 /** The inputs under `scope` in document order (shadow roots entered at their host when `deep`). */
 function inputsIn(scope,deep){
  if(!deep)return [...scope.querySelectorAll('input')];
  const found=[],walk=root=>{for(const node of root.querySelectorAll('*')){if(node instanceof HTMLInputElement)found.push(node);if(node.shadowRoot)walk(node.shadowRoot);}};
  walk(scope);return found;
 }
 const passwordsIn=(scope,deep=false)=>inputsIn(scope,deep).filter(el=>isPassword(el)&&visible(el));
 const follows=(a,b)=>Boolean(a.compareDocumentPosition(b)&Node.DOCUMENT_POSITION_FOLLOWING);
 /** `a` comes before `b` in the form (by the order of `list` inside shadow trees, where compareDocumentPosition does not tell). */
 const precedes=(list,a,b,deep)=>deep?list.indexOf(a)>=0&&list.indexOf(a)<list.indexOf(b):follows(a,b);
 /** The focused field, also when it sits in a shadow root (document.activeElement is the host there). */
 const activeField=()=>{let node=document.activeElement;while(node&&node.shadowRoot&&node.shadowRoot.activeElement)node=node.shadowRoot.activeElement;return node;};
 const HINT=/user|login|email|account|phone|identifier|signin/i;
 const STEP_HINT=/user|login|identifier|signin|account/i;
 function usernameFor(password){
  const deep=inShadow(password),scope=scopeOf(password),list=inputsIn(scope,deep),candidates=list.filter(el=>isTextLike(el)&&visible(el)&&precedes(list,el,password,deep));
  if(!candidates.length)return null;
  const hinted=candidates.filter(el=>tokens(el).includes('username')||tokens(el).includes('email')||HINT.test(`${el.name} ${el.id}`));
  return (hinted.length?hinted:candidates).at(-1);
 }
 /** {kind, passwords, current, fresh, username} for the sign-in form that contains this password field. */
 function analyze(password){
  const scope=scopeOf(password),passwords=passwordsIn(scope,inShadow(password)),fresh=passwords.filter(el=>tokens(el).includes('new-password'));
  let kind='login',current=passwords[0],next=[];
  if(passwords.length>=3){kind='change';current=passwords[0];next=passwords.slice(1,3);}
  else if(passwords.length===2||fresh.length){kind=passwords.length===2&&!fresh.length&&tokens(passwords[0]).includes('current-password')?'change':'signup';current=kind==='change'?passwords[0]:null;next=kind==='change'?[passwords[1]]:(fresh.length?fresh:passwords);}
  return {kind,passwords,current,fresh:next,username:usernameFor(passwords[0])};
 }
 const EMAIL_HINT=/e-?mail/i;
 /** A field that asks for an email address: type=email, autocomplete=email, or a name, id or placeholder that says so. */
 const looksEmail=el=>isTextLike(el)&&(el.type==='email'||tokens(el).includes('email')||EMAIL_HINT.test(`${el.name} ${el.id} ${el.getAttribute('placeholder')||''}`));
 /** An email field that is not the username of a sign-in (a newsletter, a checkout, the email of a sign-up form); never a search box. */
 const emailLike=el=>looksEmail(el)&&visible(el)&&!tokens(el).includes('username')&&!tokens(el).includes('current-password')&&!el.closest('[role=search],search');
 const rectOf=el=>{const r=el.getBoundingClientRect();return {x:r.left,y:r.top,width:r.width,height:r.height};};
 /** The only visible text field of its form or page, and it says it is a user name (autocomplete=username, or a name or id such as login, identifier, account): the first step of a two-page sign-in. */
 function identifierStep(el,list){
  if(!visible(el)||el.type==='search'||el.closest('[role=search],search'))return false;
  const fields=list.filter(field=>isTextLike(field)&&visible(field));
  return fields.length===1&&fields[0]===el&&(tokens(el).includes('username')||STEP_HINT.test(`${el.name} ${el.id}`));
 }
 function describe(el){
  if(isPassword(el)){
   const info=analyze(el),isNew=info.fresh.includes(el);
   return {role:isNew?'new-password':'password',kind:info.kind,fieldId:idOf(el),usernameId:info.username?idOf(info.username):'',passwordIds:info.passwords.map(idOf),freshIds:info.fresh.map(idOf),rect:rectOf(el)};
  }
  if(isTextLike(el)){
   const deep=inShadow(el),scope=scopeOf(el),list=inputsIn(scope,deep),all=list.filter(p=>isPassword(p)&&visible(p)),password=all.find(p=>precedes(list,el,p,deep));
   const email=()=>({role:'email',kind:'signup',fieldId:idOf(el),usernameId:idOf(el),passwordIds:[],freshIds:[],rect:rectOf(el)});
   if(password){
    const info=analyze(password);
    if(usernameFor(password)===el)return {role:'username',kind:info.kind,fieldId:idOf(el),usernameId:idOf(el),passwordIds:info.passwords.map(idOf),freshIds:info.fresh.map(idOf),rect:rectOf(el),email:looksEmail(el)};
    return info.kind==='signup'&&emailLike(el)?email():null;// the email of a sign-up form that is not its username field
   }
   if(all.length&&analyze(all[0]).kind==='login')return null;// a sign-in form: its saved logins are the offer, never a new mask
   if(!all.length&&identifierStep(el,list))return {role:'username',kind:'login',identifier:true,fieldId:idOf(el),usernameId:idOf(el),passwordIds:[],freshIds:[],rect:rectOf(el),email:looksEmail(el)};// the user-name page of a two-page sign-in
   return emailLike(el)?email():null;
  }
  return null;
 }
 /** A list is open, or one is still being placed (a frame's list waits for the page around it to say where the frame is): a scroll, a press, a resize or typing closes either. */
 const listLive=()=>open||Date.now()<placingUntil;
 const announce=el=>{const info=el&&describe(el);if(!info)return;const now=Date.now();if(now<quietUntil||now-sentFocusAt<80)return;sentFocusAt=now;if(!topFrame)placingUntil=now+2600;send('acira:pw-focus',info);};

 // --- what the user submitted ---------------------------------------------------------------------------------------
 function snapshot(scope){
  const passwords=passwordsIn(scope);if(!passwords.length)return null;
  const info=analyze(passwords[0]),username=info.username?info.username.value.trim():'';
  let password='',previous='';
  if(info.kind==='login')password=info.current.value;
  else if(info.kind==='signup'){const [a,b]=info.fresh;password=a.value;if(b&&b.value!==password)return null;}
  else{previous=info.current.value;const [a,b]=info.fresh;password=a.value;if(b&&b.value!==password)return null;}
  if(!password||password.length>MAX_PASSWORD||username.length>MAX_USER)return null;
  return {kind:info.kind,username,password,hadPrevious:Boolean(previous),passwords:info.passwords};
 }
 function submitted(scope){
  if(!topFrame)return;// a frame inside the page never captures a sign-in
  const now=Date.now();if(now-lastSubmit<700)return;
  // A real user gesture must be recent: a page calling requestSubmit() by itself never produces a prompt.
  if(!(navigator.userActivation&&navigator.userActivation.isActive))return;
  const shot=snapshot(scope);if(!shot)return;lastSubmit=now;
  send('acira:pw-submit',{kind:shot.kind,username:shot.username,password:shot.password,hadPrevious:shot.hadPrevious});
  watchForm(shot.passwords);
 }
 // Username-first sign-ins (Google, Microsoft): the first page asks only for the username, the next for the password. The username step
 // is reported (main keeps it in memory for this tab and origin for a few minutes) so the password page can be saved with it.
 // Only a lone visible field that names itself a username, email or phone counts; search boxes and forms with other inputs never do.
 let lastStep=0;
 function usernameStep(scope){
  if(!topFrame||Date.now()-lastStep<700||passwordsIn(scope).length||!(navigator.userActivation&&navigator.userActivation.isActive))return;
  const fields=[...scope.querySelectorAll('input')].filter(el=>isTextLike(el)&&visible(el));
  if(fields.length!==1)return;
  const field=fields[0];if(field.type==='search'||field.closest('[role=search],search'))return;
  if(!(field.type==='email'||tokens(field).includes('username')||tokens(field).includes('email')||HINT.test(`${field.name} ${field.id}`)))return;
  const username=field.value.trim();if(!username||username.length>MAX_USER)return;
  lastStep=Date.now();send('acira:pw-username',{username});
 }
 /** Single-page sign-ins: the form disappearing is the success signal; staying visible is failure. */
 function watchForm(fields){
  const started=Date.now(),timer=setInterval(()=>{
   const gone=fields.every(el=>!el.isConnected||!visible(el));
   if(gone){clearInterval(timer);send('acira:pw-form-gone',{});}
   else if(Date.now()-started>5000){clearInterval(timer);send('acira:pw-form-stays',{});}
  },250);
 }
 addEventListener('submit',event=>{if(!event.isTrusted)return;const form=event.target;if(form instanceof HTMLFormElement){if(passwordsIn(form).length)submitted(form);else usernameStep(form);}},true);
 addEventListener('click',event=>{
  if(!event.isTrusted||event.button!==0)return;
  const target=event.target instanceof Element?event.target.closest('button,input[type=submit],input[type=button],a[role=button],[role=button]'):null;
  if(target){const scope=target.closest('form')||document.body;if(passwordsIn(scope).some(p=>p.value))setTimeout(()=>submitted(scope),0);else setTimeout(()=>usernameStep(scope),0);}
  const hit=event.composedPath&&event.composedPath()[0]||event.target,field=hit instanceof Element?hit.closest('input'):null;if(field&&field===activeField())announce(field);
 },true);
 addEventListener('keydown',event=>{
  if(!event.isTrusted)return;
  if(open&&!passive&&['ArrowDown','ArrowUp','Enter','Escape'].includes(event.key)&&!event.shiftKey&&!event.altKey&&!event.ctrlKey&&!event.metaKey){event.preventDefault();event.stopImmediatePropagation();send('acira:pw-key',{key:event.key});return;}
  if(event.key==='ArrowDown'&&!open&&activeField()&&describe(activeField()))announce(activeField());
  if(event.key==='Enter'&&!event.target.form){if(isPassword(event.target))setTimeout(()=>submitted(document.body),0);else if(isTextLike(event.target))setTimeout(()=>usernameStep(document.body),0);}
 },true);

 // --- suggestion list triggers --------------------------------------------------------------------------------------
 // A page announces a field that gets focus; a frame inside it only after the person's own click or key press (focus events fired by a script are "trusted" too, so focus alone proves nothing).
 addEventListener('focusin',event=>{if(!topFrame)return;const hit=event.composedPath&&event.composedPath()[0]||event.target;if(hit instanceof Element&&event.isTrusted!==false)announce(hit);},true);
 addEventListener('mousedown',event=>{if(event.isTrusted&&listLive()){placingUntil=0;send('acira:pw-dismiss',{});}},true);
 addEventListener('input',event=>{if(event.isTrusted&&listLive()){placingUntil=0;send('acira:pw-dismiss',{});}},true);
 addEventListener('scroll',()=>{if(listLive()){placingUntil=0;send('acira:pw-dismiss',{});}},true);
 addEventListener('resize',()=>{if(listLive()){placingUntil=0;send('acira:pw-dismiss',{});}});
 // 14.10: the list belongs to this document. A navigation (reload, Back, an address typed in) left it floating at the old field's place over the next page, whose own
 // presses and scrolls could not close it (the new document never opened it). Leaving the document closes it; a document kept in the back/forward cache comes back closed.
 addEventListener('pagehide',()=>{if(listLive()){placingUntil=0;open=false;send('acira:pw-dismiss',{});}});

 // --- main -> page --------------------------------------------------------------------------------------------------
 function setValue(el,value){
  if(!isInput(el)||!el.isConnected||el.disabled||el.readOnly||typeof value!=='string'||value.length>MAX_PASSWORD)return false;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,value);
  el.dispatchEvent(new Event('input',{bubbles:true}));el.dispatchEvent(new Event('change',{bubbles:true}));return true;
 }
 ipcRenderer.on('acira:pw-fill',(_event,message)=>{
  if(!message||message.docId!==docId)return;
  const user=message.usernameId?byId(message.usernameId):null;
  if(user&&typeof message.username==='string'&&isTextLike(user))setValue(user,message.username);
  if(typeof message.password==='string')for(const id of Array.isArray(message.passwordIds)?message.passwordIds.slice(0,4):[]){const el=byId(id);if(el&&isPassword(el))setValue(el,message.password);}
  quietUntil=Date.now()+600;// moving focus to the filled field must not reopen the list
  const last=message.passwordIds&&byId(message.passwordIds.at(-1));if(last)try{last.focus({preventScroll:true});}catch{}
 });
 // `passive`: the list belongs to a frame inside this page: the page only closes it (scroll, press, resize, typing) and never takes its keys.
 ipcRenderer.on('acira:pw-open',(_event,message)=>{if(!message)return;if(message.passive===true){if(topFrame){open=message.open===true;passive=open;placingUntil=0;}return;}if(message.docId===docId){open=Boolean(message.open);passive=false;placingUntil=0;}});
 // Main asks where the child frame at this place of the page's frame tree sits in this page (the place comes from the engine's own frame tree, never from the frame's src): the box of its
 // content, clipped to the window, or null. window.frames lists the same children in the same order; a different count means no answer. Asked after every person-driven announcement
 // from a frame, whether or not a login is saved, so what this page can see does not depend on it.
 ipcRenderer.on('acira:pw-frame-box',(_event,message)=>{
  if(!topFrame||!message||!Number.isInteger(message.id)||!Number.isInteger(message.index)||!Number.isInteger(message.count))return;
  placingUntil=Date.now()+2600;// a list for a frame of this page is being placed
  // Answered two frames later (or after 300 ms when frames are not drawn): a scroll that happened while this page was busy is dispatched by then, BEFORE the answer, so main hears the dismiss first and the list never opens.
  let answered=false;
  const answer=()=>{
   if(answered)return;answered=true;
   let box=null;
  try{
   const win=window.frames.length===message.count&&message.index>=0&&message.index<message.count?window.frames[message.index]:null,owner=win?[...document.querySelectorAll('iframe,frame')].find(el=>el.contentWindow===win):null;
   if(owner){
    const rect=owner.getBoundingClientRect(),style=getComputedStyle(owner);
    const left=rect.left+(parseFloat(style.borderLeftWidth)||0)+(parseFloat(style.paddingLeft)||0),top=rect.top+(parseFloat(style.borderTopWidth)||0)+(parseFloat(style.paddingTop)||0);
    const width=owner.clientWidth-(parseFloat(style.paddingLeft)||0)-(parseFloat(style.paddingRight)||0),height=owner.clientHeight-(parseFloat(style.paddingTop)||0)-(parseFloat(style.paddingBottom)||0);
    const x0=Math.max(0,left),y0=Math.max(0,top),x1=Math.min(innerWidth,left+width),y1=Math.min(innerHeight,top+height);
    // a frame drawn at another size than its layout (scaled, rotated) has a place this cannot give as a plain box: no box, no list
    const scaled=Math.abs(rect.width-owner.offsetWidth)>1||Math.abs(rect.height-owner.offsetHeight)>1;
    if(!scaled&&style.visibility!=='hidden'&&style.display!=='none'&&x1-x0>1&&y1-y0>1)box={x:left,y:top,width,height,clip:{x:x0,y:y0,width:x1-x0,height:y1-y0}};
   }
  }catch{box=null;}
   send('acira:pw-frame-box',{id:message.id,box});
  };
  try{requestAnimationFrame(()=>requestAnimationFrame(answer));}catch{}// two frames: a wheel turn that arrived while the page was busy is reported to the page one frame after it is applied
  setTimeout(answer,300);
 });
 // After a submit, main probes the page every few hundred ms: a different document id than the one that submitted means the browser
 // navigated, and the answer says whether a sign-in form is still showing (success or failure). No chatter unless main asks.
 addEventListener('load',()=>{settledAt=Date.now();},{once:true});
 ipcRenderer.on('acira:pw-probe',()=>{
  const active=document.activeElement;
  // A document that only just finished loading may still be drawing its form: answer "not yet" for the first second.
  send('acira:pw-ready',{passwordFields:!settledAt||Date.now()-settledAt<800?-1:passwordsIn(document.body).length,typing:Boolean(active&&active!==document.body&&(/^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName)||active.isContentEditable))});
 });
}
