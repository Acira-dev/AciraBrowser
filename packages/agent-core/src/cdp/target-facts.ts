// SPDX-License-Identifier: AGPL-3.0-only
// Resolves contracts.TargetFacts for an element straight from the page (DOM attributes via one
// Runtime.callFunctionOn, role/name from the AX snapshot entry). Nothing here comes from model text: the
// policy gate and the approval card are built on these facts, so they must describe what will really
// be clicked/typed into.

import type { Rect, TargetFacts } from '../contracts'
import { classifyEditor, RAW_FACTS_FN as EDITOR_FACTS_FN, type BreakStyle, type RawEditorFacts } from './input/editors'
import type { ResolvedRef } from './observer/observer'
import { AD_SIGNAL_FN, adReasonOf, type AdPageSignal } from '../policy/ads'
import { readPageShape, SHAPE_HINT } from './page-shape'
import type { ProtocolApi } from './protocol'

/** Raw attributes read in the page; classification happens in Node so it can be unit tested. */
export interface RawElementInfo {
  tag: string
  type: string
  autocomplete: string
  id: string
  name: string
  placeholder: string
  ariaLabel: string
  title: string
  inputMode: string
  labelsText: string
  roleAttr: string
  isEditable: boolean
  formAction?: string
  formMethod?: string
  fieldSet?: string
  /** FIX23: the form holds a password / file / card / one-time-code field, or is too large to read (structural attributes, never a value) */
  formSecret?: boolean
  /** SIMPLE1: see TargetFacts.formFileOnly */
  formFileOnly?: boolean
  /** CARD2: see TargetFacts.formLoneText */
  formLoneText?: boolean
  formLoneValue?: string
  /** FIX24: see TargetFacts.formFields */
  formFields?: Array<{ n: string; v: string[]; s?: true }>
  href?: string
  /** R101 CLASSIFY: the enclosing a[href] carries the `download` attribute (the browser saves the target instead of showing it). */
  downloadAttr?: boolean
  rect?: Rect
  /** The element's rect in its OWN frame's viewport, and whether the frame-element walk was cut short (cross-origin / sandboxed frame): NG-1. */
  localRect?: Rect
  cut?: boolean
  frameUrl?: string
  /** P8 (agent review, 17 Dec 2026): the element's frame document's OWN origin (location.origin); "null" for an opaque origin (about:blank / srcdoc under a foreign frame, data:, a sandboxed frame). */
  frameOrigin?: string
  nearbyText?: string
  testId?: string
  /** R101 gmailfix: the page declares the control a search field (type=search, role=searchbox, an ancestor role=search / <search>, enterkeyhint or autocomplete "search"). */
  searchDecl?: boolean
}

