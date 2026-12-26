// SPDX-License-Identifier: AGPL-3.0-only
// R101 P2 (page-side audit B2): LEGAL ASSENT. Agreeing to terms, adopting a signature, creating an account and starting a paid or auto-renewing plan commit the person
// to something, and until now every one of them was a plain click in every posture. The class `legal_assent` is a locked Ask (no task Allow, no "Act freely", no site
// Allow lowers it) unless the person's OWN request asked for exactly that kind of thing on the site they named.
//
// Deterministic: the control's own label (never model text, never page prose), the form action path, the page's host (known e-signature services) and, for a plan,
// a recurring-price phrase next to the control. A cookie banner's bare "I agree" is not a contract (see COOKIE_ONLY). Pure functions; classify.ts and evaluator.ts call them.

import type { TargetFacts } from '../contracts'
import { LEXICONS as L } from './lexicons.generated'
import { compileEntries, type Identity, identityFromTokens, identityOf, matchEntries, urlPathTokens } from './tokens'
import { parseUrl, registrableDomain } from './urls'

export type AssentKind = 'terms' | 'esign' | 'account' | 'subscription'

export interface AssentMatch {
  kind: AssentKind
  word: string
}

const KINDS: Readonly<Record<AssentKind, ReturnType<typeof compileEntries>>> = {
  terms: compileEntries(L.legal_assent.kinds.terms),
  esign: compileEntries(L.legal_assent.kinds.esign),
  account: compileEntries(L.legal_assent.kinds.account),
  subscription: compileEntries(L.legal_assent.kinds.subscription),
}
const KIND_ORDER: readonly AssentKind[] = ['esign', 'subscription', 'account', 'terms']
const COOKIE = compileEntries(L.legal_assent.cookie_context)
const CONTRACT = compileEntries(L.legal_assent.contract_context)

/** A label that says no ("I do not agree", "Decline", "No thanks, cancel") is the opposite of assent. */
// ('he' is the Russian "не" after the look-alike fold of tokens.ts)
const NEGATORS = new Set(['not', 'no', 'dont', 'don', 'decline', 'reject', 'cancel', 'refuse', 'deny', 'disagree', 'pas', 'non', 'nao', 'nicht', 'kein', 'keine', 'ne', 'he', 'hayir', 'degilim'])
const NEGATED_SUBSTRING = /不同意|不接受|拒绝|拒絕|不要|同意しない|同意しません|拒否|동의하지|비동의|거부|मना|رفض|لا اوافق|لا أوافق/

/** E-signature services: on their pages a bare "Finish" / "Sign" / "Continue" is the signature. */
const ESIGN_SITES = new Set(['docusign.net', 'docusign.com', 'adobesign.com', 'echosign.com', 'hellosign.com', 'dropboxsign.com', 'pandadoc.com', 'signnow.com', 'eversign.com', 'signwell.com', 'zohosign.com', 'yousign.com', 'skribble.com', 'docusign.eu'])
const ESIGN_GENERIC = new Set(['finish', 'sign', 'done', 'continue', 'next', 'submit', 'confirm', 'complete', 'start', 'adopt', 'accept', 'agree', 'signer', 'firmar', 'unterschreiben', 'firma', 'assinar'])

/** The form's own action path says it creates an account. */
const ACCOUNT_FORM_TOKENS = new Set(['signup', 'register', 'registration', 'createaccount', 'newaccount', 'inscription', 'registrarse', 'registrieren', 'cadastro', 'registro'])
const GENERIC_SUBMIT = new Set(['continue', 'next', 'submit', 'go', 'send', 'join', 'start', 'create', 'confirm', 'done', 'ok', 'continuer', 'suivant', 'continuar', 'siguiente', 'weiter', 'avanti', 'proximo', 'продолжить', 'devam', 'जारी'])

/** A price that comes back: "$9.99 / month", "billed annually", "auto-renews", "then $12/mo". Page text next to the control; it can only RAISE a label. */
const RECURRING = /\bper (?:month|year|week|quarter|mo|yr)\b|\/\s?(?:mo|month|yr|year|wk|week)\b|\bbilled (?:monthly|annually|yearly|weekly|quarterly|every)\b|\bauto[- ]?renew\w*\b|\brenews? (?:automatically|every|monthly|annually|yearly|on)\b|\bmonthly (?:plan|subscription|billing|fee)\b|\bthen [$€£]\s?\d|\bcancel anytime\b|\bpar (?:mois|an)\b|\bpor (?:mes|a[nñ]o)\b|\bpro (?:monat|jahr)\b|\b(?:monatlich|j[äa]hrlich|mensuel(?:le)?|mensual|annuel(?:le)?)\b|\bao (?:m[eê]s|ano)\b|\bal (?:mese|anno)\b|شهري|每月|每年|月額|年額|每月|매월|в месяц|айлıк|प्रति माह/i
const PLAN_CONTEXT = /\b(?:trial|plan|premium|pro|plus|subscription|membership|billed|renew\w*|essai|abonnement|prueba|suscripci[oó]n|testversion|abo|assinatura|abbonamento)\b|订阅|訂閱|会员|会員|プラン|구독|подписк|abone|سداد|اشتراك/i

