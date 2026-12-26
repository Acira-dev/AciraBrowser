// SPDX-License-Identifier: MIT
// Adapted from apps/desktop/acira-integration/target-picker.cjs (Acira). Unchanged except this header.
'use strict';
const crypto = require('node:crypto');
const {extractionScript} = require('./target-extractor.cjs');

const WORLD = 1087;
const HTML = '<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; script-src \'none\'; form-action \'none\'; base-uri \'none\'"><style>html,body{margin:0;width:100%;height:100%;background:transparent;cursor:crosshair}#target{position:fixed;pointer-events:none;box-sizing:border-box;border:2px solid #3159f7;background:#3159f710;border-radius:3px}#hint{position:fixed;top:14px;left:50%;transform:translateX(-50%);font:13px system-ui;color:#17234a;background:#fff;border:1px solid #d8dfea;border-radius:8px;padding:10px 16px;box-shadow:0 3px 18px #0002;white-space:nowrap}</style><div id="target"></div><div id="hint">Select a page element · Esc to cancel · Selected element won’t be activated</div>';
const sha = value => crypto.createHash('sha256').update(value).digest('hex');
const sameBounds = (a,b) => a && b && ['x','y','width','height'].every(key => a[key] === b[key]);

/** Main-only owner-selected observation. No policy or account authority is issued.
 * The returned hold must remain current through the backend receipt write.
 */