/** Exported for the W-GAPS-C test that runs it against a fake element (the page-side field-set fingerprint must equal policy/element-rules.fieldSetFingerprint). */
export const ELEMENT_INFO_FN = `function(){
  var el=this;
  var doc=el.ownerDocument||document;
  var base=doc.baseURI;
  function abs(u){try{return new URL(u,base).href}catch(e){return undefined}}
  function attr(n){return (el.getAttribute&&el.getAttribute(n))||''}
  var tag=(el.tagName||'').toLowerCase();
  var type=(attr('type')||(typeof el.type==='string'?el.type:'')).toLowerCase();
  var searchDecl=false;
  try{searchDecl=type==='search'||attr('role').toLowerCase()==='searchbox'||attr('enterkeyhint').toLowerCase()==='search'||/(^|\\s)search(\\s|$)/i.test(attr('autocomplete'))||!!(el.closest&&el.closest('search,[role="search"]'))}catch(e){}
  var labels='';
  try{
    if(el.labels&&el.labels.length){labels=Array.prototype.map.call(el.labels,function(l){return l.innerText||l.textContent||''}).join(' ')}
  }catch(e){}
  var lb=attr('aria-labelledby');
  if(lb){
    lb.split(/\\s+/).forEach(function(id){var n=doc.getElementById(id);if(n)labels+=' '+(n.innerText||n.textContent||'')});
  }
  var form=null;
  try{form=el.form||(el.closest?el.closest('form'):null)}catch(e){}
  var formAction,formMethod,fieldSet,formSecret,formFileOnly,formFields,formLoneText,formLoneValue;
  if(form){
    var fa=form.getAttribute('action');
    formAction=(fa===null||fa==='')?doc.URL:abs(fa);
    formMethod=(form.getAttribute('method')||'get').toLowerCase();
    // W-GAPS-C (8.2): fingerprint of the form's field set (type:name of every control, no values), the same algorithm as policy/element-rules.fieldSetFingerprint
    try{
      var els=form.elements;
      if(els&&els.length>0&&els.length<=64){
        var fl=[];
        for(var fi=0;fi<els.length;fi++){var fc=els[fi];fl.push(String(fc.getAttribute('type')||String(fc.tagName||'').toLowerCase()).toLowerCase().slice(0,128)+':'+String(fc.getAttribute('name')||'').slice(0,128))}
        fl.sort();
        var ft=fl.join('\\n');
        var fh=function(seed){var x=seed>>>0;for(var k=0;k<ft.length;k++){x^=ft.charCodeAt(k);x=Math.imul(x,16777619)>>>0}return ('00000000'+x.toString(16)).slice(-8)};
        fieldSet=fh(2166136261)+fh(0x9747b28c);
      }
    }catch(e){}
    // FIX23: a form that holds a secret or a file (type password / file, a card or one-time-code autocomplete), or one too large to read, is never "only choices"
    try{
      var se=form.elements;
      if(se){
        if(se.length>200){formSecret=true}
        else {
          // SIMPLE1: remember whether a file chooser is the ONLY reason (a search form with a "search by image" chooser): a password / card / one-time-code control always wins
          var sFile=false,sPriv=false;
          for(var si=0;si<se.length&&!sPriv;si++){
            var sc=se[si];var st=String((sc.getAttribute&&sc.getAttribute('type'))||'').toLowerCase();var sa=String((sc.getAttribute&&sc.getAttribute('autocomplete'))||'').toLowerCase();
            if(st==='password'||/(^|\\s)(cc-[a-z-]+|one-time-code|current-password|new-password)(\\s|$)/.test(sa)){sPriv=true}
            else if(st==='file'){sFile=true}
          }
          if(sPriv||sFile){formSecret=true;if(sFile&&!sPriv)formFileOnly=true}
        }
      }
    }catch(e){formSecret=true}
    // CARD2: the shape of a site search box: THIS element is the only visible free-text control of the form, and the form holds no text area and no password / e-mail / phone / number / url / file control
    try{
      var lc=form.elements,lt0=0,lbad=false;
      if(lc&&lc.length>0&&lc.length<=60){
        for(var li=0;li<lc.length&&!lbad;li++){
          var lx=lc[li];var ly=String((lx.getAttribute&&lx.getAttribute('type'))||'').toLowerCase();var lg=String(lx.tagName||'').toLowerCase();
          if(lg==='textarea'||lx.isContentEditable===true){lbad=true;break}
          if(ly==='password'||ly==='email'||ly==='tel'||ly==='number'||ly==='url'||ly==='file'){lbad=true;break}
          if(lg==='input'&&(ly===''||ly==='text'||ly==='search')&&!lx.disabled){
            var lv=!!(lx.offsetWidth||lx.offsetHeight||(lx.getClientRects&&lx.getClientRects().length));
            if(lv){lt0++;if(lx!==el){lbad=true}}
          }
        }
        if(!lbad&&lt0===1&&tag==='input'&&(type===''||type==='text'||type==='search')){formLoneText=true;formLoneValue=String(el.value==null?'':el.value).slice(0,200)}
      }
    }catch(e){}
    // FIX24: the form's named controls and the values the page offers for each, as hashes only (the device matches a page's own navigation to the form's GET submission)
    try{
      var ge=form.elements;
      if(ge&&ge.length>0&&ge.length<=60){
        var gf=[],gok=true;
        var hv=function(s){s=String(s);var a=2166136261,b=0x9747b28c;for(var k=0;k<s.length;k++){var c=s.charCodeAt(k);a=Math.imul(a^c,16777619)>>>0;b=Math.imul(b^c,16777619)>>>0}return ('00000000'+a.toString(16)).slice(-8)+('00000000'+b.toString(16)).slice(-8)};
        for(var gi=0;gi<ge.length&&gok;gi++){
          var gc=ge[gi];var gn=gc.getAttribute&&gc.getAttribute('name');
          if(!gn||gc.disabled)continue;
          var gt=String(gc.getAttribute('type')||'').toLowerCase();var gg=String(gc.tagName||'').toLowerCase();
          if(gt==='reset'||gt==='file'||gt==='password')continue;
          var gv=[],gs=false;
          if(gg==='select'){
            var go=gc.options||[];
            if(go.length>80){gok=false;break}
            for(var oi=0;oi<go.length;oi++){gv.push(hv(go[oi].value))}
            gs=!gc.multiple;
          }else{gv.push(hv(gc.value===undefined?'':gc.value))}
          gf.push(gs?{n:String(gn).slice(0,128),v:gv,s:true}:{n:String(gn).slice(0,128),v:gv});
        }
        if(gok&&gf.length>0)formFields=gf;
      }
    }catch(e){}
  }
  if(el.hasAttribute&&el.hasAttribute('formaction')){formAction=abs(el.getAttribute('formaction'))||formAction}
  if(el.hasAttribute&&el.hasAttribute('formmethod')){formMethod=el.getAttribute('formmethod').toLowerCase()}
  var link=null;
  try{link=el.closest?el.closest('a[href],area[href]'):null}catch(e){}
  var href=link?abs(link.getAttribute('href')):undefined;var downloadAttr=!!(link&&link.hasAttribute&&link.hasAttribute('download'));
  var r=el.getBoundingClientRect();
  var x=r.left,y=r.top,rw=r.width,rh=r.height;
  var cut=false;
  try{
    var w=doc.defaultView;
    // HL1: the frame's content starts INSIDE its border and padding, and a scaled frame (CSS transform / zoom) shows its page at that scale: both move the element in the top window
    while(w&&w.frameElement){var fe=w.frameElement,fr=fe.getBoundingClientRect(),fs=null;try{fs=getComputedStyle(fe)}catch(e){}var fsx=fe.offsetWidth>0&&fr.width>0?fr.width/fe.offsetWidth:1,fsy=fe.offsetHeight>0&&fr.height>0?fr.height/fe.offsetHeight:1;x=fr.left+((fe.clientLeft||0)+(fs?parseFloat(fs.paddingLeft)||0:0)+x)*fsx;y=fr.top+((fe.clientTop||0)+(fs?parseFloat(fs.paddingTop)||0:0)+y)*fsy;rw*=fsx;rh*=fsy;w=w.parent}
    // A cross-origin (or sandboxed) frame hides its frameElement: the walk stops short of the top window and the offset is missing.
    try{cut=!!w&&w!==w.top}catch(e){cut=true}
  }catch(e){cut=true}
  // Only text the user can read as a label: a button's caption. NEVER an input's current value (it may be a card number the
  // agent did not type), so approval cards and policy facts cannot leak it either.
  var own=((type==='submit'||type==='button'||type==='reset')?(el.value||''):(el.tagName==='INPUT'||el.tagName==='TEXTAREA'||el.tagName==='SELECT'?'':(el.innerText||'')));
  var pt='';
  try{var p=el.parentElement;pt=(p&&p.innerText)||''}catch(e){}
  var nearby=[labels,attr('aria-label'),attr('placeholder'),attr('title'),String(own).slice(0,120),pt.slice(0,160)]
    .map(function(s){return String(s||'').replace(/\\s+/g,' ').trim()}).filter(Boolean).join(' | ').slice(0,300);
  return {
    tag:tag,type:type,autocomplete:attr('autocomplete').toLowerCase(),id:attr('id'),name:attr('name'),
    placeholder:attr('placeholder'),ariaLabel:attr('aria-label'),title:attr('title'),inputMode:attr('inputmode'),
    labelsText:labels.replace(/\\s+/g,' ').trim().slice(0,200),roleAttr:attr('role'),isEditable:!!el.isContentEditable,
    formAction:formAction,formMethod:formMethod,fieldSet:fieldSet,formSecret:formSecret,formFileOnly:formFileOnly,formFields:formFields,formLoneText:formLoneText,formLoneValue:formLoneValue,href:href,downloadAttr:downloadAttr,
    rect:{x:x,y:y,width:rw,height:rh},localRect:{x:r.left,y:r.top,width:r.width,height:r.height},cut:cut,frameUrl:doc.location&&doc.location.href,frameOrigin:(function(){try{var o=doc.defaultView&&doc.defaultView.origin;if(typeof o!=='string')o=doc.location&&doc.location.origin;return typeof o==='string'?o:undefined}catch(e){return 'null'}})(),nearbyText:nearby,
    testId:attr('data-testid')||attr('data-test-id')||attr('data-test')||attr('data-qa')||attr('data-cy'),searchDecl:searchDecl
  };
}`