export function hasRecurringPrice(text: string | undefined): boolean {
  return Boolean(text) && RECURRING.test((text as string).slice(0, 600))
}

function negated(id: Identity): boolean {
  return id.tokens.some((t) => NEGATORS.has(t)) || NEGATED_SUBSTRING.test(id.text)
}

export interface AssentContext {
  /** The control's nearby page text (page-derived: only ever used to RAISE a label or to keep a bare cookie "agree" out). */
  nearby?: string
  /** Path words of the form action the control submits. */
  form?: Identity
  /** The page (or frame) address. */
  pageUrl?: string
  /** Does this control submit a form? */
  submit?: boolean
  /** R101 CARD6: the element is a real control (a <button>, an <input>, a form submit), not a clickable region of a page (a div / span / row with a role). */
  realControl?: boolean
}

/**
 * R101 CARD6 (real Gmail: opening a message whose subject was "Your Notion signup code - Sign up for Notion You can sign up by ..." was asked as "Create an account"): the action words of an ACCOUNT or a PLAN
 * ("sign up", "subscribe", "start a trial") name a control by its label, which is a few words long. A region of a page that is not a real control (a message row, a card, a list item) carries its whole TEXT as its
 * name, so a long one is prose that merely contains the words. Terms and signatures are phrases of consent that may sit in a sentence and are not capped; a real <button> / <input> / submit is never capped.
 */
const ACTION_LABEL_MAX_TOKENS = 8

/**
 * Which kind of assent this control is, or undefined. Order: e-signature, plan, account, terms.
 * `label` is the control's own accessible name; a bare "I agree" next to a cookie notice (and no contract word) is not assent.
 */
export function assentOf(label: Identity, ctx: AssentContext = {}): AssentMatch | undefined {
  if (label.tokens.length > 0 && !negated(label)) {
    for (const kind of KIND_ORDER) {
      const word = matchEntries(label, KINDS[kind])
      if (!word) continue
      if (kind === 'terms' && cookieOnly(label, ctx)) continue
      if ((kind === 'account' || kind === 'subscription') && ctx.realControl !== true && label.tokens.length > ACTION_LABEL_MAX_TOKENS) continue
      return { kind, word }
    }
  }
  if (negated(label)) return undefined
  // a bare finishing word on an e-signature service
  const host = parseUrl(ctx.pageUrl)?.hostname
  if (host && ESIGN_SITES.has(registrableDomain(host)) && label.tokens.length > 0 && label.tokens.length <= 3 && label.tokens.some((t) => ESIGN_GENERIC.has(t))) return { kind: 'esign', word: 'esign_site' }
  // a generic submit ("Continue", "Next") of a form that posts to /signup, /register
  if (ctx.submit && ctx.form && (label.tokens.length === 0 || (label.tokens.length <= 3 && label.tokens.some((t) => GENERIC_SUBMIT.has(t))))) {
    if (ctx.form.tokens.some((t) => ACCOUNT_FORM_TOKENS.has(t)) || hasPair(ctx.form.tokens, 'sign', 'up') || hasPair(ctx.form.tokens, 'create', 'account')) return { kind: 'account', word: 'form_action' }
  }
  // a plan: the label is a subscribe / join / continue control and the page shows a price that renews
  if (ctx.nearby && RECURRING.test(ctx.nearby) && PLAN_CONTEXT.test(ctx.nearby) && label.tokens.length > 0 && label.tokens.length <= 4) {
    if (label.tokens.some((t) => SUBSCRIBE_LABELS.has(t) || GENERIC_SUBMIT.has(t))) return { kind: 'subscription', word: 'recurring_price' }
  }
  return undefined
}

const SUBSCRIBE_LABELS = new Set(['subscribe', 'upgrade', 'join', 'start', 'select', 'choose', 'activate', 'abonner', 'suscribirse', 'abonnieren', 'assinar', 'abbonati', 'try', 'get'])

function hasPair(tokens: string[], a: string, b: string): boolean {
  for (let i = 0; i + 1 < tokens.length; i++) if (tokens[i] === a && tokens[i + 1] === b) return true
  return false
}

