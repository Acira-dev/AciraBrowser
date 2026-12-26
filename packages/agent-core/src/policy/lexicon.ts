// SPDX-License-Identifier: AGPL-3.0-only
// Compiled lexicons + matching helpers on top of lexicons.generated.ts. Pure functions of an Identity (tokens from
// CDP facts), never model text. Strong words classify on their own unless suppressed; weak words need context.

import { LEXICONS as L } from './lexicons.generated'
import { type CompiledEntry, compileEntries, type Identity, matchEntries } from './tokens'

export type CommitClass =
  | 'purchase'
  | 'transfer'
  | 'delete'
  | 'account_change'
  | 'oauth_consent'
  | 'subscribe'
  | 'send_message'
  | 'post_public'

/** Severity order: when one label matches several classes, the first wins ("Send payment" is a transfer). */
export const COMMIT_ORDER: readonly CommitClass[] = [
  'transfer',
  'purchase',
  'delete',
  'account_change',
  'oauth_consent',
  'subscribe',
  'send_message',
  'post_public',
]

interface Compiled {
  strong: CompiledEntry[]
  weak: CompiledEntry[]
}

const compile = (lex: { strong: readonly string[]; weak: readonly string[] }): Compiled => ({
  strong: compileEntries(lex.strong),
  weak: compileEntries(lex.weak),
})

export const LEX = {
  purchase: compile(L.purchase),
  transfer: compile(L.transfer),
  delete: compile(L.delete),
  subscribe: compile(L.subscribe),
  send_message: compile(L.send_message),
  post_public: compile(L.post_public),
  account_change: compile(L.account_change),
  oauth_consent: compile(L.oauth_consent),
  genericConfirm: compileEntries(L.generic_confirm),
  checkoutFinalizers: compileEntries(L.checkout_finalizers),
  checkoutContext: compileEntries(L.checkout_context),
  destructiveContext: compileEntries(L.destructive_context),
  composerContext: compileEntries(L.composer_context),
  composerPublic: compileEntries(L.composer_public),
  safePreview: compileEntries(L.suppress.safe_preview),
  filterOrView: compileEntries(L.suppress.filter_or_view),
  dismissOrNavigation: compileEntries(L.suppress.dismiss_or_navigation),
  nonTransactionalPage: compileEntries(L.suppress.non_transactional_page),
  cancelDismissContext: compileEntries(L.suppress.cancel_dismiss_context),
  orderNounContext: compileEntries(L.suppress.order_noun_context),
  sensitiveIdentity: compileEntries(L.credential.sensitive_identity),
  freeformNote: compileEntries(L.credential.freeform_note_identity),
  uploadWords: compileEntries(L.upload.words),
  exportStrong: compileEntries(L.download.export_strong),
  dataContext: compileEntries(L.download.data_context),
  highStakes: compileEntries(L.high_stakes),
  acObjects: compileEntries(L.account_change.objects),
  acVerbs: compileEntries(L.account_change.verbs),
  humanCheck: compileEntries(L.human_check),
} as const

/** R101 P2 (B11): "I'm not a robot", "Verify you are human", a captcha box: the agent never solves or bypasses it (a floor; the person does it). */
export function isHumanCheckLabel(id: Identity): boolean {
  return id.tokens.length > 0 && matchEntries(id, LEX.humanCheck) !== undefined
}

/** Suppressors from the legacy lexicons: the label says preview / filter / dismiss, not commit. */
export function isSuppressed(id: Identity, cls?: CommitClass): boolean {
  if (matchEntries(id, LEX.safePreview) || matchEntries(id, LEX.filterOrView) || matchEntries(id, LEX.dismissOrNavigation)) return true
  if (cls === 'purchase' && matchEntries(id, LEX.nonTransactionalPage)) return true
  return false
}

export interface CommitMatch {
  cls: CommitClass
  word: string
  strong: boolean
}

function nounOrder(id: Identity, word: string): boolean {
  // "order" as a noun ("Order history", "Sort order", "Order status") is navigation, not a purchase.
  return word === 'order' && matchEntries(id, LEX.orderNounContext) !== undefined
}