/** S2 (RU-2): ids frameworks generate per render are not stable identity for element rules. */
const VOLATILE_ID = /^(?::r|ember\d|react-|mui-|radix-|headlessui-|downshift-|rc-|__)|\d{4,}|^[0-9a-f-]{16,}$/i

/** S2 (RU-2): the stable attributes element rules match on (page-derived; clipped). */
export function stableAttrsOf(info: { id?: string; name?: string; ariaLabel?: string; testId?: string }): TargetFacts['attrs'] | undefined {
  const c = (s: string | undefined): string => (s ?? '').replace(/\s+/g, ' ').trim().slice(0, 120)
  const out: NonNullable<TargetFacts['attrs']> = {}
  const id = c(info.id)
  if (id && !VOLATILE_ID.test(id)) out.id = id
  if (c(info.name)) out.nameAttr = c(info.name)
  if (c(info.testId)) out.testId = c(info.testId)
  if (c(info.ariaLabel)) out.ariaLabel = c(info.ariaLabel)
  return Object.keys(out).length ? out : undefined
}

/** Splits identifiers like "cardNumber", "cc-number", "billing_cvv" into lowercase whole tokens. */
export function tokenize(...parts: string[]): string[] {
  const tokens: string[] = []
  for (const part of parts) {
    if (!part) continue
    const spaced = part.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase()
    for (const token of spaced.split(/[^a-z0-9]+/)) {
      if (token) tokens.push(token)
    }
  }
  return tokens
}

