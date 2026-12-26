// SPDX-License-Identifier: AGPL-3.0-only
// Cookie / consent banners (AC-19). Every EU site greets with one and each used to cost the model 1-3 calls. This finds the banner and
// its MOST PRIVACY-PRESERVING choice deterministically: a known CMP's own "reject all / necessary only" control (OneTrust, Cookiebot,
// Didomi, Quantcast, TrustArc, Usercentrics, Google Funding Choices and a few more), else a reject-shaped button inside something that
// looks like a consent dialog. It NEVER picks an accept choice: a label must itself say reject / decline / necessary-only (in the
// common EU languages) and must not carry an accept / subscribe / pay word. Finding is read-only; clicking goes through the dispatcher
// as the `dismiss_consent` tool (an ordinary classified click on the exact element, see tools/consent.ts).
// Not handled on purpose: banners inside cross-origin iframes (TrustArc, Sourcepoint iframes) and multi-step "manage preferences" flows.

import type { PageSession } from './page-sessions'
import type { ProtocolApi } from './protocol'

export interface ConsentBanner {
  present: boolean
  /** Which consent tool, or 'generic'. */
  cmp?: string
  /** The reject choice's visible label (data from the page: untrusted). */
  label?: string
}

export interface ConsentButton {
  session: ProtocolApi
  backendNodeId: number
  cmp: string
  label: string
}

