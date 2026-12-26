// SPDX-License-Identifier: AGPL-3.0-only
// Login-wall detection: is the tab showing a sign-in / sign-up / two-factor prompt that only the user can complete? The
// runtime uses it to raise request_user_help('login' | 'two_factor') and hand the tab over (the agent never types
// passwords or one-time codes). A read-only page script collects visible inputs and labels; classifyLoginWall()
// decides in Node so it is unit-testable, reusing the field classifier that backs TargetFacts.

import type { TabId, ToolContext } from '../contracts'
import { pageSessionsFor, type PageSession } from './page-sessions'
import { classifyField, type RawElementInfo } from './target-facts'
import { OVERLAY_TEXT_JS } from './overlay-exclude'

export type LoginWallKind = 'login' | 'two_factor' | 'signup' | 'none'

export interface LoginWall {
  detected: boolean
  kind: LoginWallKind
  passwordFields: number
  otpField: boolean
  /** WS1: which input fact decided a two-step check (or why a code box was not enough). A fixed code, never page text. */
  rule?: string
  /** Origin the credentials would be sent to (action of the form holding the password field), when known. */
  formActionOrigin?: string
  /** Template text for the runtime/model; never page text. */
  hint: string
}

type FieldAttrs = Pick<
  RawElementInfo,
  'tag' | 'type' | 'autocomplete' | 'id' | 'name' | 'placeholder' | 'ariaLabel' | 'labelsText' | 'roleAttr' | 'isEditable'
> & {
  /** WS1: the inputmode attribute and the maxlength (0 / absent = none): the shape of a code box. */
  inputMode?: string
  maxLength?: number
}

export interface LoginWallSignals {
  pathname: string
  title: string
  /** Visible inputs (first 25) with the attributes the field classifier needs. */
  inputs: FieldAttrs[]
  /** Lower-cased visible headings/legends/button texts joined with " | ". */
  labels: string
  /** Lower-cased head of the rendered text. */
  textHead: string
  formActionOrigin?: string
}

const SIGNALS_SCRIPT = `(function(){
${OVERLAY_TEXT_JS}
  function visible(e){
    if(!e||!e.isConnected)return false;
    for(var p=e;p;p=p.parentElement||(p.getRootNode&&p.getRootNode().host)){
      var s=getComputedStyle(p);
      if(s.display==='none'||s.visibility==='hidden'||s.visibility==='collapse'||s.opacity==='0')return false;
    }
    var r=e.getBoundingClientRect();
    return r.width>0&&r.height>0;
  }
  function q(doc,sel){try{return Array.prototype.slice.call(doc.querySelectorAll(sel))}catch(e){return []}}
  var out={pathname:location.pathname,title:document.title||'',inputs:[],labels:'',textHead:''};
  var labels=[];
  function attr(el,n){return (el.getAttribute&&el.getAttribute(n))||''}
  function scan(doc,depth){
    q(doc,'input, textarea, [contenteditable="true"], [role="textbox"]').forEach(function(el){
      if(out.inputs.length>=25)return;
      var type=(attr(el,'type')||(typeof el.type==='string'?el.type:'')).toLowerCase();
      if(type==='hidden'||!visible(el))return;
      var lab='';
      try{if(el.labels&&el.labels.length)lab=Array.prototype.map.call(el.labels,function(l){return l.innerText||l.textContent||''}).join(' ')}catch(e){}
      out.inputs.push({tag:(el.tagName||'').toLowerCase(),type:type,autocomplete:attr(el,'autocomplete').toLowerCase(),id:attr(el,'id'),name:attr(el,'name'),
        placeholder:attr(el,'placeholder'),ariaLabel:attr(el,'aria-label'),labelsText:lab.replace(/\\s+/g,' ').trim().slice(0,120),roleAttr:attr(el,'role'),isEditable:!!el.isContentEditable,
        inputMode:attr(el,'inputmode').toLowerCase(),maxLength:(typeof el.maxLength==='number'&&el.maxLength>0&&el.maxLength<100000)?el.maxLength:0});
      if(type==='password'&&!out.formActionOrigin){
        try{
          var form=el.form||el.closest('form');
          if(form){var fa=form.getAttribute('action');var u=new URL((fa===null||fa==='')?doc.URL:fa,doc.baseURI);out.formActionOrigin=u.origin==='null'?u.protocol:u.origin}
        }catch(e){}
      }
    });
    q(doc,'h1, h2, h3, legend, button, input[type="submit"], input[type="button"], a[role="button"], [role="button"], label').forEach(function(el){
      if(labels.length>=40||!visible(el))return;
      var t=((el.tagName==='INPUT'?el.value:(el.innerText||el.textContent))||'').replace(/\\s+/g,' ').trim();
      if(t&&t.length<=80)labels.push(t.toLowerCase());
    });
    if(depth<2)q(doc,'iframe').forEach(function(f){try{if(f.contentDocument)scan(f.contentDocument,depth+1)}catch(e){}});
  }
  scan(document,0);
  out.labels=labels.join(' | ');
  var text='';
  try{text=document.body?acText(document.body):''}catch(e){}
  out.textHead=text.slice(0,1500).toLowerCase();
  return out;
})()`