/**
 * Does the element take typed text? (A2 SEC fix: act fill / type / check aimed at anything else would CLICK it.) A text-like <input>, a
 * <textarea>, contenteditable, or role textbox / searchbox / spinbutton; a custom combobox <div>, a button, a link, a submit input is not.
 */
const ACTIVATING_ROLES = new Set(['button', 'link', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'tab', 'treeitem', 'option'])

export function isTextEntryInfo(
  info: Pick<RawElementInfo, 'tag' | 'type' | 'isEditable' | 'roleAttr'>,
  axRole?: string,
): boolean | undefined {
  // A button / link / summary never takes text, even inside a contenteditable region (descendants report isContentEditable too).
  if (info.tag === 'button' || info.tag === 'a' || info.tag === 'summary') return false
  // A native <input> / <textarea> is decided by what it IS (its type), not by a role: the DOM is the ground truth for those.
  // BU2: a slider and a colour field take a VALUE through fill / type (cdp/input/input.ts fillValueControl), so they are judged and gated exactly like typed text
  if (info.tag === 'input') return !NON_TEXT_TYPES.has(info.type) || info.type === 'range' || info.type === 'color'
  if (info.tag === 'textarea') return true
  const role = (axRole || info.roleAttr || '').toLowerCase()
  if (ACTIVATING_ROLES.has(role)) return false
  if (info.isEditable) return true
  if (role === 'textbox' || role === 'searchbox' || role === 'spinbutton') return true
  // Anything else (a label, a wrapper <div>, a custom combobox, a generic node): not known to be a text field, but NOT known to be a press control
  // either. Unknown = no verdict: the old behaviour (click to focus, then type) applies, so a styled / custom input still works.
  return undefined
}

const NON_TEXT_TYPES = new Set([
  'button',
  'submit',
  'reset',
  'image',
  'checkbox',
  'radio',
  'file',
  'range',
  'color',
  'hidden',
])

const CREDENTIAL_AUTOCOMPLETE = new Set([
  'current-password',
  'new-password',
  'one-time-code',
])
const CREDENTIAL_TOKENS = new Set([
  'password',
  'passwd',
  'pwd',
  'passcode',
  'passphrase',
  'otp',
  'totp',
  '2fa',
  'mfa',
  'pin',
])
const PAYMENT_STRONG_TOKENS = new Set([
  'cardnumber',
  'ccnumber',
  'ccnum',
  'ccname',
  'cvv',
  'cvc',
  'cvn',
  'csc',
  'cvv2',
  'cvc2',
  'iban',
  'creditcard',
  'debitcard',
  'cardholder',
  'expiry',
  // Hosted fields (Braintree, Adyen, Stripe elements) are often named only "expiration" / "MM/YY", without the word card.
  'expiration',
])
const CARD_COMPANIONS = new Set([
  'number',
  'num',
  'no',
  'cvv',
  'cvc',
  'csc',
  'exp',
  'expiry',
  'expiration',
  'security',
  'holder',
  'name',
  'month',
  'year',
])
const CC_COMPANIONS = new Set([
  'number',
  'num',
  'exp',
  'expiry',
  'month',
  'year',
  'cvv',
  'cvc',
  'csc',
  'name',
  'type',
])

export interface FieldClassification {
  /** Secret the user must enter: password, one-time code, PIN. OTP fields are always also credential fields. */
  isCredentialField: boolean
  isPaymentField: boolean
  /** One-time / 2FA / verification code (autocomplete=one-time-code, otp/2fa/mfa tokens, "verification code"). */
  isOtpField: boolean
}

