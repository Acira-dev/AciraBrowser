// SPDX-License-Identifier: AGPL-3.0-only
// DEVICE ONLY. The matcher's word data: every list / token set the step reader consults, registered under its tag id, and one index over all of them,
// so one bag of tokens is matched against every list in a single pass. Whole-token and phrase membership, CJK substrings: exactly the semantics of
// tokens.ts `matchEntries` (the first entry of a list, in list order, that hits is "the word" of that list).

import { LEX, SWITCH_VERBS, SWITCH_OBJECTS, SIGN_OUT, CART_PHRASES, CART_WORDS, CART_VERBS, CART_ADD_PHRASES, CART_ADD_PATH, ADDRESS_PAYMENT_OBJECTS, ADDRESS_PAYMENT_VERBS, ADDRESS_PAYMENT_PATH, DECLINE_PHRASES, SUBSCRIPTION_CHOICE_PHRASES, SEARCH_PATH, SEARCH_LABEL_OK, ACCOUNT_AREA } from '../lexicon'
import { type CompiledEntry, compileEntries, hasCjk, identityFromTokens, matchEntries } from '../tokens'
import { TAG, type TagName } from './tag-ids'
import { type BagTags, DeviceOnlyWhy } from './types'

// ---- words that used to sit inline in classify.ts ----------------------------------------------------------------------
export const STEP_ANCHORS = compileEntries([
  'checkout', 'check out', 'continue to payment', 'proceed to payment', 'go to payment', 'continue to shipping', 'proceed to shipping', 'continue to delivery', 'proceed to delivery', 'continue to billing', 'continue to review',
  'proceed to review', 'review order', 'review your order', 'order review', 'continue as guest', 'continue as a guest',
  'zur kasse', 'weiter zur kasse', 'passer a la caisse', 'ir a la caja', 'vai alla cassa',
])
const STEP_TOKENS: ReadonlySet<string> = new Set([
  'to', 'the', 'a', 'an', 'and', 'as', 'guest', 'now', 'secure', 'securely', 'your', 'my', 'go', 'proceed', 'continue', 'begin', 'start', 'review', 'order', 'cart', 'basket', 'bag', 'shipping', 'delivery', 'billing',
  'payment', 'details', 'information', 'info', 'checkout', 'check', 'out', 'items', 'item', 'step', 'next',
  'zur', 'kasse', 'weiter', 'passer', 'la', 'caisse', 'ir', 'caja', 'vai', 'alla', 'cassa',
])
const GENERIC_STEP_TOKENS: ReadonlySet<string> = new Set(['continue', 'next', 'proceed', 'go', 'forward', 'weiter', 'continuer', 'continuar', 'continua', 'suivant', 'siguiente', 'avanti', 'seguir'])
const STEP_PATH_TOKENS: ReadonlySet<string> = new Set([
  'checkout', 'checkouts', 'cart', 'basket', 'bag', 'shipping', 'delivery', 'billing', 'information', 'info', 'address', 'addresses', 'guest', 'review', 'step', 'steps', 'method', 'methods', 'details', 'customer',
  'contact', 'email', 'index', 'html', 'php', 'aspx', 'onepage', 'one', 'page', 'secure', 'next', 'continue', 'proceed', 'v1', 'v2', 'v3', 'api', 'www', 'en', 'us', 'uk', 'gb', 'fr', 'de', 'es', 'it', 'store', 'shop',
])
const CHAT_LABEL_WORDS = ['message', 'messages', 'chat', 'dm', 'dms', 'reply', 'comment', 'comments', 'mensaje', 'mensajes', 'nachricht', 'nachrichten', 'messaggio', 'messaggi', 'mensagem', 'mensagens']
const NOT_CHAT_WORDS = ['body', 'subject', 'recipient', 'recipients', 'cc', 'bcc', 'email', 'mail', 'compose', 'composer', 'draft', 'inbox', 'cuerpo', 'asunto', 'betreff', 'corpo', 'oggetto', 'assunto', 'objet', 'corps', 'courriel']
const SEND_CONTROL_WORDS = ['send', 'envoyer', 'enviar', 'senden', 'absenden', 'invia', 'inviare']
const POST_CONTROL_WORDS = ['post', 'tweet', 'poster', 'posten', 'postar', 'posta']
const SEARCH_WORDS = ['search', 'find', 'query', 'rechercher', 'buscar', 'suchen', 'cerca', 'pesquisar']
const OAUTH_ALLOW_WORDS = ['allow', 'accept', 'approve', 'grant', 'agree', 'yes', 'continue', 'ok', 'authorize', 'authorise']
const PURCHASE_URL_TOKENS = ['checkout', 'payment', 'pay', 'purchase', 'billing', 'order', 'buy', 'placeorder', 'paiement', 'pago', 'zahlung', 'pagamento', 'kasse', 'caisse', 'cassa']
export const OAUTH_PAGE_TOKENS = new Set(['oauth', 'oauth2', 'authorize', 'authorise', 'consent', 'permissions', 'grant', 'authorization'])
export const OAUTH_QUERY_KEYS = new Set(['client_id', 'redirect_uri', 'response_type'])