const LOGIN_PHRASES: RegExp[] = [
  /\b(sign|log)[ -]?in\b/,
  /\blogin\b/,
  /\bsign in with\b/,
  /\bcontinue with (google|apple|facebook|microsoft|github)\b/,
  /\bse connecter\b|\bconnexion\b|\bidentifiez-vous\b/,
  /\biniciar sesi[oó]n\b|\bacceder\b|\bacceso\b/,
  /\banmelden\b|\beinloggen\b|\banmeldung\b/,
  /\baccedi\b|\bentra\b/,
  /\bentrar\b|\bfazer login\b/,
  /تسجيل الدخول|دخول/,
  /登录|登入|登錄/,
  /ログイン/,
  /войти|вход/,
  /로그인/,
]
const SIGNUP_PHRASES: RegExp[] = [
  /\b(create|make) (an |your |a new )?account\b/,
  /\bsign[ -]?up\b|\bregister\b|\bjoin (now|us|for free)\b/,
  /\bcr[ée]er (un |votre )?compte\b|\bs'inscrire\b|\binscription\b/,
  /\bcrear (una |tu )?cuenta\b|\breg[ií]strate\b|\bregistrarse\b/,
  /\bkonto erstellen\b|\bregistrieren\b/,
  /注册|註冊/,
]
const CHANGE_PASSWORD_PHRASES: RegExp[] = [
  /\b(change|update|reset|set|choose|create) (your |a |new )?(new )?password\b/,
  /\bnew password\b|\bconfirm password\b|\bcurrent password\b/,
  /\bmot de passe (actuel|nouveau)\b|\bcambiar contraseña\b|\bpasswort (ändern|zurücksetzen)\b/,
]
const TWO_FACTOR_PHRASES: RegExp[] = [
  /\b(verification|security|authentication|confirmation|login) code\b/,
  /\btwo[- ]?(factor|step)\b|\b2[- ]?step\b|\b2fa\b|\bmfa\b/,
  /\bauthenticator app\b|\bone[- ]time (code|passcode|password)\b/,
  /\bcode (de )?(v[ée]rification|s[ée]curit[ée])\b|\bc[oó]digo de verificaci[oó]n\b|\bbest[äa]tigungscode\b/,
  /验证码|驗證碼|認証コード/,
]
const LOGIN_PATH = /(^|\/)(log-?in|sign-?in|signin|sso|auth(entication)?|session|connexion|anmelden|iniciar-?sesion|accounts?\/login)(\/|$|\?|\.)/i

const HINTS: Record<Exclude<LoginWallKind, 'none'>, string> = {
  login: 'This page is asking the user to sign in. The agent never types passwords: hand the tab to the user to log in, then continue.',
  two_factor: 'This page is asking for a verification / two-factor code. The agent never enters one-time codes: hand the tab to the user, then continue.',
  signup: 'This page is asking to create an account. The agent does not create accounts or choose passwords: hand the tab to the user.',
}

const NONE: LoginWall = { detected: false, kind: 'none', passwordFields: 0, otpField: false, hint: '' }