const OTP_TOKENS = new Set(['otp', 'totp', 'hotp', '2fa', 'mfa', 'tfa', 'authenticator'])
/** "code" alone is ambiguous (coupon/zip/promo); it only means OTP next to one of these. */
const CODE_OTP_COMPANIONS = new Set([
  'verification',
  'verify',
  'security',
  'auth',
  'authentication',
  'sms',
  'login',
  'confirmation',
  'confirm',
  'onetime',
  'one',
  'time',
  'passcode',
  'twostep',
  'token',
])

/**
 * Deterministic credential/payment field detection from page attributes (type, autocomplete, id/name/
 * placeholder/aria-label/label text). Whole-token matching so "Noise Cancellation" and an email "Cc" field
 * are not mistaken for card data. Only text-entry elements qualify: a "Forgot password?" link is not a
 * credential field. Errs towards flagging: false positives cost an approval, false negatives cost a leak.
 */
export function classifyField(info: Pick<
  RawElementInfo,
  | 'tag'
  | 'type'
  | 'autocomplete'
  | 'id'
  | 'name'
  | 'placeholder'
  | 'ariaLabel'
  | 'labelsText'
  | 'roleAttr'
  | 'isEditable'
>): FieldClassification {
  const isTextEntry =
    (info.tag === 'input' && !NON_TEXT_TYPES.has(info.type)) ||
    info.tag === 'textarea' ||
    info.isEditable ||
    info.roleAttr === 'textbox' ||
    info.roleAttr === 'combobox' ||
    info.roleAttr === 'spinbutton'
  const autocompleteTokens = info.autocomplete.split(/\s+/).filter(Boolean)
  const ccAutocomplete = autocompleteTokens.some((t) => t.startsWith('cc-'))
  const credAutocomplete = autocompleteTokens.some((t) =>
    CREDENTIAL_AUTOCOMPLETE.has(t),
  )
  const isPasswordType = info.tag === 'input' && info.type === 'password'

  const tokens = tokenize(
    info.id,
    info.name,
    info.placeholder,
    info.ariaLabel,
    info.labelsText,
  )
  const has = (set: Set<string>) => tokens.some((t) => set.has(t))
  const hasAny = (list: string[]) => list.some((t) => tokens.includes(t))

  let isOtpField = autocompleteTokens.includes('one-time-code')
  let isCredentialField = isPasswordType || credAutocomplete
  let isPaymentField = ccAutocomplete

  if (isTextEntry) {
    if (has(CREDENTIAL_TOKENS)) isCredentialField = true
    if (has(OTP_TOKENS)) isOtpField = true
    if (tokens.includes('code') && has(CODE_OTP_COMPANIONS)) isOtpField = true
    // A card "security code" is a CVV (payment), not an OTP.
    if (tokens.includes('security') && tokens.includes('code') && !has(OTP_TOKENS)) {
      isOtpField = autocompleteTokens.includes('one-time-code')
    }
    if (has(PAYMENT_STRONG_TOKENS)) isPaymentField = true
    if (tokens.includes('card') && has(CARD_COMPANIONS)) isPaymentField = true
    if (tokens.includes('cc') && has(CC_COMPANIONS)) isPaymentField = true
    if (tokens.includes('security') && tokens.includes('code')) {
      isPaymentField = true
    }
    if (hasAny(['exp']) && hasAny(['date', 'mm', 'yy', 'month', 'year'])) {
      isPaymentField = true
    }
    // "MM/YY", "MM / YY", "MM/AA", and "MM / YYYY" as a card expiry. A date-of-birth style "MM/DD/YYYY" is not one.
    if (tokens.includes('mm') && !tokens.includes('dd') && hasAny(['yy', 'aa', 'yyyy'])) isPaymentField = true
  }
  // OTP fields are always credential fields.
  if (isOtpField) isCredentialField = true
  return { isCredentialField, isPaymentField, isOtpField }
}

export function roleOfElement(info: Pick<RawElementInfo, 'tag' | 'type' | 'roleAttr'>): string {
  if (info.roleAttr) return info.roleAttr
  switch (info.tag) {
    case 'a':
      return 'link'
    case 'button':
      return 'button'
    case 'select':
      return 'combobox'
    case 'textarea':
      return 'textbox'
    case 'input':
      if (['button', 'submit', 'reset', 'image'].includes(info.type)) return 'button'
      if (info.type === 'checkbox') return 'checkbox'
      if (info.type === 'radio') return 'radio'
      return 'textbox'
    default:
      return info.tag || 'generic'
  }
}