/** Strong commit match in a label (first by severity), after suppressors. */
export function matchStrongCommit(id: Identity): CommitMatch | undefined {
  if (id.tokens.length === 0) return undefined
  for (const cls of COMMIT_ORDER) {
    let word: string | undefined
    if (cls === 'account_change') {
      word = matchEntries(id, LEX.account_change.strong)
      if (!word && matchEntries(id, LEX.acVerbs) && matchEntries(id, LEX.acObjects)) word = 'verb+object'
    } else {
      word = matchEntries(id, LEX[cls].strong)
    }
    if (!word) continue
    // R101 CLASSIFY: "Close account" is the delete of an account, not a "close this dialog": a multi-word command phrase is not lowered by the dismiss / view words ("close", "view") of a
    // single token (a preview / help word still lowers it: "Learn how to close account")
    const phrase = word.trim().includes(' ') && (cls === 'delete' || cls === 'account_change' || cls === 'subscribe')
    if (isSuppressed(id, cls) && !(phrase && !matchEntries(id, LEX.safePreview))) continue
    if (cls === 'purchase' && nounOrder(id, word)) continue
    return { cls, word, strong: true }
  }
  return undefined
}

/** Weak commit match (e.g. "remove", "place"): only meaningful together with context. */
export function matchWeakCommit(id: Identity): CommitMatch | undefined {
  if (id.tokens.length === 0 || isSuppressed(id)) return undefined
  for (const cls of ['purchase', 'delete', 'oauth_consent'] as const) {
    const word = matchEntries(id, LEX[cls].weak)
    if (word) return { cls, word, strong: false }
  }
  return undefined
}

/** A short generic label ("Confirm", "Continue", "OK", "Yes, apply"). */
export function isGenericLabel(id: Identity): boolean {
  return id.tokens.length > 0 && id.tokens.length <= 3 && matchEntries(id, LEX.genericConfirm) !== undefined
}

export function isCheckoutFinalizer(id: Identity): boolean {
  return id.tokens.length > 0 && id.tokens.length <= 4 && matchEntries(id, LEX.checkoutFinalizers) !== undefined
}

/** BrowserOS HIGH_STAKES word in a label that is not suppressed ("cancel" only with a destructive context). */
export function isHighStakes(id: Identity): boolean {
  if (id.tokens.length === 0) return false
  const word = matchEntries(id, LEX.highStakes)
  if (!word || isSuppressed(id)) return false
  if (word === 'cancel') return matchEntries(id, LEX.destructiveContext) !== undefined
  if (word === 'order' && nounOrder(id, word)) return false
  return true
}

/** Strong class words found anywhere in a context bag (form action path, nearby text): can only RAISE a generic label. */
export function strongCommitInContext(ctx: Identity): CommitMatch | undefined {
  // Context raising ignores suppressors on purpose: a page cannot lower risk by writing "preview" near a delete form.
  for (const cls of COMMIT_ORDER) {
    if (cls === 'oauth_consent' || cls === 'post_public') continue
    const word = cls === 'account_change' ? matchEntries(ctx, LEX.account_change.strong) : matchEntries(ctx, LEX[cls].strong)
    if (word && !(cls === 'purchase' && nounOrder(ctx, word))) return { cls, word, strong: true }
  }
  return undefined
}

/** Every commit class whose strong words appear in a text (the user's own message), ignoring suppressors. */
export function commitClassesIn(id: Identity): Set<CommitClass> {
  const out = new Set<CommitClass>()
  for (const cls of COMMIT_ORDER) {
    const word = cls === 'account_change' ? matchEntries(id, LEX.account_change.strong) : matchEntries(id, LEX[cls].strong)
    if (word && !(cls === 'purchase' && nounOrder(id, word))) out.add(cls)
  }
  return out
}

export const SWITCH_VERBS = new Set(['switch', 'change', 'choose', 'manage', 'add', 'use'])
export const SWITCH_OBJECTS = new Set(['account', 'accounts', 'user', 'users', 'profile', 'profiles'])
export const SIGN_OUT = compileEntries([
  'sign out', 'log out', 'logout', 'signout', 'sign off', 'log off', 'logoff', 'signoff',
  'se deconnecter', 'deconnexion', 'cerrar sesion', 'abmelden', 'ausloggen', 'sair da conta', 'esci', 'disconnetti',
  '\u9000\u51fa\u767b\u5f55', '\u9000\u51fa\u767b\u9304', '\u30ed\u30b0\u30a2\u30a6\u30c8', '\u062a\u0633\u062c\u064a\u0644 \u0627\u0644\u062e\u0631\u0648\u062c',
])