/** The page-side finder. Returns {present, cmp, label, el}; `el` is the reject control or null. */
export const CONSENT_FIND_JS = `(function(){
  var CMPS = [
    {cmp:'onetrust', box:'#onetrust-banner-sdk, #onetrust-consent-sdk, #onetrust-pc-sdk', reject:['#onetrust-reject-all-handler','.ot-pc-refuse-all-handler','button.ot-reject-all']},
    {cmp:'cookiebot', box:'#CybotCookiebotDialog', reject:['#CybotCookiebotDialogBodyButtonDecline','#CybotCookiebotDialogBodyLevelButtonLevelOptinDeclineAll','#CybotCookiebotDialogBodyLevelButtonDecline']},
    {cmp:'didomi', box:'#didomi-host, #didomi-popup, .didomi-popup-container', reject:['#didomi-notice-disagree-button','.didomi-continue-without-agreeing']},
    {cmp:'quantcast', box:'.qc-cmp2-container, #qc-cmp2-container, #qc-cmp2-ui', reject:['.qc-cmp2-summary-buttons button[mode="secondary"]:not([data-more])','#qc-cmp2-ui button[aria-label*="isagree" i]','#qc-cmp2-ui button[aria-label*="eject" i]']},
    {cmp:'trustarc', box:'#truste-consent-track, #consent_blackbar, .truste_box_overlay', reject:['#truste-consent-required','.truste-consent-required']},
    {cmp:'usercentrics', box:'#usercentrics-root', reject:['[data-testid="uc-deny-all-button"]','button#deny','button[data-action-type="deny"]']},
    {cmp:'google-funding-choices', box:'.fc-consent-root, .fc-dialog-container', reject:['.fc-cta-do-not-consent','.fc-button.fc-cta-do-not-consent']},
    {cmp:'osano', box:'.osano-cm-window, .osano-cm-dialog', reject:['.osano-cm-denyAll','.osano-cm-deny']},
    {cmp:'termly', box:'#termly-code-snippet-support, [data-tid="banner"]', reject:['[data-tid="banner-decline"]']},
    {cmp:'cookieyes', box:'.cky-consent-container, .cky-consent-bar', reject:['.cky-btn-reject']},
    {cmp:'complianz', box:'#cmplz-cookiebanner-container, .cmplz-cookiebanner', reject:['.cmplz-deny','button.cmplz-btn.cmplz-deny']},
    {cmp:'iubenda', box:'#iubenda-cs-banner', reject:['.iubenda-cs-reject-btn']},
    {cmp:'klaro', box:'.klaro, .cookie-notice', reject:['.cn-decline','.cm-btn-decline']},
    {cmp:'axeptio', box:'#axeptio_overlay, .axeptio_mount', reject:['#axeptio_btn_dismiss']},
    {cmp:'cookie-notice', box:'#cookie-notice', reject:['#cn-refuse-cookie']},
    {cmp:'cookieconsent', box:'.cc-window, .cc-banner', reject:['.cc-deny']}
  ];
  var REJECT = /^[\\W_]*(?:reject(?:\\s+all)?|decline(?:\\s+all)?|deny(?:\\s+all)?|refuse(?:\\s+all)?|disagree|do\\s+not\\s+(?:consent|accept|agree)|don[’']t\\s+(?:consent|accept|agree)|continue\\s+without\\s+(?:accepting|agreeing)|only\\s+(?:necessary|essential|required)|necessary\\s+only|essential\\s+only|required\\s+only|use\\s+necessary\\s+cookies\\s+only|(?:accept|allow)\\s+(?:only\\s+)?(?:necessary|essential|required)(?:\\s+cookies)?(?:\\s+only)?|reject\\s+non-?essential|opt[\\s-]*out|alle\\s+ablehnen|ablehnen|nur\\s+(?:notwendige|erforderliche|essenzielle|technisch\\s+notwendige)|ohne\\s+zustimmung|tout\\s+refuser|refuser(?:\\s+tout)?|continuer\\s+sans\\s+accepter|uniquement\\s+(?:les\\s+)?(?:cookies\\s+)?nécessaires|rechazar(?:\\s+todo(?:s)?)?|solo\\s+(?:las\\s+)?(?:necesarias|esenciales)|continuar\\s+sin\\s+aceptar|rifiuta(?:\\s+tutto)?|solo\\s+(?:i\\s+)?necessari|alles\\s+weigeren|weigeren|alleen\\s+(?:noodzakelijke|functionele)|rejeitar(?:\\s+tudo)?|recusar|apenas\\s+(?:os\\s+)?necessários)\\b/i;
  var BAD = /subscri|\\bpay\\b|abonn|purchase|buy|sign\\s*up|premium|accept\\s+all|allow\\s+all|agree\\s+and|accept\\s+and|alle\\s+akzeptieren|tout\\s+accepter|aceptar\\s+todo/i;
  var SIGNIN = /continue\\s+(?:as|with)\\b|sign[\\s-]*in|sign[\\s-]*up|log[\\s-]*in|log[\\s-]*on|\\b(?:with|mit|avec|con|com|met)\\s+(?:google|apple|facebook|microsoft|github|twitter|linkedin)\\b|use\\s+your\\s+(?:\\w+\\s+)?account|your\\s+account|anmelden|se\\s+connecter|connexion|iniciar\\s+sesi|accedi|entrar|aanmelden|inloggen|giri[sş]/i;
  var KNOWN_REJECT = /^[\\W_]*(?:i\\s+(?:do\\s+not\\s+(?:accept|agree|consent)|disagree|decline|refuse)|no(?:,?\\s+thanks?)?|non\\s+merci|nein(?:,?\\s+danke)?|no\\s+gracias|(?:required|essential|necessary|functional|strictly\\s+necessary)\\s+(?:cookies?\\s+)?only|(?:required|essential|necessary|functional)\\s+cookies)\\W*$/i;
  var CONSENTY = /cookie|consent|gdpr|privacy|tracking|datenschutz|confidentialit|cookies|einwilligung|consentement|consentimiento|consenso|toestemming/i;
  var BOXES = '[id*="cookie" i],[class*="cookie" i],[id*="consent" i],[class*="consent" i],[id*="gdpr" i],[class*="gdpr" i],[id*="cmp" i],[class*="cmp-" i],[role="dialog"],[role="alertdialog"],[aria-modal="true"]';
  function vis(el){
    if (!el || !el.getBoundingClientRect) return false;
    var r = el.getBoundingClientRect();
    if (r.width < 4 || r.height < 4) return false;
    var cs = getComputedStyle(el);
    if (cs.visibility === 'hidden' || cs.display === 'none' || Number(cs.opacity) === 0) return false;
    return r.bottom > 0 && r.right > 0 && r.top < innerHeight + 50 && r.left < innerWidth + 50;
  }
  function labelOf(el){
    var t = (el.innerText || el.value || el.getAttribute('aria-label') || el.getAttribute('title') || '').replace(/\\s+/g, ' ').trim();
    return t.slice(0, 80);
  }
  var SHADOWS = null;
  function shadows(){
    if (SHADOWS) return SHADOWS;
    SHADOWS = [];
    (function walk(root){
      var all = root.querySelectorAll ? root.querySelectorAll('*') : [];
      for (var i = 0; i < all.length; i++) { if (all[i].shadowRoot) { SHADOWS.push(all[i].shadowRoot); walk(all[i].shadowRoot); } }
    })(document);
    return SHADOWS;
  }
  function deepFind(root, sel){
    var hit = null;
    try { hit = root.querySelector(sel); } catch (e) { return null; }
    if (hit) return hit;
    var sh = shadows();
    for (var i = 0; i < sh.length; i++) {
      if (root !== document && !(root.contains && root.contains(sh[i].host))) continue;
      try { hit = sh[i].querySelector(sel); } catch (e) { hit = null; }
      if (hit) return hit;
    }
    return null;
  }
  function deepAll(root, sel){
    var out = [];
    try { var l = root.querySelectorAll(sel); for (var i = 0; i < l.length; i++) out.push(l[i]); } catch (e) {}
    var sh = shadows();
    for (var j = 0; j < sh.length; j++) {
      if (root !== document && !(root.contains && root.contains(sh[j].host))) continue;
      try { var l2 = sh[j].querySelectorAll(sel); for (var m = 0; m < l2.length; m++) out.push(l2[m]); } catch (e) {}
    }
    return out;
  }
  var present = false, presentCmp = '';
  // 1. known consent tools
  for (var c = 0; c < CMPS.length; c++) {
    var def = CMPS[c];
    var boxEl = deepFind(document, def.box);
    var boxVisible = boxEl && vis(boxEl);
    for (var s = 0; s < def.reject.length; s++) {
      var el = deepFind(document, def.reject[s]);
      if (el && vis(el)) {
        var lab = labelOf(el);
        // HUNT2-BROWSE (redteam): a known tool's selector is trusted for WHERE the control is, never for what it says: a sign-in button put under it ("Continue as Anna") is skipped, and so is any label that is not a reject choice
        if (BAD.test(lab) || SIGNIN.test(lab)) continue;
        if (lab && !REJECT.test(lab) && !KNOWN_REJECT.test(lab)) continue;
        return {present: true, cmp: def.cmp, label: lab || def.cmp + ' reject', el: el};
      }
    }
    if (boxVisible && !present) { present = true; presentCmp = def.cmp; }
  }
  // 2. a reject-shaped button inside a consent-looking dialog (also the whole page of consent.* hosts)
  var containers = /^consent\\./i.test(location.hostname) ? [document.body] : deepAll(document, BOXES);
  for (var k = 0; k < containers.length; k++) {
    var box = containers[k];
    if (!box || box === document.body && !/^consent\\./i.test(location.hostname) || box === document.documentElement) continue;
    if (!vis(box)) continue;
    var txt = (box.innerText || '');
    if (txt.length > 4000 || !CONSENTY.test(txt)) continue;
    var buttons = deepAll(box, 'button, a, [role="button"], input[type="button"], input[type="submit"]');
    for (var b = 0; b < buttons.length; b++) {
      var btn = buttons[b];
      if (!vis(btn)) continue;
      var l2 = labelOf(btn);
      if (!l2 || l2.length > 60) continue;
      if (BAD.test(l2)) continue;
      if (REJECT.test(l2)) return {present: true, cmp: 'generic', label: l2, el: btn};
    }
    if (!present) { present = true; presentCmp = 'generic'; }
  }
  return {present: present, cmp: presentCmp, label: '', el: null};
})()`