/** "I agree" / "Agree" next to a cookie notice and no contract word: a cookie banner, not a contract. */
function cookieOnly(label: Identity, ctx: AssentContext): boolean {
  if (!ctx.nearby) return false
  if (label.tokens.length > 4) return false
  // a label that names the thing it agrees to (terms, conditions, agreement) is not bare
  if (label.tokens.some((t) => TERM_NOUNS.has(t))) return false
  const near = identityOf(ctx.nearby.slice(0, 500))
  return matchEntries(near, COOKIE) !== undefined && matchEntries(near, CONTRACT) === undefined
}
const TERM_NOUNS = new Set(['terms', 'conditions', 'agreement', 'contract', 'tos', 'termes', 'conditions', 'terminos', 'bedingungen', 'agb', 'termos', 'termini', 'условия'])

export function assentFormIdentity(formAction: string | undefined): Identity {
  return identityFromTokens(urlPathTokens(formAction))
}

export function assentLabelOf(t: TargetFacts | undefined): Identity {
  return identityOf(t?.name)
}

// ---------------------------------------------------------------------------------------------------------
// The person's own words
// ---------------------------------------------------------------------------------------------------------
const REQUEST: Record<AssentKind, RegExp> = {
  account: new RegExp(
    [
      String.raw`\b(?:sign me up|sign up|signup|register|create (?:me )?(?:a |an |my |the |new )*account|open (?:me )?an account|make (?:me )?an account|set up (?:an |my |a )?account)\b`,
      String.raw`\binscri(?:s|re|vez)[- ]?(?:moi|toi|vous)?\b|\bcr[ée]+(?:r|e|ez)?(?:[- ]moi)? (?:un|mon|votre|le) compte\b|\bouvr(?:e|ir|ez) un compte\b`,
      String.raw`\breg[ií]str(?:ame|ate|arse|ar)\b|\bcre(?:a|ar|es) (?:una|mi|la) cuenta\b|\babre una cuenta\b`,
      String.raw`\bregistrier(?:e|en|t)\b|\bkonto (?:erstellen|er[öo]ffnen|anlegen)\b|\b(?:erstelle?|lege) (?:mir )?(?:ein|ein neues) konto\b`,
      String.raw`\bcadastr(?:e|ar|ame)\b|\bregistr(?:e|ar)[- ]?(?:me)?\b|\bcri(?:e|ar) (?:uma|minha) conta\b`,
      String.raw`\bregistr(?:a|ati|arsi|armi)\b|\bcrea (?:un|il mio) account\b|\bapri un conto\b`,
      String.raw`(?:سجل|سجلني|انشئ|أنشئ|افتح)\s+(?:لي\s+)?(?:حساب|حسابا|حسابًا)|سجلني|انشاء حساب|إنشاء حساب`,
      '注册|註冊|创建账[户号]|創建帳戶|开户|開戶',
      'アカウント(?:を)?作成|新規登録|会員登録|口座開設|登録して',
      '회원\\s?가입|가입해|계정(?:을)?\\s?만들',
      String.raw`зарегистр\p{L}*|созда\p{L}* (?:аккаунт|учетн\p{L}*)`,
      String.raw`kay[ıi]t ol|kaydol|hesap (?:a[çc]|olu[şs]tur)|[üu]ye ol`,
      'साइन अप|खाता बना|रजिस्टर|पंजीकरण',
    ].join('|'),
    'iu',
  ),
  terms: new RegExp(
    [
      String.raw`\b(?:accept|agree(?: to| with)?|consent to)\b.{0,40}\b(?:terms|conditions|policy|privacy|agreement|tos|contract)\b|\bi agree\b|\btick (?:the )?(?:terms )?box\b`,
      String.raw`\baccept\w* (?:les |the )?(?:conditions|termes)\b|\bj'?accepte\b|\bd'accord\b`,
      String.raw`\bacept\w* (?:los |las )?(?:t[ée]rminos|condiciones)\b|\bde acuerdo\b`,
      String.raw`\b(?:akzeptier\w*|stimm\w*)\b.{0,30}\b(?:bedingungen|agb|nutzungsbedingungen)\b|\beinverstanden\b`,
      String.raw`\b(?:aceit\w*|concord\w*)\b.{0,30}\b(?:termos|condi[çc][õo]es)\b`,
      String.raw`\b(?:accett\w*|acconsent\w*)\b.{0,30}\b(?:termini|condizioni)\b`,
      '(?:اقبل|أقبل|وافق|أوافق|اوافق).{0,30}(?:الشروط|الاحكام|الأحكام)',
      '同意.{0,12}(?:条款|條款|协议|協議|隐私|隱私)|接受.{0,6}(?:条款|條款)',
      '利用規約に同意|規約に同意|同意して',
      '약관.{0,6}동의|이용약관',
      String.raw`(?:принима|соглас)\p{L}*.{0,30}(?:услови|соглашени|правил)\p{L}*`,
      String.raw`(?:şartları|koşulları|sözleşmeyi) kabul`,
      'शर्तें स्वीकार|सहमत',
    ].join('|'),
    'iu',
  ),
  esign: new RegExp(
    [
      String.raw`\b(?:sign|e-?sign|esign|countersign)\b.{0,30}\b(?:document|contract|agreement|form|nda|lease|waiver|it)\b|\bsign (?:it|this|that)\b|\badopt (?:my |a )?signature\b|\be-?signature\b`,
      String.raw`\bsign(?:e|er|ez)\b.{0,30}\b(?:document|contrat|accord|le)\b|\bsignature [ée]lectronique\b`,
      String.raw`\bfirm(?:a|ar|e)\b.{0,30}\b(?:documento|contrato|acuerdo|lo)\b`,
      String.raw`\bunterschreib\w*\b.{0,30}\b(?:dokument|vertrag|das)\b|\bunterschreib\w*`,
      String.raw`\bassin(?:a|ar|e)\b.{0,30}\b(?:documento|contrato|acordo|o)\b`,
      String.raw`\bfirm(?:a|are)\b.{0,30}\b(?:documento|contratto|lo)\b`,
      'وقّ?ع|توقيع',
      '签署|签字|簽署',
      '署名|サイン|電子署名',
      '서명',
      String.raw`подпиш\p{L}*|подписать`,
      'imzala',
      'हस्ताक्षर',
    ].join('|'),
    'iu',
  ),
  subscription: new RegExp(
    [
      String.raw`\b(?:start|begin|activate|take|get)\b.{0,20}\b(?:free )?trial\b|\bsubscribe\b|\bupgrade (?:me )?to\b|\bget (?:the )?(?:premium|pro|plus)\b|\bgo premium\b|\bsign up for (?:a |the )?(?:paid |premium |pro |plus )?(?:plan|subscription)\b`,
      String.raw`\bessai gratuit\b|\babonn\w+`,
      String.raw`\bprueba gratuita\b|\bsuscrib\w+`,
      String.raw`\btestversion\b|\babonnier\w+|\bkostenlos testen\b`,
      String.raw`\bteste gr[aá]tis\b|\bassin(?:e|ar) (?:o |um )?(?:plano|assinatura)\b|\bassinatura\b`,
      String.raw`\bprova gratuita\b|\babbon\w+`,
      'اشترك|اشتراك|تجربة مجانية',
      '订阅|訂閱|免费试用|免費試用|开通会员',
      '無料トライアル|サブスク|定期購入',
      '구독|무료 체험',
      String.raw`подписк\p{L}*|пробн\p{L}* период`,
      'abone|deneme',
      'सदस्यता|मुफ्त परीक्षण',
    ].join('|'),
    'iu',
  ),
}