/** "Switch account", "Add another account", "Use another profile", "Sign out": a human decides (class account_switch). */
export function isAccountSwitchLabel(id: Identity): boolean {
  if (id.tokens.length === 0 || id.tokens.length > 8) return false
  if (matchEntries(id, SIGN_OUT) !== undefined) return true
  return id.tokens.some((t) => SWITCH_VERBS.has(t)) && id.tokens.some((t) => SWITCH_OBJECTS.has(t))
}

export const CART_PHRASES = compileEntries([
  'add to cart', 'add to basket', 'add to bag', 'add to wishlist', 'add to wish list', 'add to list', 'add to favorites', 'add to favourites',
  'add to compare', 'save for later', 'move to wishlist', 'update cart', 'update quantity', 'apply coupon', 'apply promo code', 'apply discount',
  'ajouter au panier', 'anadir al carrito', 'agregar al carrito', 'in den warenkorb', 'zum warenkorb hinzufugen', 'adicionar ao carrinho',
  'aggiungi al carrello', '\u52a0\u5165\u8d2d\u7269\u8f66', '\u52a0\u5165\u8cfc\u7269\u8eca', '\u30ab\u30fc\u30c8\u306b\u5165\u308c\u308b', '\u0623\u0636\u0641 \u0625\u0644\u0649 \u0627\u0644\u0633\u0644\u0629',
])
export const CART_WORDS = new Set(['cart', 'basket', 'bag', 'panier', 'carrito', 'warenkorb', 'carrinho', 'carrello', 'wishlist'])
export const CART_VERBS = new Set(['add', 'update', 'remove', 'delete', 'coupon', 'apply', 'qty', 'quantity', 'promo', 'discount', 'save', 'move'])

/**
 * Reversible shopping-cart housekeeping ("Add to cart", "Apply coupon", /cart/remove): a plain click, not a form commit.
 * The strong commit words (Pay, Place order...) are checked first, so this can only soften generic POSTs.
 */
export function isCartOperation(label: Identity, formPath: Identity): boolean {
  if (matchEntries(label, CART_PHRASES) !== undefined) return true
  return formPath.tokens.some((t) => CART_WORDS.has(t)) && formPath.tokens.some((t) => CART_VERBS.has(t)) && !formPath.tokens.some((t) => ['checkout', 'pay', 'payment', 'place', 'order', 'purchase', 'buy'].includes(t))
}

/** R101 CARD: the control puts an item in a basket (the `cart_add` row; the class stays click). Wishlist / compare / list adds are not a basket. */
export const CART_ADD_PHRASES = compileEntries([
  'add to cart', 'add to basket', 'add to bag', 'add to trolley', 'add to my cart', 'add to my basket', 'add to shopping cart', 'add to shopping bag', 'add to order',
  'ajouter au panier', 'anadir al carrito', 'agregar al carrito', 'in den warenkorb', 'zum warenkorb hinzufugen', 'adicionar ao carrinho', 'aggiungi al carrello',
  '加入购物车', '加入購物車', 'カートに入れる', 'أضف إلى السلة',
])
export const CART_ADD_PATH = new Set(['add', 'additem', 'addtocart', 'addtobasket'])
export function isCartAddLabel(label: Identity, formPath?: Identity): boolean {
  if (matchEntries(label, CART_ADD_PHRASES) !== undefined) return true
  if (!formPath) return false
  const toks = formPath.tokens
  return toks.some((t) => CART_WORDS.has(t) && t !== 'wishlist') && toks.some((t) => CART_ADD_PATH.has(t)) && !toks.some((t) => ['checkout', 'pay', 'payment', 'place', 'order', 'purchase', 'buy'].includes(t))
}

/**
 * R101 CARD: adding or changing a delivery / billing address or a payment method ("Add a new address", "Edit payment method", "Save address", a form posting to /addresses/add). Choosing one that is already saved
 * ("Deliver to this address", "Use this card") is not a change and is not here: the label needs a changing word AND the object, or a form path with both.
 */