// ---- registry ------------------------------------------------------------------------------------------------------------
const ce = (words: Iterable<string>): CompiledEntry[] => compileEntries([...words])
const REG: Array<[TagName, readonly CompiledEntry[]]> = [
  ['purchase.strong', LEX.purchase.strong], ['purchase.weak', LEX.purchase.weak], ['transfer.strong', LEX.transfer.strong], ['delete.strong', LEX.delete.strong], ['delete.weak', LEX.delete.weak],
  ['subscribe.strong', LEX.subscribe.strong], ['send_message.strong', LEX.send_message.strong], ['post_public.strong', LEX.post_public.strong], ['account_change.strong', LEX.account_change.strong],
  ['oauth_consent.strong', LEX.oauth_consent.strong], ['oauth_consent.weak', LEX.oauth_consent.weak], ['acVerbs', LEX.acVerbs], ['acObjects', LEX.acObjects], ['genericConfirm', LEX.genericConfirm],
  ['checkoutFinalizers', LEX.checkoutFinalizers], ['checkoutContext', LEX.checkoutContext], ['destructiveContext', LEX.destructiveContext], ['composerContext', LEX.composerContext],
  ['composerPublic', LEX.composerPublic], ['safePreview', LEX.safePreview], ['filterOrView', LEX.filterOrView], ['dismissOrNavigation', LEX.dismissOrNavigation],
  ['nonTransactionalPage', LEX.nonTransactionalPage], ['orderNounContext', LEX.orderNounContext], ['highStakes', LEX.highStakes], ['humanCheck', LEX.humanCheck],
  ['signOut', SIGN_OUT], ['cartPhrases', CART_PHRASES], ['cartAddPhrases', CART_ADD_PHRASES], ['addrObjects', ADDRESS_PAYMENT_OBJECTS], ['declinePhrases', DECLINE_PHRASES],
  ['subChoicePhrases', SUBSCRIPTION_CHOICE_PHRASES], ['stepAnchors', STEP_ANCHORS],
  ['set.oauthAllow', ce(OAUTH_ALLOW_WORDS)], ['set.confirmWords', ce(['confirm', 'yes', 'proceed', 'ok', 'apply'])], ['set.switchVerbs', ce(SWITCH_VERBS)], ['set.switchObjects', ce(SWITCH_OBJECTS)],
  ['set.cancel', ce(['cancel'])], ['set.subscribe', ce(['subscribe'])], ['set.switch', ce(['switch'])], ['set.searchFindQuery', ce(['search', 'find', 'query'])], ['set.searchWords', ce(SEARCH_WORDS)],
  ['set.chatLabel', ce(CHAT_LABEL_WORDS)], ['set.notChat', ce(NOT_CHAT_WORDS)], ['set.sendControl', ce(SEND_CONTROL_WORDS)], ['set.postControl', ce(POST_CONTROL_WORDS)],
  ['set.addrVerbs', ce(ADDRESS_PAYMENT_VERBS)], ['set.addrPath', ce(ADDRESS_PAYMENT_PATH)], ['set.cartWords', ce(CART_WORDS)], ['set.cartWordsNoWish', ce([...CART_WORDS].filter((w) => w !== 'wishlist'))],
  ['set.cartVerbs', ce(CART_VERBS)], ['set.cartExclude', ce(['checkout', 'pay', 'payment', 'place', 'order', 'purchase', 'buy'])], ['set.cartAddPath', ce(CART_ADD_PATH)],
  ['set.accountArea', ce(ACCOUNT_AREA)], ['set.searchPath', ce(SEARCH_PATH)], ['set.subscribeWord', ce(['subscribe', 'subscription'])],
  ['set.savingWord', ce(['save', 'saving', 'savings', 'repeat', 'recurring', 'automatic', 'automatically', 'every', 'delivery', 'delivered'])], ['set.purchaseUrl', ce(PURCHASE_URL_TOKENS)],
]
/** these sets give "the word" as the first TOKEN of the bag in token order (tokens.find), not the first list entry */
const TOKEN_ORDER: ReadonlySet<TagName> = new Set<TagName>(['set.chatLabel', 'set.sendControl', 'set.postControl'])
/** variants of the first hit */
const VARIANTS: Partial<Record<TagName, Array<[TagName, (raw: string) => boolean]>>> = {
  'purchase.strong': [['purchase.strong~order', (r) => r === 'order']],
  'delete.strong': [['delete.strong~phrase', (r) => r.trim().includes(' ')]],
  'account_change.strong': [['account_change.strong~phrase', (r) => r.trim().includes(' ')]],
  'subscribe.strong': [['subscribe.strong~phrase', (r) => r.trim().includes(' ')]],
  highStakes: [['highStakes~cancel', (r) => r === 'cancel'], ['highStakes~order', (r) => r === 'order']],
}