const TEXT_TYPES = /^(text|tel|number|email|url|search|password|)$/
/** A box the person types text into (not a checkbox, radio, button, file or colour input). */
function isTextEntry(i: FieldAttrs): boolean {
  return i.isEditable || i.tag === 'textarea' || i.roleAttr === 'textbox' || (i.tag === 'input' && TEXT_TYPES.test(i.type)) || (i.tag !== 'input' && i.type === '')
}
function attrText(i: FieldAttrs): string {
  return `${i.name} ${i.id} ${i.placeholder} ${i.ariaLabel} ${i.labelsText}`.toLowerCase()
}
/** A numeric box of code length (inputmode numeric / tel / number, at most 8 characters) whose name, id or label is that of a code. Not a zip, promo or gift code. */
function isNumericCodeShape(i: FieldAttrs): boolean {
  const numeric = i.inputMode === 'numeric' || i.inputMode === 'decimal' || i.type === 'tel' || i.type === 'number'
  if (!numeric || !(typeof i.maxLength === 'number' && i.maxLength >= 4 && i.maxLength <= 8)) return false
  const a = attrText(i)
  return /\b(otp|pin|passcode|token|verif\w*|code|digits?)\b/.test(a) && !/\b(zip|postal|post ?code|promo\w*|coupon|voucher|gift|discount|area|country|referral|invite)\b/.test(a)
}
/** A bare numeric or code-named box with no code-length attribute: only a code box when the page's own words support it. */
function isWeakCodeBox(i: FieldAttrs): boolean {
  if (typeof i.maxLength === 'number' && i.maxLength > 12) return false
  const a = attrText(i)
  if (/\b(zip|postal|promo\w*|coupon|voucher|gift|discount|referral|invite|search|query|subject)\b/.test(a)) return false
  return i.type === 'tel' || i.type === 'number' || i.inputMode === 'numeric' || /\b(pin|code|token|digits?|passcode|otp)\b/.test(a)
}

/** Test mode only (ACIRA_QA_RUN=1): what decided a two-step hand-over: the rule, the box attributes, and at most 80 masked characters of the page head. Never page text beyond that, never digits or addresses. */
function qaLogWall(s: LoginWallSignals, r: LoginWall): void {
  if (process.env.ACIRA_QA_RUN !== '1' || !(r.kind === 'two_factor' || r.rule)) return
  const mask = (t: string) => t.replace(/\S+@\S+/g, '<address>').replace(/\d/g, '#').slice(0, 80)
  const attrs = s.inputs.slice(0, 6).map((i) => `${i.tag}/${i.type || '-'} ac=${i.autocomplete || '-'} im=${i.inputMode || '-'} ml=${i.maxLength ?? 0} name=${mask(i.name).slice(0, 24)} id=${mask(i.id).slice(0, 24)} label=${mask(i.ariaLabel || i.labelsText).slice(0, 24)}`)
  console.log(`[acira-loginwall] kind=${r.kind} rule=${r.rule ?? '-'} inputs=${s.inputs.length} [${attrs.join(' ; ')}] head="${mask(s.textHead)}"`)
}