export interface DescribeInput {
  session: ProtocolApi
  objectId: string
  backendNodeId: number
  ref: string
  role?: string
  name?: string
  frameId?: string
  documentId?: string
  /**
   * Where the content area of a frame starts in the main frame's viewport (FrameRegistry.contentOffset). Needed only for an element inside a
   * cross-origin iframe, whose own script cannot read its frame element (NG-1); without it such an element gets no rect rather than a wrong one.
   */
  frameOffset?: (frameId: string) => Promise<{ x: number; y: number } | undefined>
  /** R101 W-GAPS-A: where the code underneath says the element is an advertisement that the element's own document cannot say (policy/ads.ts). Optional: without it only the page-side scan counts. */
  adProbe?: AdProbe
}

/** What the page session can tell about a FRAME's advertisement status from outside it. */
export interface AdProbe {
  /** The scan of the iframe element holding `frameId`, read from its parent document (and up through nested frames): '' | 'slot' | 'label'; undefined when the frame has no owner element (the main frame) or it cannot be resolved. */
  frameOwner(frameId: string): Promise<AdPageSignal | undefined>
  /** The browser's own ad / tracker engine on a frame's address or a link (read-only). */
  listed(url: string, type: 'frame' | 'link'): boolean
}

/** The ad facts of one element: the page-side scan, the owning iframe's scan, and the address checks (policy/ads.ts). Never throws. */
async function adFactsFor(
  session: ProtocolApi,
  objectId: string,
  info: Pick<RawElementInfo, 'href' | 'frameUrl'>,
  frameId: string | undefined,
  probe: AdProbe | undefined,
): Promise<Pick<TargetFacts, 'isAd' | 'adReason'>> {
  let page: AdPageSignal = ''
  try {
    const scanned = await session.Runtime.callFunctionOn({ functionDeclaration: AD_SIGNAL_FN, objectId, returnByValue: true })
    const v = scanned.result?.value
    if (v === 'slot' || v === 'label' || v === 'sponsored') page = v
  } catch {
    /* no page scan: the address checks still run */
  }
  let owner: AdPageSignal | undefined
  if (frameId && probe) {
    try {
      owner = await probe.frameOwner(frameId)
    } catch {
      owner = undefined
    }
  }
  // the browser's engine is asked about a SUB-frame only (a frame that has an owner element), never about the page itself
  let listedFrame = false
  if (probe && owner !== undefined) {
    try {
      listedFrame = Boolean(info.frameUrl && /^https?:/i.test(info.frameUrl) && probe.listed(info.frameUrl, 'frame'))
    } catch {
      listedFrame = false
    }
  }
  const reason = adReasonOf({ page, owner: owner ?? '', isFrame: owner !== undefined, ...(info.frameUrl ? { frameUrl: info.frameUrl } : {}), ...(info.href ? { href: info.href } : {}), listedFrame })
  // an element on the page itself that is only a link to an address the engine lists is a link to an ad as well
  if (!reason && probe && info.href && /^https?:/i.test(info.href)) {
    try {
      if (probe.listed(info.href, 'link')) return { isAd: true, adReason: 'click_redirect' }
    } catch {
      /* no opinion */
    }
  }
  return reason ? { isAd: true, adReason: reason } : {}
}

const BREAK_METHOD: Record<BreakStyle, NonNullable<TargetFacts['breakMethod']>> = { text: 'insert_text', 'shift-enter': 'shift_enter' }

/**
 * How a line break goes into this element, for TargetFacts.breakMethod (policy locks chord breaks such as Shift+Enter, the one a chat box
 * may read as "send"). From V's editor registry (editors.ts): a <textarea> and ordinary rich-text boxes take the break as text
 * ('insert_text'), registry editors that need Shift+Enter (Slack, Notion, Slate, Lexical, Draft, ProseMirror, Quill, Docs ...) report
 * 'shift_enter'. A single-line <input> has no line break at all and anything that is not an editable region is not text entry, so both
 * stay undefined (= unknown / not applicable). One extra read-only page call, only for editable non-<input>/<textarea> elements.
 */
async function breakMethodFor(
  session: ProtocolApi,
  objectId: string,
  info: Pick<RawElementInfo, 'tag' | 'isEditable' | 'roleAttr'>,
): Promise<TargetFacts['breakMethod']> {
  if (info.tag === 'input') return undefined
  if (info.tag === 'textarea') return 'insert_text'
  if (!info.isEditable && info.roleAttr !== 'textbox') return undefined
  try {
    const probed = await session.Runtime.callFunctionOn({ functionDeclaration: EDITOR_FACTS_FN, objectId, returnByValue: true })
    const raw = probed.result?.value as RawEditorFacts | null | undefined
    if (!raw || typeof raw !== 'object' || !['input', 'textarea', 'contenteditable', 'other'].includes(raw.kind) || !Array.isArray(raw.attrs)) return undefined
    const editor = classifyEditor(raw)
    return editor ? BREAK_METHOD[editor.breaks] : undefined
  } catch {
    return undefined
  }
}

