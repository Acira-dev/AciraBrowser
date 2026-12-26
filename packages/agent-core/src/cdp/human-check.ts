// Detection ported from BrowserOS (https://github.com/browseros-ai/BrowserOS) crates/neo-sdk/neo-captcha/src/detect.rs, AGPL-3.0-or-later; modified for Acira.
//
// DETECTION ONLY. BrowserOS' neo-captcha also extracts sitekeys/actions and hands them to solver providers; Acira never
// solves, bypasses or even interacts with a CAPTCHA. This module answers one question for the runtime: "is a human check
// in the way of this tab, and which kind?", so it can raise request_user_help('captcha') and let the person do it.
//
// Shape: a read-only page script gathers raw signals (DOM markers, vendor frame/script hosts, vendor globals, response
// fields, visible phrases); classifyHumanCheck() turns them into findings in Node, so the logic is unit-testable.

import type { TabId, ToolContext } from '../contracts'
import { pageSessionsFor, type PageSession } from './page-sessions'
import { OVERLAY_TEXT_JS } from './overlay-exclude'

export type HumanCheckKind =
  | 'recaptcha_v2'
  | 'recaptcha_v3'
  | 'hcaptcha'
  | 'turnstile'
  | 'arkose'
  | 'geetest'
  | 'aws_waf'
  | 'cloudflare_challenge'
  | 'image_captcha'
  | 'text_captcha'
  | 'unknown_human_check'

/** active: a person must act; widget_only: present but invisible/background (v3, invisible v2); passed: solved. */
export type HumanCheckState = 'active' | 'widget_only' | 'passed'

export interface HumanCheckFinding {
  kind: HumanCheckKind
  state: HumanCheckState
}

export interface HumanCheck {
  detected: boolean
  /** True when at least one finding is 'active': the page cannot be used until a human completes it. */
  blocking: boolean
  findings: HumanCheckFinding[]
  /** Short instruction for the runtime / model. Template text, never page text. */
  hint: string
}

/** What the page-side scan reports. */
export interface HumanCheckSignals {
  title: string
  /** Rendered text length of the page and the first chunk of it (lower-cased). */
  textLength: number
  textHead: string
  /** Vendor iframes: kind key + whether the frame is visible on screen (e.g. reCAPTCHA bframe popup). */
  frames: Array<{ vendor: 'recaptcha' | 'hcaptcha' | 'turnstile' | 'geetest' | 'aws' | 'arkose'; visible: boolean; invisible: boolean; path: string }>
  scriptVendors: Array<'recaptcha' | 'hcaptcha' | 'turnstile' | 'geetest' | 'aws' | 'arkose'>
  /** Wrapper elements. `visible` = rendered with a box; `invisibleAttr` = data-size="invisible". */
  /** `inline`: a visible box that is a field of a form on a page with real content (a comment or newsletter form), not in the way of reading it (REVIEW H1). */
  recaptchaDiv: { count: number; visible: number; invisible: number; inline?: number }
  hcaptchaDiv: { count: number; visible: number; invisible: number; inline?: number }
  turnstileDiv: { count: number; visible: number; inline?: number }
  geetestVisible: boolean
  awsVisible: boolean
  arkoseVisible: boolean
  /** Response fields the vendors add next to their widget; `filled` = a token is present. */
  responses: {
    recaptcha: { present: boolean; filled: boolean }
    hcaptcha: { present: boolean; filled: boolean }
    turnstile: { present: boolean; filled: boolean }
    geetest: { present: boolean; filled: boolean }
    aws: { present: boolean; filled: boolean }
  }
  globals: { recaptchaClients: number; turnstile: boolean; geetest: boolean; awsWaf: boolean; arkose: boolean; goku: boolean; cfChlOpt: boolean }
  recaptchaRenderKey: boolean
  recaptchaBadge: boolean
  cfChallengeScript: boolean
  captchaImages: number
  captchaInputs: number
}

const VENDOR_HOST = new RegExp(
  [
    '(^|\\.)google\\.com$', // only counted with a /recaptcha/ path
    '(^|\\.)recaptcha\\.net$',
    '(^|\\.)hcaptcha\\.com$',
    '(^|\\.)challenges\\.cloudflare\\.com$',
    '(^|\\.)geetest\\.com$',
    '(^|\\.)geevisit\\.com$',
    '(^|\\.)awswaf\\.com$',
    '(^|\\.)arkoselabs\\.(com|cn)$',
    '(^|\\.)funcaptcha\\.com$',
  ].join('|'),
)