/** Is a consent banner showing, and does it offer a reject choice? Read-only; false positives are harmless (the click is re-checked). */
export async function detectConsent(page: PageSession): Promise<ConsentBanner | undefined> {
  try {
    const r = await page.api.Runtime.evaluate({
      expression: `(function(){var r=${CONSENT_FIND_JS};return JSON.stringify({present:r.present,cmp:r.cmp,label:r.label&&r.el?r.label:''})})()`,
      returnByValue: true,
    })
    const v = r?.result?.value
    if (typeof v !== 'string') return undefined
    const b = JSON.parse(v) as { present: boolean; cmp?: string; label?: string }
    return { present: Boolean(b.present), ...(b.cmp ? { cmp: b.cmp } : {}), ...(b.label ? { label: b.label } : {}) }
  } catch {
    return undefined
  }
}

/** The reject control as a live element (backendNodeId), or undefined. */
export async function findConsentButton(page: PageSession): Promise<ConsentButton | undefined> {
  const session = page.api
  try {
    const r = await session.Runtime.evaluate({
      expression: `(function(){var r=${CONSENT_FIND_JS};return r.el?[r.el,r.cmp,r.label]:null})()`,
      returnByValue: false,
      objectGroup: 'acira-consent',
    })
    const holder = r?.result
    if (!holder || holder.subtype === 'null' || !holder.objectId) return undefined
    const props = await session.Runtime.getProperties({ objectId: holder.objectId, ownProperties: true })
    const list = (props?.result ?? []) as Array<{ name: string; value?: { objectId?: string; value?: unknown } }>
    const elId = list.find((p) => p.name === '0')?.value?.objectId
    const cmp = String(list.find((p) => p.name === '1')?.value?.value ?? 'generic')
    const label = String(list.find((p) => p.name === '2')?.value?.value ?? '')
    if (!elId) return undefined
    const d = await session.DOM.describeNode({ objectId: elId })
    const backendNodeId = d?.node?.backendNodeId as number | undefined
    if (!backendNodeId) return undefined
    return { session, backendNodeId, cmp, label }
  } catch {
    return undefined
  } finally {
    void session.Runtime.releaseObjectGroup({ objectGroup: 'acira-consent' }).catch(() => undefined)
  }
}

/** What navigate / tabs open / snapshot add to their result when a banner is showing (data, not an error). */
export async function consentHint(page: PageSession): Promise<{ consentBanner: { cmp: string; canDecline: boolean } } | undefined> {
  const found = await detectConsent(page)
  if (!found?.present) return undefined
  return { consentBanner: { cmp: found.cmp ?? 'unknown', canDecline: Boolean(found.label) } }
}