const NEGATION_BEFORE = /(?:don'?t|do not|never|without|no need to|not to|please don'?t|ne pas|sans|jamais|\bno\b|\bsin\b|nunca|nicht|\bkein\w*|ohne|\bnon\b|senza|n[aã]o|\bне\b|\bбез\b|しない|하지 마|不要|别|別)\s*[^.\n]{0,24}$/iu

function requestedIn(kind: AssentKind, messages: readonly string[]): boolean {
  const re = REQUEST[kind]
  for (const m of messages) {
    const text = m.slice(0, 4000)
    const g = new RegExp(re.source, re.flags + 'g')
    for (const hit of text.matchAll(g)) {
      const before = text.slice(Math.max(0, (hit.index ?? 0) - 40), hit.index ?? 0)
      if (NEGATION_BEFORE.test(before + hit[0].slice(0, 0))) continue
      return true
    }
  }
  return false
}

/**
 * True when the person's own words ask for this kind of assent (negations such as "don't sign up for anything" do not count). Creating an account also covers the
 * terms of that very sign-up form (a sign-up cannot be finished without them); nothing else crosses kinds: "accept the terms" does not create an account.
 */
export function assentRequested(kind: AssentKind, userMessages: readonly string[]): boolean {
  if (userMessages.length === 0) return false
  if (requestedIn(kind, userMessages)) return true
  return kind === 'terms' && requestedIn('account', userMessages)
}