/** Runs in the page (main world). Reads only; never touches vendor objects beyond typeof / array length. */
const SIGNALS_SCRIPT = `(function(){
${OVERLAY_TEXT_JS}
  var VENDOR=${JSON.stringify(VENDOR_HOST.source)};
  var vendorRe=new RegExp(VENDOR);
  function vendorOf(raw){
    try{
      var u=new URL(raw,location.href),h=u.hostname,p=u.pathname;
      if(!vendorRe.test(h))return null;
      if(/(^|\\.)google\\.com$/.test(h))return /^\\/recaptcha\\//.test(p)?'recaptcha':null;
      if(/recaptcha\\.net$/.test(h))return 'recaptcha';
      if(/hcaptcha\\.com$/.test(h))return 'hcaptcha';
      if(/challenges\\.cloudflare\\.com$/.test(h))return 'turnstile';
      if(/geetest\\.com$|geevisit\\.com$/.test(h))return 'geetest';
      if(/awswaf\\.com$/.test(h))return 'aws';
      return 'arkose';
    }catch(e){return null}
  }
  function visible(e,onScreen){
    if(!e||!e.isConnected)return false;
    for(var p=e;p;p=p.parentElement||(p.getRootNode&&p.getRootNode().host)){
      var s=getComputedStyle(p);
      if(s.display==='none'||s.visibility==='hidden'||s.visibility==='collapse'||s.opacity==='0')return false;
    }
    var r=e.getBoundingClientRect();
    if(!(r.width>0&&r.height>0))return false;
    if(onScreen)return r.bottom>0&&r.right>0&&r.top<innerHeight&&r.left<innerWidth;
    return true;
  }
  // HUNT2-BROWSE H1: a visible check box is IN THE WAY (a wall) when the page has hardly anything else (a check page), or it sits in a fixed / sticky layer or a dialog (a modal challenge). The same box in a
  // comment, newsletter or contact form under a long article is a form field: it matters only when that form is sent, and it must not hide the whole article from the person's task.
  var tinyPage=false;
  function inTheWay(e){
    if(tinyPage)return true;
    for(var p=e;p;p=p.parentElement||(p.getRootNode&&p.getRootNode().host)){
      var s=getComputedStyle(p);
      if(s.position==='fixed'||s.position==='sticky')return true;
      var role=p.getAttribute&&p.getAttribute('role');
      if(role==='dialog'||role==='alertdialog'||(p.getAttribute&&p.getAttribute('aria-modal')==='true')||(p.tagName==='DIALOG'&&p.open))return true;
    }
    return false;
  }
  function q(doc,sel){try{return Array.prototype.slice.call(doc.querySelectorAll(sel))}catch(e){return []}}
  var out={frames:[],scriptVendors:[],
    recaptchaDiv:{count:0,visible:0,invisible:0,inline:0},hcaptchaDiv:{count:0,visible:0,invisible:0,inline:0},turnstileDiv:{count:0,visible:0,inline:0},
    geetestVisible:false,awsVisible:false,arkoseVisible:false,
    responses:{recaptcha:{present:false,filled:false},hcaptcha:{present:false,filled:false},turnstile:{present:false,filled:false},geetest:{present:false,filled:false},aws:{present:false,filled:false}},
    recaptchaRenderKey:false,recaptchaBadge:false,cfChallengeScript:false,captchaImages:0,captchaInputs:0};
  function response(key,els){els.forEach(function(e){out.responses[key].present=true;if(String(e.value||'').trim())out.responses[key].filled=true})}
  function scan(doc,depth){
    q(doc,'.g-recaptcha[data-sitekey], .g-recaptcha').forEach(function(e){
      out.recaptchaDiv.count++;
      var inv=e.getAttribute('data-size')==='invisible';
      if(inv)out.recaptchaDiv.invisible++;else if(visible(e)){if(inTheWay(e))out.recaptchaDiv.visible++;else out.recaptchaDiv.inline++}
    });
    q(doc,'.h-captcha').forEach(function(e){
      out.hcaptchaDiv.count++;
      var inv=e.getAttribute('data-size')==='invisible';
      if(inv)out.hcaptchaDiv.invisible++;else if(visible(e)){if(inTheWay(e))out.hcaptchaDiv.visible++;else out.hcaptchaDiv.inline++}
    });
    q(doc,'.cf-turnstile').forEach(function(e){out.turnstileDiv.count++;if(visible(e)){if(inTheWay(e))out.turnstileDiv.visible++;else out.turnstileDiv.inline++}});
    if(q(doc,'[class*="geetest_"]').some(function(e){return visible(e)}))out.geetestVisible=true;
    if(q(doc,'awswaf-captcha, [id*="awswaf"], [class*="awswaf"]').some(function(e){return visible(e)}))out.awsVisible=true;
    if(q(doc,'[id*="funcaptcha"], [class*="funcaptcha"], [data-pkey]').some(function(e){return visible(e)}))out.arkoseVisible=true;
    response('recaptcha',q(doc,'textarea[name="g-recaptcha-response"]'));
    response('hcaptcha',q(doc,'textarea[name="h-captcha-response"], textarea[name="g-recaptcha-response"][data-hcaptcha-response]'));
    response('turnstile',q(doc,'input[name="cf-turnstile-response"]'));
    response('geetest',q(doc,'[name="geetest_validate"], [name="geetest_seccode"], [name="captcha_output"]'));
    response('aws',q(doc,'[name="aws-waf-token"], [name="captcha_voucher"]'));
    q(doc,'iframe').forEach(function(f){
      var v=vendorOf(f.getAttribute('src')||f.src||'');
      if(v)out.frames.push({vendor:v,invisible:/[?&]size=invisible/.test(f.getAttribute('src')||''),visible:visible(f,/\\/bframe(?:\\?|$)/.test(f.getAttribute('src')||''))&&(/\\/bframe(?:\\?|$)/.test(f.getAttribute('src')||'')||inTheWay(f)),path:(function(){try{return new URL(f.src,location.href).pathname}catch(e){return ''}})()});
    });
    q(doc,'script[src]').forEach(function(s){
      var v=vendorOf(s.getAttribute('src')||'');
      if(v&&out.scriptVendors.indexOf(v)<0)out.scriptVendors.push(v);
      try{
        var u=new URL(s.getAttribute('src'),location.href);
        if(/\\/recaptcha\\/(api|enterprise)\\.js$/.test(u.pathname)&&u.searchParams.get('render')&&u.searchParams.get('render')!=='explicit')out.recaptchaRenderKey=true;
        if(u.origin===location.origin&&/^\\/cdn-cgi\\/challenge-platform\\/h\\/[^/]+\\/orchestrate\\/(chl_page|jsch|managed|captcha)\\//.test(u.pathname))out.cfChallengeScript=true;
      }catch(e){}
    });
    if(q(doc,'.grecaptcha-badge').some(function(e){return visible(e)}))out.recaptchaBadge=true;
    // Home-grown image/text captchas: a captcha-ish image next to a captcha-ish input.
    q(doc,'img').forEach(function(i){
      var t=((i.getAttribute('src')||'')+' '+(i.getAttribute('alt')||'')+' '+(i.id||'')+' '+(i.className&&i.className.baseVal===undefined?i.className:'')).toLowerCase();
      if(t.indexOf('captcha')>=0&&visible(i))out.captchaImages++;
    });
    q(doc,'input').forEach(function(i){
      var t=((i.name||'')+' '+(i.id||'')+' '+(i.getAttribute('placeholder')||'')+' '+(i.getAttribute('aria-label')||'')).toLowerCase();
      if(t.indexOf('captcha')>=0&&i.type!=='hidden'&&visible(i))out.captchaInputs++;
    });
    if(depth<2){
      q(doc,'iframe').forEach(function(f){try{if(f.contentDocument)scan(f.contentDocument,depth+1)}catch(e){}});
    }
  }
  var text='';
  try{text=document.body?acText(document.body):''}catch(e){}
  tinyPage=text.length<900;
  scan(document,0);
  out.title=document.title||'';
  out.textLength=text.length;
  out.textHead=text.slice(0,3000).toLowerCase();
  var cfg=window.___grecaptcha_cfg&&window.___grecaptcha_cfg.clients;
  out.globals={recaptchaClients:cfg?Object.keys(cfg).length:0,turnstile:typeof window.turnstile!=='undefined',geetest:typeof window.initGeetest==='function',
    awsWaf:typeof window.AwsWafCaptcha!=='undefined',arkose:typeof window.ArkoseEnforcement!=='undefined',goku:typeof window.gokuProps!=='undefined',cfChlOpt:!!window._cf_chl_opt};
  return out;
})()`