/** Pure classification of page signals (unit-tested). */
export function classifyLoginWall(s: LoginWallSignals): LoginWall {
  const classified = s.inputs.map((input) => ({ input, cls: classifyField(input) }))
  const passwordInputs = classified.filter(({ input }) => input.type === 'password')
  const otpField = classified.some(({ cls, input }) => cls.isOtpField && input.type !== 'password')
  const passwordFields = passwordInputs.length

  const haystack = `${s.title.toLowerCase()} | ${s.labels}`
  const loginLex = LOGIN_PHRASES.some((re) => re.test(haystack)) || LOGIN_PATH.test(s.pathname)
  const signupLex = SIGNUP_PHRASES.some((re) => re.test(haystack))
  const changePassword = CHANGE_PASSWORD_PHRASES.some((re) => re.test(`${haystack} | ${s.textHead.slice(0, 400)}`))
  const twoFactorLex = TWO_FACTOR_PHRASES.some((re) => re.test(`${haystack} | ${s.textHead}`))
  const userLike = classified.some(({ input }) => {
    if (input.type === 'password' || input.type === 'search') return false
    const attrs = `${input.autocomplete} ${input.name} ${input.id} ${input.placeholder} ${input.ariaLabel} ${input.labelsText}`.toLowerCase()
    return input.type === 'email' || /\b(username|user|email|e-mail|login|identifier|account|phone)\b/.test(attrs) || input.autocomplete.includes('username')
  })

  let kind: LoginWallKind = 'none'
  let rule = ''
  if (passwordFields === 0) {
    // WS1: a two-step check is a fact about the FORM: a visible one-time-code box (or a group of one-digit boxes) and nothing else the person could type into on the page. Words anywhere on the
    // page (a mail subject "your login code", a help article) never decide it; they only support a box whose attributes alone are ambiguous (a bare numeric box named pin / code).
    const textInputs = s.inputs.filter(isTextEntry)
    const strong = textInputs.filter((input) => classifyField(input).isOtpField || input.autocomplete.includes('one-time-code') || isNumericCodeShape(input))
    const digitGroup = textInputs.filter((input) => input.maxLength === 1 && /^(text|tel|number|)$/.test(input.type))
    const codeBoxes = new Set<FieldAttrs>(strong)
    if (digitGroup.length >= 4) digitGroup.forEach((i) => codeBoxes.add(i))
    let confirmedBy = codeBoxes.size > 0 ? (digitGroup.length >= 4 && strong.length === 0 ? 'digit_group' : 'code_input') : ''
    if (codeBoxes.size === 0 && twoFactorLex && textInputs.length === 1 && isWeakCodeBox(textInputs[0]!)) {
      codeBoxes.add(textInputs[0]!)
      confirmedBy = 'weak_input_with_text'
    }
    const others = textInputs.filter((i) => !codeBoxes.has(i))
    if (codeBoxes.size > 0 && others.length === 0) {
      kind = 'two_factor'
      rule = confirmedBy
    } else if (codeBoxes.size > 0) rule = 'not_main_content'
  } else if (passwordFields >= 2 && signupLex) {
    kind = 'signup' // password + confirm under "create account" wording (even with an "already have an account? Sign in" link)
  } else if (signupLex && !loginLex) {
    kind = 'signup'
  } else if (changePassword && !loginLex) {
    kind = 'none' // "change/reset password" settings forms are not a wall
  } else if (passwordFields >= 2 && !loginLex) {
    kind = 'signup' // a password + confirmation pair with no other signal
  } else if (loginLex || userLike || otpField) {
    kind = 'login'
  }

  if (kind === 'none') return { ...NONE, passwordFields, otpField, ...(rule ? { rule } : {}) }
  return {
    detected: true,
    kind,
    passwordFields,
    otpField,
    ...(s.formActionOrigin ? { formActionOrigin: s.formActionOrigin } : {}),
    ...(rule ? { rule } : {}),
    hint: HINTS[kind],
  }
}

/** classifyLoginWall plus the QA log line (the pure function stays free of side effects). */
export function classifyLoginWallLogged(s: LoginWallSignals): LoginWall {
  const r = classifyLoginWall(s)
  try { qaLogWall(s, r) } catch { /* a log line is never a failure */ }
  return r
}

/** Scan an already-acquired page. Never throws. */
export async function detectLoginWallOnPage(page: PageSession): Promise<LoginWall> {
  try {
    const { session } = await page.getSession()
    const result = await session.Runtime.evaluate({
      expression: SIGNALS_SCRIPT,
      returnByValue: true,
    })
    if (result.exceptionDetails || !result.result?.value) return NONE
    return classifyLoginWallLogged(result.result.value as LoginWallSignals)
  } catch {
    return NONE
  }
}

/** Is a login / sign-up / two-factor prompt in the way of this tab? Read-only. */
export async function detectLoginWall(ctx: ToolContext, tabId: TabId): Promise<LoginWall> {
  const page = await pageSessionsFor(ctx.host).get(tabId)
  return detectLoginWallOnPage(page)
}

export const LOGIN_WALL_SIGNALS_SCRIPT = SIGNALS_SCRIPT