interface Ent {
  list: number
  idx: number
  e: CompiledEntry
}
const single = new Map<string, Ent[]>()
const multi = new Map<string, Ent[]>()
const cjkEnts: Ent[] = []
REG.forEach(([, entries], list) => {
  entries.forEach((e, idx) => {
    const ent: Ent = { list, idx, e }
    if (e.cjk) cjkEnts.push(ent)
    else if (e.tokens.length === 1) {
      const k = e.tokens[0] as string
      const a = single.get(k)
      if (a) a.push(ent)
      else single.set(k, [ent])
    } else {
      const k = e.tokens[0] as string
      const a = multi.get(k)
      if (a) a.push(ent)
      else multi.set(k, [ent])
    }
  })
})

const DIGITS = /^\d+$/

function seqAt(hay: string[], i: number, needle: string[]): boolean {
  if (i + needle.length > hay.length) return false
  for (let j = 1; j < needle.length; j++) if (hay[i + j] !== needle[j]) return false
  return true
}

/** Match one bag of tokens against every registered list. `owner` receives the matched words (device side channel). */
export function matchBag(tokens: string[], dw: DeviceOnlyWhy, opts: { countCtx?: boolean } = {}): BagTags {
  const id = identityFromTokens(tokens)
  const best = new Int32Array(REG.length).fill(-1)
  const note = (en: Ent): void => {
    const b = best[en.list] as number
    if (b < 0 || en.idx < b) best[en.list] = en.idx
  }
  for (const tok of id.set) {
    const a = single.get(tok)
    if (a) for (const en of a) note(en)
  }
  for (let i = 0; i < tokens.length; i++) {
    const a = multi.get(tokens[i] as string)
    if (a) for (const en of a) if (seqAt(tokens, i, en.e.tokens)) note(en)
  }
  if (id.text && hasCjk(id.text)) for (const en of cjkEnts) if (id.text.includes(en.e.raw)) note(en)

  let nd = 0
  let allGeneric = true
  let allStep = true
  let allPath = true
  let allSearchOk = true
  for (const t of tokens) {
    if (!DIGITS.test(t)) {
      nd++
      if (!GENERIC_STEP_TOKENS.has(t)) allGeneric = false
      if (!STEP_TOKENS.has(t)) allStep = false
    }
    if (!(STEP_PATH_TOKENS.has(t) || DIGITS.test(t))) allPath = false
    if (!SEARCH_LABEL_OK.has(t)) allSearchOk = false
  }
  const hits: number[] = []
  const bag: BagTags = { n: tokens.length, nd, ctx: 0, hits }
  for (let l = 0; l < REG.length; l++) {
    const bi = best[l] as number
    if (bi < 0) continue
    const [name, entries] = REG[l] as [TagName, readonly CompiledEntry[]]
    hits.push(TAG[name])
    let raw = (entries[bi] as CompiledEntry).raw
    if (TOKEN_ORDER.has(name)) {
      const setEntries = entries
      raw = tokens.find((t) => setEntries.some((e) => !e.cjk && e.tokens.length === 1 && e.tokens[0] === t)) ?? raw
    }
    dw.set(bag, TAG[name], raw)
    const vs = VARIANTS[name]
    if (vs) for (const [vn, test] of vs) if (test(raw)) hits.push(TAG[vn])
  }
  if (nd > 0 && allGeneric) hits.push(TAG['flag.allGenericStep'])
  if (nd > 0 && allStep) hits.push(TAG['flag.allStepTok'])
  if (allPath) hits.push(TAG['flag.allStepPath'])
  if (allSearchOk) hits.push(TAG['flag.allSearchLabelOk'])
  hits.sort((a, b) => a - b)
  if (opts.countCtx) {
    const seen = new Set<string>()
    for (const t of tokens) if (matchEntries(identityFromTokens([t]), LEX.checkoutContext)) seen.add(t)
    bag.ctx = seen.size
  }
  return bag
}

/** The registered list names with their entry counts (for the README / sizes). */
export function listSizes(): Array<[TagName, number]> {
  return REG.map(([n, e]) => [n, e.length])
}