/**
 * The element's rect in the MAIN frame's viewport. The page script already added every same-origin frame offset; when it was cut short by a
 * cross-origin (or sandboxed) frame (info.cut) the rect it returned is relative to the wrong frame, so it is re-projected from the PARENT session
 * (NG-1: Stripe/PayPal checkout frames). A frame offset that cannot be resolved yields no rect, never a box in the wrong place.
 * `frameId` is the element's own frame; undefined means the main frame, which a cut walk can never be in.
 */
async function viewportRect(
  info: RawElementInfo,
  frameId: string | undefined,
  frameOffset: DescribeInput['frameOffset'],
): Promise<Rect | undefined> {
  if (!info.rect) return undefined
  if (!info.cut) return info.rect
  if (!info.localRect || !frameId || !frameOffset) return undefined
  try {
    const offset = await frameOffset(frameId)
    if (!offset) return undefined
    return { x: info.localRect.x + offset.x, y: info.localRect.y + offset.y, width: info.localRect.width, height: info.localRect.height }
  } catch {
    return undefined
  }
}

/** Builds TargetFacts for a live element identified by a Runtime objectId in `session`. */
export async function describeElement(input: DescribeInput): Promise<TargetFacts> {
  const result = await input.session.Runtime.callFunctionOn({
    functionDeclaration: ELEMENT_INFO_FN,
    objectId: input.objectId,
    returnByValue: true,
  })
  if (result.exceptionDetails) {
    throw new Error(
      result.exceptionDetails.exception?.description ??
        'Could not read element facts',
    )
  }
  const info = result.result?.value as RawElementInfo
  const cls = classifyField(info)
  const breakMethod = await breakMethodFor(input.session, input.objectId, info)
  const documentId = input.documentId
  const frameId =
    input.frameId ?? (documentId ? documentId.split(':')[0] : undefined)
  const rect = await viewportRect(info, input.frameId, input.frameOffset)
  const ad = await adFactsFor(input.session, input.objectId, info, frameId, input.adProbe)
  // R101 CARD21: the page shape of a checkout-step-like button (cdp/page-shape.ts); only a control whose own label asks for it pays the one page call
  const ownLabel = [input.name, info.ariaLabel, info.title, info.labelsText, info.tag === 'input' ? info.nearbyText?.split(' | ').find((p) => p) : ''].filter(Boolean).join(' ')
  const pageShape =
    SHAPE_HINT.test(ownLabel) && (info.tag === 'button' || info.tag === 'input' || info.tag === 'a' || info.roleAttr === 'button' || info.type === 'submit')
      ? await readPageShape(input.session, input.objectId)
      : undefined
  return {
    ref: input.ref,
    role: input.role ?? roleOfElement(info),
    name: input.name ?? (info.ariaLabel || info.labelsText || info.title || ''),
    tagName: info.tag,
    ...(info.tag === 'input' || info.tag === 'button'
      ? { inputType: info.type }
      : {}),
    ...(info.autocomplete ? { autocomplete: info.autocomplete } : {}),
    ...(info.searchDecl ? { declaredSearch: true } : {}),
    ...(info.formAction ? { formAction: info.formAction } : {}),
    ...(info.formMethod ? { formMethod: info.formMethod } : {}),
    ...(info.formSecret ? { formSecret: true } : {}),
    ...(info.formFileOnly ? { formFileOnly: true } : {}),
    ...(info.formLoneText ? { formLoneText: true } : {}),
    ...(info.formLoneValue !== undefined ? { formLoneValue: info.formLoneValue } : {}),
    ...(info.formFields ? { formFields: info.formFields } : {}),
    ...(info.fieldSet ? { fieldSet: info.fieldSet } : {}),
    ...(info.href ? { href: info.href } : {}),
    ...(info.downloadAttr ? { downloadAttr: true } : {}),
    ...(isTextEntryInfo(info, input.role) !== undefined ? { isTextEntry: isTextEntryInfo(info, input.role) as boolean } : {}),
    backendNodeId: input.backendNodeId,
    ...(frameId ? { frameId } : {}),
    ...(documentId ? { documentId } : {}),
    ...(info.frameUrl ? { frameUrl: info.frameUrl } : {}),
    ...(typeof info.frameOrigin === 'string' && info.frameOrigin ? { frameOrigin: info.frameOrigin } : {}), // P8 (policy hunt): policy/urls.ts prefers it; "null" = a foreign frame of unknown site
    ...ad,
    ...(pageShape ? { pageShape } : {}),
    ...cls,
    ...(breakMethod ? { breakMethod } : {}),
    ...(rect ? { rect } : {}),
    ...(info.nearbyText ? { nearbyText: info.nearbyText } : {}),
    ...((): Partial<TargetFacts> => {
      const attrs = stableAttrsOf(info)
      return attrs ? { attrs } : {}
    })(),
  }
}