// "Verify you are human" interstitials and similar, in a few languages. Matched against the rendered text head.
const HUMAN_PHRASES: RegExp[] = [
  /verify (that )?you are (a )?human/,
  /verify you'?re (a )?human/,
  /confirm (that )?you are (a )?human/,
  /are you (a )?(robot|human)/,
  /i'?m not a robot/,
  /not a robot/,
  /robot or human/, // Walmart / PerimeterX: "Robot or human? Activate and hold the button to confirm that you’re human"
  /activate and hold/,
  /confirm that you[’']?re (a )?human/,
  /unusual traffic/,
  /press (and|&) hold/,
  /checking (if the site connection is secure|your browser before)/,
  /complete the (security )?(check|challenge)/,
  /human verification/,
  /security check to (continue|proceed|access)/,
  /vérifiez que vous êtes (un )?humain/,
  /verifica que eres (un )?humano/,
  /bestätigen sie,? dass sie (ein )?mensch/,
  /confirme que você é humano/,
  /подтвердите,? что вы не робот/,
  /请(完成|进行)(安全)?验证|确认您是真人|我不是机器人/,
]
const TEXT_CAPTCHA_PHRASES: RegExp[] = [
  /(enter|type) the (characters|letters|text|code) (you see|shown|in the image|displayed)/,
  /type the (characters|text) you see/,
]
const CHALLENGE_TITLES: RegExp[] = [/^just a moment/, /^attention required/, /^checking your browser/, /^un instant/, /^one moment/, /^verify(ing)? you are human/]

const HINTS: Record<HumanCheckKind, string> = {
  recaptcha_v2: 'A reCAPTCHA checkbox/challenge is waiting for a person.',
  recaptcha_v3: 'Invisible reCAPTCHA v3 scoring is active in the background (nothing to click).',
  hcaptcha: 'An hCaptcha challenge is waiting for a person.',
  turnstile: 'A Cloudflare Turnstile check is waiting for a person.',
  arkose: 'An Arkose Labs / FunCaptcha challenge is waiting for a person.',
  geetest: 'A GeeTest challenge is waiting for a person.',
  aws_waf: 'An AWS WAF CAPTCHA is waiting for a person.',
  cloudflare_challenge: 'A Cloudflare "verify you are human" interstitial is blocking the page.',
  image_captcha: 'An image CAPTCHA is waiting for a person.',
  text_captcha: 'A text CAPTCHA is waiting for a person.',
  unknown_human_check: 'The page asks to verify you are human.',
}

/** REVIEW H1: a check that is loaded but not in the way (a box in a form under the page's content, a script that only watches): said as what it is, not as "waiting for a person". */
const WIDGET_HINT = 'A robot check is loaded on this page as part of a form or a background script. It does not stop you reading the page. Never try to solve it: if a form needs it, the person completes it.'

/** Pure classification of page signals (unit-tested). Order of findings: most specific vendor first. */
export function classifyHumanCheck(s: HumanCheckSignals): HumanCheck {
  const findings: HumanCheckFinding[] = []
  const add = (kind: HumanCheckKind, state: HumanCheckState): void => {
    if (!findings.some((f) => f.kind === kind)) findings.push({ kind, state })
  }
  const frame = (vendor: HumanCheckSignals['frames'][number]['vendor']) => s.frames.filter((f) => f.vendor === vendor)
  const state = (filled: boolean, active: boolean): HumanCheckState => (filled ? 'passed' : active ? 'active' : 'widget_only')

  // reCAPTCHA v2: a visible wrapper or visible vendor frame (anchor checkbox / bframe challenge) that is not the invisible flavour.
  // (v3's badge is also a visible vendor iframe, but its anchor URL carries size=invisible.)
  const rcFrames = frame('recaptcha')
  const rcVisibleFrame = rcFrames.some((f) => f.visible && !f.invisible)
  const rcV2Active = s.recaptchaDiv.visible > 0 || (rcVisibleFrame && s.recaptchaDiv.invisible === 0)
  if (rcV2Active || s.responses.recaptcha.filled) {
    add('recaptcha_v2', state(s.responses.recaptcha.filled, true))
  } else if (s.recaptchaDiv.invisible > 0 || (s.recaptchaDiv.inline ?? 0) > 0) {
    add('recaptcha_v2', 'widget_only')
  }
  if (!findings.some((f) => f.kind === 'recaptcha_v2') && (s.recaptchaRenderKey || s.recaptchaBadge || (s.scriptVendors.includes('recaptcha') && s.globals.recaptchaClients > 0))) {
    add('recaptcha_v3', 'widget_only')
  }

  const hcFrames = frame('hcaptcha')
  if (s.hcaptchaDiv.count > 0 || hcFrames.length > 0 || s.responses.hcaptcha.present) {
    const active = s.hcaptchaDiv.visible > 0 || hcFrames.some((f) => f.visible)
    add('hcaptcha', state(s.responses.hcaptcha.filled, active))
  }

  const tsFrames = frame('turnstile')
  if (s.turnstileDiv.count > 0 || tsFrames.length > 0 || s.responses.turnstile.present || s.globals.turnstile) {
    const active = s.turnstileDiv.visible > 0 || tsFrames.some((f) => f.visible)
    add('turnstile', state(s.responses.turnstile.filled, active))
  }

  if (s.arkoseVisible || frame('arkose').some((f) => f.visible)) add('arkose', 'active')
  else if (s.globals.arkose || frame('arkose').length > 0) add('arkose', 'widget_only')

  if (s.geetestVisible || frame('geetest').some((f) => f.visible)) add('geetest', state(s.responses.geetest.filled, true))
  else if (s.globals.geetest || frame('geetest').length > 0 || s.scriptVendors.includes('geetest')) add('geetest', 'widget_only')

  if (s.awsVisible || frame('aws').some((f) => f.visible)) add('aws_waf', state(s.responses.aws.filled, true))
  else if (s.globals.goku || s.globals.awsWaf || frame('aws').length > 0) add('aws_waf', 'widget_only')

  // Home-grown image/text captchas.
  if (s.captchaImages > 0 && s.captchaInputs > 0) add('image_captcha', 'active')
  else if (s.captchaInputs > 0 && TEXT_CAPTCHA_PHRASES.some((re) => re.test(s.textHead))) add('text_captcha', 'active')

  // Cloudflare-style full-page interstitial.
  const title = s.title.trim().toLowerCase()
  const challengeTitle = CHALLENGE_TITLES.some((re) => re.test(title))
  const humanPhrase = HUMAN_PHRASES.some((re) => re.test(s.textHead))
  const tinyPage = s.textLength < 900
  const blockingVendor = findings.some((f) => f.state === 'active')
  if ((s.cfChallengeScript || (s.globals.cfChlOpt && (challengeTitle || humanPhrase))) && !findings.some((f) => f.kind === 'cloudflare_challenge')) {
    add('cloudflare_challenge', 'active')
  } else if (challengeTitle && (humanPhrase || tinyPage) && !blockingVendor) {
    add('cloudflare_challenge', 'active')
  }

  // Unknown "verify you are human" wording with no recognised vendor: only trust it on short pages or when it is in
  // the first screenful, so an article that merely mentions CAPTCHAs does not trip it.
  if (findings.length === 0 && humanPhrase && (tinyPage || HUMAN_PHRASES.some((re) => re.test(s.textHead.slice(0, 600))))) {
    add('unknown_human_check', 'active')
  }

  const blocking = findings.some((f) => f.state === 'active')
  const active = findings.filter((f) => f.state === 'active')
  const hint = findings.length === 0
    ? ''
    : blocking
      ? `${active.map((f) => HINTS[f.kind]).join(' ')} Do not try to solve or bypass it: hand the tab to the user and wait.`
      : `${findings.map((f) => (f.state === 'widget_only' && f.kind !== 'recaptcha_v3' ? WIDGET_HINT : HINTS[f.kind])).filter((h, i, all) => all.indexOf(h) === i).join(' ')}`
  return { detected: findings.length > 0, blocking, findings, hint }
}

const NONE: HumanCheck = { detected: false, blocking: false, findings: [], hint: '' }

/** Scan an already-acquired page. Never throws: a page that cannot be scanned reads as "nothing detected". */
export async function detectHumanCheckOnPage(page: PageSession): Promise<HumanCheck> {
  try {
    const { session } = await page.getSession()
    const result = await session.Runtime.evaluate({
      expression: SIGNALS_SCRIPT,
      returnByValue: true,
    })
    if (result.exceptionDetails || !result.result?.value) return NONE
    return classifyHumanCheck(result.result.value as HumanCheckSignals)
  } catch {
    return NONE
  }
}

/** Is a CAPTCHA / human check in the way of this tab? Read-only; never solves or interacts. */
export async function detectHumanCheck(ctx: ToolContext, tabId: TabId): Promise<HumanCheck> {
  const page = await pageSessionsFor(ctx.host).get(tabId)
  return detectHumanCheckOnPage(page)
}

/** The page script, exported for tests/tools that evaluate it themselves. */
export const HUMAN_CHECK_SIGNALS_SCRIPT = SIGNALS_SCRIPT