function createTargetPicker({WebContentsView,session,getWindow,resolveSource,now=Date.now}) {
  let active = null;
  function cancel(reason='TARGET_SELECTION_CANCELLED') { active?.cancel(reason); }
  async function choose(admissible=()=>true) {
    if (active) throw Error('TARGET_SELECTION_ACTIVE');
    const original = resolveSource(), win = getWindow();
    if (!original || !win || win.isDestroyed()) throw Error('TARGET_SOURCE_UNAVAILABLE');
    const wc = original.contents, bounds = {...original.bounds}, zoom = wc.getZoomFactor(), url = wc.getURL();
    const address = new URL(url);
    if (!['https:','http:'].includes(address.protocol) || address.username || address.password || wc.isLoadingMainFrame()) throw Error('TARGET_SOURCE_UNAVAILABLE');
    const frame = wc.mainFrame, until = now()+120000, requestId = crypto.randomUUID();
    const source = {profile_id:original.profileId,tab_id:original.tabId,web_contents_id:wc.id,frame_process_id:frame.processId,frame_routing_id:frame.routingId,document_generation:original.generation,origin:address.origin,url_digest:sha(url)};
    const documentURL='data:text/html;charset=utf-8,'+encodeURIComponent(HTML);let documentAdmitted=false;
    const privateSession = session.fromPartition('acira-target-picker-'+requestId);
    privateSession.setPermissionRequestHandler((_contents,_permission,done)=>done(false));
    privateSession.setPermissionCheckHandler(()=>false);
    privateSession.webRequest.onBeforeRequest((details,done)=>{const admitted=!documentAdmitted&&details.url===documentURL&&details.resourceType==='mainFrame'&&details.webContentsId===view.id;if(admitted)documentAdmitted=true;done({cancel:!admitted});});
    privateSession.on('will-download',event=>event.preventDefault());
    const overlay = new WebContentsView({webPreferences:{session:privateSession,sandbox:true,contextIsolation:true,nodeIntegration:false,nodeIntegrationInSubFrames:false,nodeIntegrationInWorker:false,javascript:false,webSecurity:true,webviewTag:false,devTools:false,backgroundThrottling:false}});
    overlay.setBackgroundColor('#00000000');overlay.setBounds(bounds);
    const view = overlay.webContents;
    view.setWindowOpenHandler(()=>({action:'deny'}));
    view.on('will-navigate',event=>event.preventDefault());view.on('will-attach-webview',event=>event.preventDefault());
    let settled=false,closed=false,selected=false,hover=null,sequence=0,style=null,timer,reading=false,queued=null;
    let resolve,reject;
    const result=new Promise((yes,no)=>{resolve=yes;reject=no;});
    // Navigation can cancel while the trusted overlay is still loading.
    result.catch(()=>{});
    function current() {
      try {
      if (closed || !admissible() || now()>=until || win.isDestroyed() || wc.isDestroyed() || view.isDestroyed() || wc.isLoadingMainFrame() || wc.mainFrame!==frame || wc.getURL()!==url || wc.getZoomFactor()!==zoom) return false;
      const live=resolveSource();
      return !!live && live.contents===wc && live.profileId===original.profileId && live.tabId===original.tabId && live.generation===original.generation && sameBounds(live.bounds,bounds);
      } catch { return false; }
    }
    function close() {
      if(closed)return;closed=true;clearInterval(timer);
      for(const event of ['did-start-navigation','render-process-gone','destroyed'])wc.removeListener(event,changed);
      wc.removeListener('before-mouse-event',swallow);wc.removeListener('before-input-event',swallow);
      if(!win.isDestroyed()&&win.contentView.children.includes(overlay))win.contentView.removeChildView(overlay);
      if(!view.isDestroyed())view.close({waitForBeforeUnload:false});
      if(active?.requestId===requestId)active=null;
    }
    function failed(reason) { if(!settled){settled=true;reject(Error(reason));}close(); }
    function changed(){failed('TARGET_SOURCE_CHANGED');}
    function swallow(event){event.preventDefault();}
    async function queueInspect(mouse,finish) {
      if(reading){if(!queued?.finish)queued={mouse,finish};return;}
      reading=true;
      try{await inspect(mouse,finish);}finally{reading=false;const next=queued;queued=null;if(next&&!closed&&!selected)void queueInspect(next.mouse,next.finish);}
    }
    async function inspect(mouse,finish) {
      if(selected || !current()) {if(!current())changed();return;}
      const own=++sequence,point={x:mouse.x/zoom,y:mouse.y/zoom};
      try {
        // This fixed isolated-world program is observational only. A late result
        // cannot become a capture after navigation, cancellation or another hit.
        let deadline,target;
        try{target=await Promise.race([wc.executeJavaScriptInIsolatedWorld(WORLD,[{code:extractionScript(point)}],false),new Promise((_,no)=>{deadline=setTimeout(()=>no(Error('TARGET_READ_TIMEOUT')),1000);})]);}finally{clearTimeout(deadline);}
        if(own!==sequence||!current())return;
        if(!target||typeof target!=='object'||JSON.stringify(target).length>20000)throw Error('TARGET_METADATA_UNSUPPORTED');
        const fingerprint=sha(JSON.stringify(target));
        if(finish){
          if(!hover||hover.fingerprint!==fingerprint)throw Error('TARGET_CHANGED_SELECT_AGAIN');
          selected=true;settled=true;
          resolve({payload:{version:'1',request_id:requestId,captured_at:new Date(now()).toISOString(),source,target},current,release:close});
        } else {
          hover={fingerprint};
          const r=target.rect,css='#target{left:'+Math.round(r.x*zoom)+'px;top:'+Math.round(r.y*zoom)+'px;width:'+Math.round(r.width*zoom)+'px;height:'+Math.round(r.height*zoom)+'px}';
          const next=await view.insertCSS(css);
          if(!current()){await view.removeInsertedCSS(next);return;}
          const old=style;style=next;if(old)await view.removeInsertedCSS(old);
        }
      }catch(error){if(finish)failed(error.message||'TARGET_CAPTURE_FAILED');else hover=null;}
    }
    active={requestId,cancel:failed,place(){if(!current()){changed();return;}if(win.contentView.children.includes(overlay))win.contentView.removeChildView(overlay);win.contentView.addChildView(overlay);}};
    wc.on('before-mouse-event',swallow);wc.on('before-input-event',swallow);
    for(const event of ['did-start-navigation','render-process-gone','destroyed'])wc.on(event,changed);
    view.on('before-input-event',(event,input)=>{event.preventDefault();if(input.type==='keyDown'&&input.key==='Escape')failed('TARGET_SELECTION_CANCELLED');});
    view.on('before-mouse-event',(event,mouse)=>{event.preventDefault();if(mouse.type==='mouseMove')void queueInspect(mouse,false);else if(mouse.type==='mouseUp'&&mouse.button==='left')void queueInspect(mouse,true);});
    timer=setInterval(()=>{if(!current())changed();},100);
    try {
      win.contentView.addChildView(overlay);
      await view.loadURL(documentURL);
      if(!current())throw Error('TARGET_SOURCE_CHANGED');
      view.focus();
    }catch(error){failed(error.message||'TARGET_PICKER_UNAVAILABLE');}
    return result;
  }
  return {choose,cancel,place(){active?.place();},get active(){return !!active;}};
}

module.exports={createTargetPicker};