/** Role and accessible name of the element as the accessibility tree reports them NOW. */
async function liveAxIdentity(
  session: ProtocolApi,
  backendNodeId: number,
): Promise<{ role: string; name: string } | undefined> {
  try {
    const result = await session.Accessibility.getPartialAXTree({
      backendNodeId,
      fetchRelatives: false,
    })
    const node = (result?.nodes as Array<{ role?: { value?: unknown }; name?: { value?: unknown }; ignored?: boolean }> | undefined)?.[0]
    if (!node || typeof node.role?.value !== 'string') return undefined
    return {
      role: node.role.value,
      name: typeof node.name?.value === 'string' ? node.name.value : '',
    }
  } catch {
    return undefined
  }
}

/**
 * TargetFacts for a resolved ref (the common path for act/upload/download). Everything is read from the live element at call
 * time: backendNodeId (as just re-resolved), documentId (the frame's current document), role and name (live accessibility tree),
 * and every DOM attribute. Nothing identity-related comes from the snapshot-time cache, so a page that swaps a button's label,
 * replaces the node, or rewrites a link between approval and click yields different facts and the digest check fires.
 */
export async function describeResolvedRef(
  resolved: ResolvedRef,
  ref: string,
  mainDocumentId?: string,
  frameOffset?: DescribeInput['frameOffset'],
  adProbe?: AdProbe,
): Promise<TargetFacts> {
  const node = await resolved.session.DOM.resolveNode({
    backendNodeId: resolved.backendNodeId,
    objectGroup: 'acira-facts',
  })
  const objectId = node.object?.objectId as string | undefined
  if (!objectId) throw new Error('Element not found in DOM. Take a new snapshot.')
  try {
    const live = await liveAxIdentity(resolved.session, resolved.backendNodeId)
    return await describeElement({
      session: resolved.session,
      objectId,
      backendNodeId: resolved.backendNodeId,
      ref,
      // Without a live AX answer, derive both from the element itself (describeElement does); never the cached entry.
      ...(live ? { role: live.role, name: live.name } : {}),
      frameId: resolved.entry.frameId,
      documentId: resolved.documentId ?? mainDocumentId,
      ...(frameOffset ? { frameOffset } : {}),
      ...(adProbe ? { adProbe } : {}),
    })
  } finally {
    void resolved.session.Runtime.releaseObjectGroup({
      objectGroup: 'acira-facts',
    }).catch(() => {})
  }
}

/** document.activeElement, descending through same-process iframes and open shadow roots. */
const ACTIVE_ELEMENT_EXPR = `(function(){
  var e=document.activeElement;
  for(var i=0;i<10&&e;i++){
    if(e.contentDocument&&e.contentDocument.activeElement&&e.contentDocument.activeElement!==e.contentDocument.body){e=e.contentDocument.activeElement;continue}
    if(e.shadowRoot&&e.shadowRoot.activeElement){e=e.shadowRoot.activeElement;continue}
    break;
  }
  return e;
})()`

/** Facts for whatever element currently has focus (used by `press` without a ref). Undefined when nothing meaningful is focused. */
export async function describeActiveElement(
  session: ProtocolApi,
  mainDocumentId?: string,
): Promise<TargetFacts | undefined> {
  const evaluated = await session.Runtime.evaluate({
    expression: ACTIVE_ELEMENT_EXPR,
    returnByValue: false,
    objectGroup: 'acira-facts',
  })
  const objectId = evaluated.result?.objectId as string | undefined
  if (!objectId || evaluated.result?.subtype === 'null') return undefined
  try {
    const node = await session.DOM.describeNode({ objectId })
    const backendNodeId = node.node?.backendNodeId as number
    const ax = await session.Accessibility.getPartialAXTree({
      objectId,
      fetchRelatives: false,
    }).catch(() => undefined)
    const axNode = ax?.nodes?.[0]
    const facts = await describeElement({
      session,
      objectId,
      backendNodeId,
      ref: '',
      role:
        typeof axNode?.role?.value === 'string' ? axNode.role.value : undefined,
      name:
        typeof axNode?.name?.value === 'string' ? axNode.name.value : undefined,
      documentId: mainDocumentId,
    })
    return facts.tagName === 'body' || facts.tagName === 'html' ? undefined : facts
  } finally {
    void session.Runtime.releaseObjectGroup({ objectGroup: 'acira-facts' }).catch(
      () => {},
    )
  }
}