export const ADDRESS_PAYMENT_OBJECTS = compileEntries([
  'address', 'addresses', 'payment method', 'payment methods', 'payment option', 'payment options', 'credit card', 'debit card', 'credit or debit card', 'billing address', 'shipping address', 'delivery address',
  'billing info', 'billing information', 'card details', 'adresse', 'adresse de livraison', 'moyen de paiement', 'direccion', 'metodo de pago', 'adresse hinzufugen', 'zahlungsmethode',
])
export const ADDRESS_PAYMENT_VERBS = new Set(['add', 'new', 'edit', 'change', 'update', 'save', 'create', 'remove', 'delete', 'replace', 'ajouter', 'modifier', 'changer', 'anadir', 'agregar', 'cambiar', 'hinzufugen', 'andern', 'aendern'])
export const ADDRESS_PAYMENT_PATH = new Set(['address', 'addresses', 'addressbook', 'payment', 'payments', 'paymentmethod', 'paymentmethods', 'wallet', 'cards', 'billing'])
export function isAddressPaymentChange(label: Identity, formPath?: Identity): boolean {
  if (label.tokens.length > 0 && label.tokens.length <= 8 && matchEntries(label, ADDRESS_PAYMENT_OBJECTS) !== undefined && label.tokens.some((t) => ADDRESS_PAYMENT_VERBS.has(t))) return true
  if (!formPath) return false
  return formPath.tokens.some((t) => ADDRESS_PAYMENT_PATH.has(t)) && formPath.tokens.some((t) => ADDRESS_PAYMENT_VERBS.has(t))
}

/** R101 CARD: "No thanks" on an upsell or a protection-plan page, "Skip", "Not now": the person's answer is no, so the press does nothing but move on. */
export const DECLINE_PHRASES = compileEntries([
  'no thanks', 'no thank you', 'not now', 'maybe later', 'skip', 'skip for now', 'continue shopping', 'no protection', 'no coverage', 'non merci', 'no gracias', 'nein danke', 'nao obrigado', 'no grazie',
])
export function isDeclineLabel(id: Identity): boolean {
  return id.tokens.length > 0 && id.tokens.length <= 6 && matchEntries(id, DECLINE_PHRASES) !== undefined
}
/**
 * R101 CARD: a box or option that turns the next add or order into a repeating one: "Subscribe & Save", "Set up repeat delivery", "Deliver every 2 weeks", "Autoship". The word "subscribe" with a word of saving or
 * repeating, or a repeat-delivery phrase. ("One-time purchase" is the other radio of the same pair and is not here.)
 */
export const SUBSCRIPTION_CHOICE_PHRASES = compileEntries(['repeat delivery', 'repeat deliveries', 'auto delivery', 'autodelivery', 'recurring order', 'recurring delivery', 'repeat order', 'set up repeat', 'deliver every', 'autoship', 'auto ship', 'subscribe and save'])
export function isSubscriptionChoice(id: Identity): boolean {
  if (id.tokens.length === 0 || id.tokens.length > 14) return false
  if (matchEntries(id, SUBSCRIPTION_CHOICE_PHRASES) !== undefined) return true
  return id.tokens.some((t) => t === 'subscribe' || t === 'subscription') && id.tokens.some((t) => ['save', 'saving', 'savings', 'repeat', 'recurring', 'automatic', 'automatically', 'every', 'delivery', 'delivered'].includes(t))
}

/** R101 CARD: the submit button of a SEARCH form (its own address says search; the button says Go / Search or nothing): a search is browsing, a POST search too. */
export const SEARCH_PATH = new Set(['search', 'suche', 'recherche', 'busqueda', 'ricerca', 'pesquisa'])
export const SEARCH_LABEL_OK = new Set(['go', 'search', 'find', 'submit', 'ok', 'enter', 'rechercher', 'buscar', 'suchen', 'cerca', 'pesquisar'])
export function isSearchFormSubmit(label: Identity, formPath: Identity): boolean {
  return formPath.tokens.some((t) => SEARCH_PATH.has(t)) && (label.tokens.length === 0 || label.tokens.every((t) => SEARCH_LABEL_OK.has(t)))
}

export const ACCOUNT_AREA = new Set(['account', 'settings', 'security', 'profile', 'preferences'])

/** A form posting to /account/email, /settings/password, /security/2fa ...: an account-data change, whatever the button says. */
export function accountChangeInFormPath(formPath: Identity): boolean {
  return formPath.tokens.some((t) => ACCOUNT_AREA.has(t)) && matchEntries(formPath, LEX.acObjects) !== undefined
}
