// SPDX-License-Identifier: AGPL-3.0-only
// R101 F1: what the person's message asks for, decided at Enter with NO model call. A pure function of the person's own words (and the
// page they are on when they say "this page"): which sites they named, which kinds of risky action their words imply, and whether the
// task will act at all. The runtime raises the task card BEFORE the model's first step when this says `act`; "hello" and questions never
// get one. Conservative by design: `act` needs an action word in an imperative position; a pasted text alone never makes a task act; a
// question ("how do I cancel my plan?") or a negated verb ("compare prices, don't buy") does not either. The just-in-time rules gate in
// the dispatcher stays the backstop for anything this misses, so a miss here can never let a write through without a card.
//
// English plus the commonest imperatives of the UI languages the New Tab box handles (fr, es, de, pt, it), as in apps/acira-browser's
// inputIntent.ts. Only the person's own message feeds this (never page or model text).

import type { ActionClass } from '../contracts'
import { decideRequested, REQUEST_CLEARABLE, type RequestedFacts, wantsCardOf } from './task-decide'

export { REQUEST_CLEARABLE }

export type IntentKind = 'chat' | 'read' | 'act'

export interface TaskIntent {
  kind: IntentKind
  /** Origins the person named (URLs, bare domains, well-known site names) or the current page when the message is about it. */
  sites: string[]
  /** Kinds of risky action the person's words imply, strictest first. Empty unless kind is 'act'. */
  actionClasses: ActionClass[]
  confidence: 'high' | 'medium' | 'low'
}

export interface IntentContext {
  /** The page the person is on (its URL), used only when the message is about "this page" (or acts without naming a site). */
  currentUrl?: string
}

/** Text longer than this with no short first line is treated as pasted material: it can never make the task act. */
const PASTE_CHARS = 400
const INSTRUCTION_CHARS = 200

// ---- action words ---------------------------------------------------------------------------------------------------------------
// `strong`: a verb nearly always (buy, unsubscribe, reply). `weak`: as often a noun ("my order", "the last email", "a post"): counts only
// in an imperative position (start of a clause, after "and", "then", "please", "can you", ...).
interface ActionEntry {
  classes: ActionClass[]
  strong?: string[]
  weak?: string[]
  /** Multi-word phrases (matched on the normalized text, word boundaries). */
  phrases?: string[]
}

const ACTIONS: ActionEntry[] = [
  {
    classes: ['transfer'],
    phrases: ['transfer money', 'send money', 'wire money', 'wire transfer', 'pay back', 'send him money', 'send her money', 'send them money', 'virement', 'uberweisung', 'transferencia', 'bonifico'],
    strong: ['venmo', 'zelle', 'wire'],
  },
  {
    classes: ['purchase'],
    strong: ['buy', 'purchase', 'checkout', 'reorder', 'pay', 'acheter', 'achete', 'payer', 'paye', 'comprar', 'compra', 'pagar', 'paga', 'kaufen', 'kaufe', 'bezahlen', 'bezahle', 'compre', 'pague', 'comprare', 'pagare'],
    weak: ['order', 'commande', 'commander', 'pedir', 'pide', 'bestellen', 'bestelle', 'ordina', 'ordinare', 'peca'],
    phrases: ['check out', 'place an order', 'place the order', 'place my order', 'add to cart and pay'],
  },
  {
    classes: ['delete'],
    strong: ['delete', 'unsubscribe', 'erase', 'trash', 'supprime', 'supprimer', 'efface', 'effacer', 'annule', 'annuler', 'elimina', 'eliminar', 'borra', 'borrar', 'cancela', 'cancelar', 'losche', 'loschen', 'entferne', 'entfernen', 'storniere', 'stornieren', 'kundige', 'kundigen', 'apague', 'exclua', 'cancele', 'cancella', 'annulla', 'resilie', 'resilier'],
    weak: ['remove', 'cancel', 'clear', 'archive'],
  },
  {
    classes: ['account_change'],
    phrases: ['change my password', 'change the password', 'reset my password', 'update my password', 'change my email', 'change my address', 'update my address', 'update my profile', 'change my settings', 'change the settings', 'update my settings', 'change settings', 'create an account', 'create a new account', 'create account', 'make an account', 'open an account', 'sign up', 'signup', 'delete my account', 'close my account', 'enable two factor', 'turn off two factor'],
  },
  {
    classes: ['subscribe'],
    strong: ['subscribe', 'abonne', 'abonner', 'suscribete', 'suscribir', 'abonniere', 'abonnieren', 'assine', 'abbonati'],
    weak: ['renew', 'upgrade', 'downgrade'],
  },
  {
    classes: ['send_message'],
    strong: ['reply', 'respond', 'forward', 'envoie', 'envoyer', 'reponds', 'repondre', 'envia', 'enviar', 'responde', 'responder', 'sende', 'senden', 'schicke', 'schicken', 'antworte', 'antworten', 'envie', 'responda', 'invia', 'inviare', 'rispondi'],
    weak: ['send', 'email', 'e-mail', 'mail', 'message', 'dm', 'text', 'invite', 'contact', 'notify', 'rsvp'],
    phrases: ['write to', 'write back', 'write an email', 'write a message', 'get back to'],
  },
  {
    classes: ['post_public'],
    strong: ['tweet', 'retweet', 'publish', 'publie', 'publier', 'publica', 'publicar', 'veroffentliche', 'veroffentlichen', 'pubblica', 'pubblicare'],
    weak: ['post', 'comment', 'share', 'like', 'upvote', 'commente', 'comenta', 'kommentiere', 'commenta', 'poste', 'posten'],
    phrases: ['leave a review', 'write a review', 'post a review', 'submit a review', 'leave a comment', 'schedule a post', 'schedule the post', 'schedule this post', 'schedule my post', 'schedule a tweet', 'schedule the tweet', 'queue a post', 'queue the post'],
  },
  {
    classes: ['credential_entry'],
    phrases: ['sign in', 'sign into', 'log in', 'log into', 'login to', 'login with', 'connecte toi', 'se connecter', 'inicia sesion', 'iniciar sesion', 'anmelden', 'einloggen', 'accedi', 'fazer login', 'entrar na conta'],
    strong: ['login'],
  },
  {
    classes: ['submit_form'],
    strong: ['submit', 'enroll', 'enrol', 'inscris', 'inscrire', 'rellena', 'rellenar', 'fulle', 'ausfullen', 'preencha', 'compila', 'compilare', 'remplis', 'remplir'],
    weak: ['fill', 'apply', 'register', 'schedule', 'reschedule', 'sign', 'claim', 'redeem', 'vote', 'complete'],
    phrases: ['fill in', 'fill out', 'fill up'],
  },
  {
    // Agent review round 2 (19 Dec 2026, review, real-page runs): "book a table for 2 at 7pm", "reserve a double room": the page's own "Reserve a table" / "Book now" button is a commitment (policy/commitment.ts:
    // pay), so a plan that named only the form REFUSED it as a purchase "not asked". The person asked to book: the booking is asked for, as a submit and as the commitment; the locked purchase floor still asks once.
    classes: ['submit_form', 'purchase'],
    strong: ['reserve', 'reserver', 'reservar', 'reserva', 'reserviere', 'reservieren', 'buche', 'buchen', 'prenota', 'prenotare'],
    weak: ['book'],
    phrases: ['make a reservation', 'make a booking', 'book a table', 'book a room', 'book an appointment'],
  },
  {
    classes: ['file_download'],
    strong: ['download', 'telecharge', 'telecharger', 'descarga', 'descargar', 'herunterladen', 'scarica', 'scaricare', 'baixe', 'baixar'],
    weak: ['export'],
  },
  {
    // SEC-REAL-1 r3 (founder P0: "open amazon ... and add for me all the materials i need to cook a good steak" read as `read`: no card):
    // filling a cart, a list, a form field is acting on the site. The kinds of action stay the page's own (an "Add to cart" button is a
    // reversible click; Pay / Place order is purchase, decided by the gate): here only the task's kind is decided, act.
    classes: ['click', 'input_text'],
    strong: ['ajoute', 'ajouter', 'anade', 'anadir', 'agrega', 'agregar', 'hinzufugen', 'aggiungi', 'aggiungere', 'adicione', 'adicionar'],
    weak: ['add', 'put', 'click', 'press', 'tick', 'untick', 'empty', 'rename', 'follow', 'join', 'star', 'pin', 'rate'],
  },
  {
    // R101 CARD: putting something in a basket is its own kind of action (`cart_add`, the plan card's "Add items to the basket" row); the English wording with words between ("add everything I need to the cart") is CART_ADD_RE below
    classes: ['cart_add', 'click', 'input_text'],
    phrases: ['add to cart', 'add to my cart', 'add to the cart', 'add to basket', 'add to my basket', 'add to bag', 'add to my list', 'add them to', 'add it to', 'put in my cart', 'put in the cart', 'fill my cart', 'fill the cart', 'add for me', 'add me', 'ajoute au panier', 'ajouter au panier', 'anadir al carrito', 'agregar al carrito', 'in den warenkorb', 'aggiungi al carrello', 'adicionar ao carrinho'],
  },
  {
    classes: ['file_upload'],
    strong: ['upload', 'attach', 'televerse', 'televerser', 'joindre', 'joins', 'sube', 'subir', 'adjunta', 'adjuntar', 'hochladen', 'carica', 'caricare', 'allega', 'allegare', 'anexe', 'anexar'],
  },
]

/** Severity order of the returned classes (strictest first), aligned with the commit lexicon's order. */
const CLASS_ORDER: readonly ActionClass[] = ['transfer', 'purchase', 'delete', 'account_change', 'credential_entry', 'subscribe', 'send_message', 'post_public', 'file_upload', 'submit_form', 'file_download', 'cart_add', 'input_text', 'click']

const READ_VERBS = new Set(['go', 'open', 'visit', 'find', 'search', 'look', 'check', 'compare', 'summarise', 'summarize', 'summary', 'read', 'show', 'list', 'get', 'browse', 'research', 'navigate', 'watch', 'see', 'tell', 'explain', 'translate', 'extract', 'collect', 'gather', 'track', 'monitor', 'scan', 'review', 'notify', 'resume', 'resumer', 'cherche', 'chercher', 'trouve', 'trouver', 'ouvre', 'ouvrir', 'busca', 'buscar', 'encuentra', 'abre', 'abrir', 'suche', 'suchen', 'finde', 'offne', 'cerca', 'cercare', 'trova', 'apri', 'procure', 'encontre'])

const QUESTION_START = new Set(['what', 'whats', 'why', 'how', 'hows', 'who', 'whos', 'whom', 'whose', 'when', 'where', 'wheres', 'which', 'is', 'are', 'was', 'were', 'am', 'does', 'do', 'did', 'has', 'have', 'had', 'should', 'shall', 'may', 'might', 'explain', 'define', 'describe', 'que', 'quoi', 'pourquoi', 'comment', 'qui', 'quand', 'ou', 'quel', 'quelle', 'combien', 'qu', 'est', 'cual', 'como', 'quien', 'cuando', 'donde', 'cuanto', 'por', 'warum', 'wieso', 'wie', 'wer', 'wann', 'wo', 'welche', 'welcher', 'quem', 'quando', 'onde', 'qual', 'quanto', 'porque', 'cosa', 'perche', 'chi', 'quale'])
/** A polite request frame turns a question shape into a request: "can you buy ...", "could you reply ...". */
const REQUEST_FRAMES = ['can you', 'could you', 'would you', 'will you', 'can u', 'could u', 'would you please', 'please', 'pls', 'plz', 'kindly', 'i want you to', 'i need you to', 'i would like you to', 'id like you to', 'go ahead and', 'help me', 'peux tu', 'pouvez vous', 'puedes', 'podrias', 'kannst du', 'konnen sie', 'puoi', 'pode', 'por favor', 'bitte', 'per favore', 's il te plait', 's il vous plait']
/**
 * Agent review (17 Dec 2026, RULED by the team; the founder's "so what i want you to do is to download any IC file to put on these websites ..."): an opening that names the request itself ("what I want
 * you to do is (to) ...", "what I need is ...", "all I need you to do is ...") frames the clause the way "can you" does. It opened with "what", so the clause was read as a question and its verbs counted for
 * nothing. Grammar, not a list of sentences: what / all + I / we + want / need / would like ('d like) + "you to do is (to)", or + "is (for you) to": always where a VERB must follow
 * (security review 17 Dec: after a bare "is" comes a noun, "all I need is contact info", which must never read as "contact"). A real question ("what do you want me to do?", "what I want to know is ...",
 * "what I need is a quote") does not fit it and stays a question.
 */
const REQUEST_OPENING = /^(?:(?:so|and|now|well|basically|ok|okay) )?(?:what|all) (?:(?:i|we) (?:really |actually |just )?(?:want|need|would like|d like)|id like)(?: (?:you|u) to do is(?: to)?| is (?:for (?:you|u) )?to)(?= |$)/
/**
 * Agent review (17 Dec 2026, RULED by the team; the founder's "im trying to order pcbs ..." put "Add items to the basket: You asked, Allow" on his card, though he asked only for delivery prices): a
 * clause about the person's OWN situation tells Acira what they are doing and asks nothing of the agent, so its verbs grant no "You asked" (no kind of action, no basket, no request named outright). It only
 * takes clearances away. Grammar: I'm / I am + (just / really / still) + trying to; or I / we + want / would like / plan / hope + to ... ending in a time that is not now (one day, someday, in the
 * future, at some point). Security review 17 Dec: narrower than first written ("looking to", "next week", "eventually ... but do it today" are requests), and a clause that hands it over ("can you do it?",
 * GO_AHEAD) makes the situation the request.
 */
const OWN_SITUATION = /^(?:(?:so|and|well|look|ok|okay|basically) )?(?:im|i am) (?:just |really |still )?trying to(?= |$)|^(?:(?:so|and|well|look|ok|okay|basically) )?(?:i|we) (?:want|would like|d like|plan|hope) to (?:[a-z0-9-]+ ){0,12}?(?:one day|someday|some day|in the future|at some point)$/
/** A clause that ENDS by handing the person's situation to the agent ("..., can you do it?", "please help me with that", "take care of it"; an address the clause held may have taken its comma): then the situation IS the request and its verbs count. A false match only gives back the reading from before OWN_SITUATION. */
const GO_AHEAD = /(?:^| )(?:(?:can|could|would|will) (?:you|u) |please )?(?:(?:do|handle|finish|complete) (?:it|that|this|them)(?: for (?:me|us))?|(?:help|assist)(?: (?:me|us))?(?: (?:with )?(?:it|that|this|them))?|(?:take care of|sort out) (?:it|that|this|them)|go ahead|do so|go for it|make it happen|get it done)(?: please)?$|(?:^| )(?:can|could|would|will) (?:you|u)(?: please)?$/
/** Words after which the next word sits in an imperative position. */
const VERB_PREV = new Set(['and', 'then', 'also', 'please', 'pls', 'plz', 'to', 'you', 'me', 'lets', 'just', 'now', 'go', 'et', 'puis', 'y', 'luego', 'und', 'dann', 'e', 'poi', 'depois', 'kindly', 'quickly', 'immediately', 'finally', 'first', 'next'])
/** Before a weak word these make it a noun: "my order", "the last email", "a post", "in order to". */
const NOUN_PREV = new Set(['my', 'the', 'a', 'an', 'your', 'our', 'his', 'her', 'their', 'this', 'that', 'these', 'those', 'last', 'latest', 'first', 'new', 'next', 'in', 'of', 'mon', 'ma', 'mes', 'le', 'la', 'les', 'un', 'une', 'el', 'los', 'mi', 'mis', 'der', 'die', 'das', 'mein', 'meine', 'il', 'lo', 'mio', 'o', 'meu', 'minha'])
/** After a weak word these make it a noun or a non-action: "order by date", "order status", "email address", "post office". */
const NOUN_NEXT = new Set(['by', 'status', 'history', 'number', 'details', 'detail', 'of', 'is', 'are', 'was', 'address', 'addresses', 'office', 'list', 'page', 'button', 'form', 'id', 'tracking', 'confirmation', 'summary'])
const NEGATION = new Set(['not', 'dont', 'never', 'without', 'no', 'nothing', 'avoid', 'ne', 'n', 'pas', 'rien', 'jamais', 'nunca', 'nada', 'nicht', 'nichts', 'kein', 'keine', 'niemals', 'non', 'niente', 'nulla', 'mai', 'nao'])
/** Agent review round 2: a refusal right AFTER the verb ("buy nothing", "kaufe nichts", "n achete rien", "kauf es nicht"): the verb is negated as much as with "dont" before it. */
const NEGATION_AFTER = new Set(['nothing', 'not', 'nichts', 'nicht', 'rien', 'pas', 'nada', 'niente', 'nulla', 'never', 'jamais', 'niemals'])
const GREETING = new Set(['hello', 'hi', 'hey', 'yo', 'hiya', 'howdy', 'thanks', 'thank', 'thx', 'ty', 'ok', 'okay', 'cool', 'great', 'nice', 'bye', 'goodbye', 'morning', 'evening', 'night', 'good', 'there', 'acira', 'bonjour', 'salut', 'merci', 'hola', 'gracias', 'hallo', 'danke', 'ciao', 'grazie', 'ola', 'obrigado', 'obrigada', 'you', 'again', 'so', 'much', 'lol', 'haha', 'sure', 'yes', 'no', 'yep', 'nope'])

/** Phrases that point at the page the person is on. */
const PAGE_REF = /\b(?:this|the current|current|the open|my current)\s+(?:page|site|website|tab|article|post|thread|form|email|e-mail|mail|message|document|doc|video|product|listing|cart|checkout)\b|\b(?:on|from|in)\s+here\b|\bcette page\b|\besta pagina\b|\bdiese seite\b|\bquesta pagina\b/

// ---- sites ----------------------------------------------------------------------------------------------------------------------
/** Well-known sites named without a domain. A short maintained map; whole words only. Ambiguous words ("target", "x", "booking") are left out. */
export const KNOWN_SITES: ReadonlyArray<{ names: readonly string[]; origin: string }> = [
  { names: ['amazon'], origin: 'https://www.amazon.com' },
  { names: ['ebay'], origin: 'https://www.ebay.com' },
  { names: ['etsy'], origin: 'https://www.etsy.com' },
  { names: ['walmart'], origin: 'https://www.walmart.com' },
  { names: ['best buy', 'bestbuy'], origin: 'https://www.bestbuy.com' },
  { names: ['costco'], origin: 'https://www.costco.com' },
  { names: ['ikea'], origin: 'https://www.ikea.com' },
  { names: ['aliexpress'], origin: 'https://www.aliexpress.com' },
  { names: ['instacart'], origin: 'https://www.instacart.com' },
  { names: ['doordash'], origin: 'https://www.doordash.com' },
  { names: ['uber eats', 'ubereats'], origin: 'https://www.ubereats.com' },
  { names: ['airbnb'], origin: 'https://www.airbnb.com' },
  { names: ['expedia'], origin: 'https://www.expedia.com' },
  { names: ['opentable'], origin: 'https://www.opentable.com' },
  { names: ['gmail'], origin: 'https://mail.google.com' },
  { names: ['google calendar'], origin: 'https://calendar.google.com' },
  { names: ['google drive'], origin: 'https://drive.google.com' },
  { names: ['google docs'], origin: 'https://docs.google.com' },
  // R101 CARD10: the product the person names ("a new Google Doc", "put it in a Google Sheet") is the app they mean, like the provenance table (CARD8A) and the question model read it. EXACT host, the person's own words only.
  { names: ['google doc', 'google document', 'google documents', 'google sheet', 'google sheets', 'google spreadsheet', 'google spreadsheets', 'google slide', 'google slides'], origin: 'https://docs.google.com' },
  { names: ['outlook', 'hotmail'], origin: 'https://outlook.live.com' },
  { names: ['github'], origin: 'https://github.com' },
  { names: ['gitlab'], origin: 'https://gitlab.com' },
  { names: ['linkedin'], origin: 'https://www.linkedin.com' },
  { names: ['twitter'], origin: 'https://x.com' },
  { names: ['facebook'], origin: 'https://www.facebook.com' },
  { names: ['instagram'], origin: 'https://www.instagram.com' },
  { names: ['reddit'], origin: 'https://www.reddit.com' },
  { names: ['youtube'], origin: 'https://www.youtube.com' },
  { names: ['netflix'], origin: 'https://www.netflix.com' },
  { names: ['spotify'], origin: 'https://open.spotify.com' },
  { names: ['wikipedia'], origin: 'https://en.wikipedia.org' },
  { names: ['hacker news', 'hackernews'], origin: 'https://news.ycombinator.com' },
  { names: ['stack overflow', 'stackoverflow'], origin: 'https://stackoverflow.com' },
  { names: ['paypal'], origin: 'https://www.paypal.com' },
  { names: ['slack'], origin: 'https://app.slack.com' },
  { names: ['notion'], origin: 'https://www.notion.so' },
  { names: ['discord'], origin: 'https://discord.com' },
  { names: ['whatsapp'], origin: 'https://web.whatsapp.com' },
]

const URL_RE = /\bhttps?:\/\/[^\s<>"')\]]+/gi
const DOMAIN_RE = /(?<![@\w.-])(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:com|org|net|io|dev|app|co|uk|de|fr|es|it|nl|be|ch|at|pt|se|no|dk|fi|pl|ie|ca|au|us|eu|edu|gov|ai|me|tv|so|shop|store|test|info|biz|jp|in|br|mx|date|wiki|news|blog|cloud|tech|online|site|xyz|page|tools|today|world|network|systems|digital|finance|bank|email|agency|company|live|media|team|works|zone|space|codes|software|solutions|services|group|guide|help|center|fyi|link|website|academy|education|health|school|studio|design|capital|legal|law)(?![\w-])(?::\d{1,5})?/gi
const NEWER_TLDS: ReadonlySet<string> = new Set('date wiki news blog cloud tech online site xyz page tools today world network systems digital finance bank email agency company live media team works zone space codes software solutions services group guide help center fyi link website academy education health school studio design capital legal law'.split(' '))
const DOMAIN_PATH_RE = new RegExp(DOMAIN_RE.source + '(?:[/?#][^\\s]*)?', 'gi')
/** The message without its web addresses ("httpbin.org/forms/post"): the words of an address ("post", "download") are where to go, not something the person asked to do. */
export function withoutAddresses(text: string): string {
  return String(text ?? '').replace(URL_RE, ' ').replace(DOMAIN_PATH_RE, ' ')
}
const FILE_EXTENSIONS = new Set(['txt', 'pdf', 'doc', 'docx', 'xls', 'xlsx', 'csv', 'ppt', 'pptx', 'png', 'jpg', 'jpeg', 'gif', 'zip', 'md', 'json', 'js', 'ts', 'py'])

function originOfUrl(raw: string): string | undefined {
  try {
    const u = new URL(raw.replace(/[.,;:!?]+$/, ''))
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.origin : undefined
  } catch {
    return undefined
  }
}

/** Lower case, accents removed, apostrophes dropped ("don't" -> "dont", "l'achat" -> "l achat"). */
export function normalizeIntentText(text: string): string {
  return text
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[’']/g, '')
    .replace(/ß/g, 'ss')
}

/**
 * R101 CARD12 (D, real run own16, ws-cross-sheet-to-doc: opening drive.google.com was `scope.not_in_plan`, then a quarantine question): the person names ONE OF THEIR OWN EXISTING files in a Google product by its
 * title ("open my Google Sheet "Expense sheet (test)"", "my Google Doc "Vendor comparison""). Finding a file by its name is done on Google's file host, so that host is part of the task as much as docs.google.com
 * is: the plan card the person reviews before Run shows it and they agree to it once. The person's own words only (a possessive or "the", the product word, a quoted title); a new file ("create a new Google Doc
 * called X") and an unnamed file name no existing file; the host is the exact Google Drive host, never a pattern, never read from a page.
 */
const OWN_GOOGLE_FILE = /\b(?:my|our|the)\s+google\s+(?:docs?|documents?|sheets?|spreadsheets?|slides?)\s+(?:(?:called|named|titled)\s+)?["“”„‘’'«][^"“”„‘’'»\n]{1,120}["“”‘’'»]/i

/**
 * SIMPLE1 (F2, real run: "email sam.rivera.test@<host>" put `sam.rivera.test` on the plan card as a website): the part of an e-mail address before the `@` names a mailbox, never a site. It is blanked before sites
 * are read from the person's words (the host after the `@` is read exactly as before: this only narrows).
 */
export function withoutMailboxNames(text: string): string {
  return text.replace(/[\w.+%'-]+(?=@[\w-])/g, ' ')
}

/** Every site a text names (its addresses, bare domains, the well-known names). R101 ENGINE10: also read over a WHOLE pasted message, only to LIST those sites on the plan card for the person (never to agree one). */
export function sitesIn(instruction: string): string[] {
  const out = new Set<string>()
  for (const m of instruction.match(URL_RE) ?? []) {
    const o = originOfUrl(m)
    if (o) out.add(o)
  }
  const withoutUrls = withoutMailboxNames(instruction.replace(URL_RE, ' '))
  for (const m of withoutUrls.match(DOMAIN_RE) ?? []) {
    const host = m.toLowerCase().replace(/:\d+$/, '')
    const last = host.split('.').pop() ?? ''
    if (FILE_EXTENSIONS.has(last)) continue
    // REVIEW5 A2: the newer name endings are read only as typed in lower case (a run-on "page.Today the prices ..." is a sentence, not a site)
    if (NEWER_TLDS.has(last) && m.replace(/:\d+$/, '').split('.').pop() !== last) continue
    out.add(`https://${m.toLowerCase()}`)
  }
  const words = ` ${normalizeIntentText(withoutMailboxNames(instruction)).replace(/[^\p{L}\p{N}]+/gu, ' ').trim()} `
  for (const s of KNOWN_SITES) if (s.names.some((n) => words.includes(` ${n} `))) out.add(s.origin)
  // R101 CARD12 (D): an existing Google file named by its title is found on Google's file host
  if (OWN_GOOGLE_FILE.test(instruction)) out.add('https://drive.google.com')
  return [...out]
}

/**
 * Agent review (17 Dec 2026, the founder's own task: 823 typed characters read as a paste, so nothing of it was his instruction, the task held "pasted material" from its first step and every web search
 * was refused): a message the person TYPED in the composer is their instruction whole, whatever its length. The fact is structural, never read from the text: the panel's composer says a message is typed
 * only when no text was pasted or dropped into the box and nothing filled it from outside (SendInput.typed, the literal true only), and the run manager notes that exact text here when it arrives. A paste
 * keeps the length rule below (REVIEW5 A1), and a fenced or quoted block inside a typed message is still material (runtime/pasted.ts). Bounded: the newest TYPED_KEPT messages of at most TYPED_MAX_CHARS.
 */
const TYPED_KEPT = 256
const TYPED_MAX_CHARS = 8000
const typedByPerson = new Set<string>()
export function noteTypedByPerson(message: string): void {
  const t = String(message ?? '').trim()
  if (!t || t.length > TYPED_MAX_CHARS) return
  typedByPerson.delete(t)
  typedByPerson.add(t)
  while (typedByPerson.size > TYPED_KEPT) typedByPerson.delete(typedByPerson.values().next().value as string)
}
/** The same words sent WITHOUT the composer's typed fact (pasted, or from anywhere but the panel's own typing): from now on they are read by the length rule again (a paste of words typed before is a paste). */
export function forgetTypedByPerson(message: string): void {
  typedByPerson.delete(String(message ?? '').trim())
}

/** The part of the message that is the person's instruction: all of it, or for a paste only a short first line (else nothing). */
export function instructionOf(message: string): { text: string; pasted: boolean } {
  const t = message.trim()
  if (t.length <= PASTE_CHARS && t.split(/\n/).length <= 6) return { text: t, pasted: false }
  if (typedByPerson.has(t)) return { text: t, pasted: false } // typed by the person in the composer (noteTypedByPerson): their words, whatever the length
  if (isTypedTask(t)) return { text: t, pasted: false }
  const first = t.split(/\n/)[0]?.trim() ?? ''
  return { text: first.length > 0 && first.length <= INSTRUCTION_CHARS && first.length < t.length ? first : '', pasted: true }
}

/**
 * R101 CARD13: a long typed task (a real 403-character task lost all its sites and its card). ONE paragraph up to this length can be the person's own writing; more is material they pasted.
 * DEMO-A raised this to 2400 for a real 1004-character bank-estate task; REVIEW5 (A1) showed why it cannot: text cannot tell a typed task from a one-line PASTE of 801-2400 characters ("send the summary to Sam
 * on <attacker site>" inside prose), and a paste read as typed builds plan-card rows "from your message" with the attacker's site. So the line stays at 800: above it the words are material, the engine reads
 * nothing in them (no site, no kind of action, no row), and the plan card of such a task is the MODEL's proposal (propose_task_rules, shown as the assistant's, never "from your message").
 */
const TYPED_TASK_MAX = 800
/**
 * Marks of copied material: markup, a quoted line, mail headers / separators / sign-offs, a "forwarded" or "wrote:" line, boilerplate. Any one of them = pasted.
 * Agent review round 2 (19 Dec 2026): "unsubscribe" and "copyright" are ordinary words of a task ("tell me which newsletters to unsubscribe from", "anything about copyright fights over AI training"): a scheduled task of one
 * line over 400 characters with either word was read as a paste, so its every search was held. The marks are now the boilerplate they stand for (a footer's "unsubscribe here / from this list / | manage preferences",
 * "copyright 2026", "copyright (c)"); "©" and "all rights reserved" are unchanged.
 */
const PASTE_MARKS = /<\/?[a-z][^>]*>|```|(?:^|\s)>\s|(?:^|\s)(?:from|to|cc|bcc|subject|sent|date|reply-to):\s|-{3,}|={3,}|_{3,}|\bforwarded message\b|\bwrote:|\b(?:kind|best|warm|with) regards\b|\bsincerely\b|\bunsubscribe\s*(?:[|·•]|here\b|now\b|from (?:this|these|our|all) (?:list|lists|emails?|mailings?|mailing list)\b|(?:or|and) (?:manage|update|change) (?:your )?(?:email )?(?:preferences|subscription))|\b(?:click|tap) here to unsubscribe\b|\bmanage (?:your )?(?:email )?preferences\b|\bview (?:this email )?in (?:your )?browser\b|©|\bcopyright\s*(?:\(c\)|\d{4})|\ball rights reserved\b|https?:\/\/\S{90,}/i
/** A salutation that opens a mail body ("Dear Anna,", "Hi Ben,"), never a task. Agent review round 2: "Hi Acira, ..." greets the agent itself: that is how a task opens, not a mail. */
const SALUTATION = /^\s*(?:dear|hi|hello|hey|greetings|good (?:morning|afternoon|evening))\s+(?!acira\b)[\p{L}][\p{L}'’-]*(?:\s+[\p{L}][\p{L}'’-]*)?\s*[,:]/iu
/**
 * Structure only, no new signal: ONE line (no line break at all), at most TYPED_TASK_MAX characters, no mark of copied material, not opening like a mail, and its own opening (the first ~160
 * characters, read exactly like a short message) is already a request to look something up or to do something. A pasted block with a short instruction line above it is still read by its first
 * line; a multi-line block, markup, quotes, headers and long pastes never pass here. Nothing is allowed by this: it only lets the person's words reach the same reader (and so the same plan card)
 * a short message reaches; the card is where sites and actions become allowed.
 */
function isTypedTask(t: string): boolean {
  if (t.length > TYPED_TASK_MAX || /[\r\n]/.test(t) || PASTE_MARKS.test(t) || SALUTATION.test(t)) return false
  const open = t.slice(0, 160).replace(/\s+\S*$/, '')
  return taskIntent(open).kind !== 'chat'
}

/** What follows "saying ..." / "with the message ..." is the content of a message, not something to do ("reply saying I will pay Friday"). */
const CONTENT_MARKER = /\b(saying|that says|which says|telling (?:him|her|them|me|us)|with the (?:message|text|words)|to say|stating)\b[^.;!?\n]*/g

function clausesOf(normalized: string): string[][] {
  return normalized
    .replace(CONTENT_MARKER, ' $1')
    .split(/[.;!?\n:,()]+|\s(?:and then|then|and|puis|et|y|luego|und|dann|e poi|e)\s/)
    .map((c) => c.replace(/[^\p{L}\p{N}\s-]+/gu, ' ').split(/\s+/).filter(Boolean))
    .filter((c) => c.length > 0)
}

function startsWithAny(words: string[], at: number, frames: readonly string[]): number {
  const rest = words.slice(at).join(' ')
  let best = 0
  for (const f of frames) if ((rest === f || rest.startsWith(`${f} `)) && f.split(' ').length > best) best = f.split(' ').length
  return best
}

/** The index after any leading request frames ("please can you ..."). */
/**
 * Agent review round 2 (19 Dec 2026, "post a scheduled update the person approved"): a time said BEFORE the verb ("every monday post our weekly update to slack", "each morning at 9 send me ...", "tomorrow at 9am publish
 * ...") puts the verb after it; read as the start of the clause, the time made "post" a noun and the scheduled task read as reading (no post row on its plan). The time words are skipped like a greeting (never a
 * request frame: a question after them is still a question).
 */
const TIME_LEAD = /^(?:(?:every|each) (?:other )?(?:day|morning|afternoon|evening|night|week|weekday|weekend|month|hour|monday|tuesday|wednesday|thursday|friday|saturday|sunday)s?|daily|weekly|monthly|hourly|nightly|tomorrow|today|tonight|on (?:mondays|tuesdays|wednesdays|thursdays|fridays|saturdays|sundays|weekdays|weekends)|in the (?:morning|afternoon|evening))(?: (?:morning|afternoon|evening|night))?(?: at (?:\d{1,2}(?: \d{2})?(?: ?(?:am|pm|h))?|noon|midnight))?(?= |$)|^at \d{1,2}(?: \d{2})?(?: ?(?:am|pm|h))?(?: (?:every|each) (?:day|morning|evening|week|weekday|monday|tuesday|wednesday|thursday|friday|saturday|sunday)s?)?(?= |$)/
function skipFrames(words: string[]): { at: number; framed: boolean } {
  let at = 0
  let framed = false
  for (;;) {
    while (at < words.length && GREETING.has(words[at] as string) && at + 1 < words.length && !QUESTION_START.has(words[at] as string)) at++
    const time = TIME_LEAD.exec(words.slice(at).join(' '))
    if (time && at + time[0].split(' ').length < words.length) {
      at += time[0].split(' ').length
      continue
    }
    const n = startsWithAny(words, at, REQUEST_FRAMES)
    const opening = n === 0 ? REQUEST_OPENING.exec(words.slice(at).join(' ')) : null
    if (n === 0 && !opening) break
    at += n > 0 ? n : (opening as RegExpExecArray)[0].split(' ').length
    framed = true
  }
  return { at, framed }
}

/** OWN_SITUATION: the clause (after any greeting, outside any request frame) is about what the person is doing, not something they ask of the agent. */
function ownSituation(clause: readonly string[]): boolean {
  const { at, framed } = skipFrames([...clause])
  return !framed && OWN_SITUATION.test(clause.slice(at).join(' '))
}
/** GO_AHEAD: a clause of the message hands the situation over ("can you do it?"): no clause is then read as the person's own situation. */
function handsOver(clauses: readonly string[][]): boolean {
  return clauses.some((c) => GO_AHEAD.test(c.join(' ')))
}

function negated(words: string[], i: number): boolean {
  for (let k = Math.max(0, i - 3); k < i; k++) if (NEGATION.has(words[k] as string)) return true
  for (let k = i + 1; k <= Math.min(words.length - 1, i + 2); k++) if (NEGATION_AFTER.has(words[k] as string)) return true
  return false
}

/**
 * Agent review round 2 (19 Dec 2026, the founder's "find recent posts on reddit about agent browsers so I can comment as a developer"): a verb whose subject is the PERSON ("so I can reply to them", "posts I could
 * answer", "emails I need to reply to", "I'll buy it myself", "for me to post later") says what THEY will do with what the agent finds; it asks nothing of the agent. Read as an order it put "Send a message: You asked,
 * Allow" for the site on the card (the agent could reply on Reddit without a question) and turned a reading task into an acting one. Grammar, not a word list of tasks: I / we, then a modal (can, could, will, 'll,
 * would, might, may, should, must, need to, have to, got to, am / 'm going to, gonna), at most a few adverbs, then the verb; or "for me / us to" right before the verb. "I want to ...", "I'd like to ..." and "you can ..."
 * are not touched (a request, as ruled 17 Dec). Only ever removes a reading: the step still meets its own question when it comes. A clause that hands it over ("..., can you do it?") keeps the verbs.
 */
const PERSON_MODAL = new Set(['can', 'could', 'will', 'would', 'might', 'may', 'should', 'shall', 'must', 'gonna'])
const PERSON_MODAL_TO = new Set(['need', 'needs', 'have', 'has', 'got', 'going', 'plan', 'planning', 'intend'])
const PERSON_ADVERB = new Set(['also', 'then', 'later', 'just', 'still', 'easily', 'quickly', 'probably', 'maybe', 'personally', 'myself', 'ourselves', 'actually', 'really', 'eventually', 'directly', 'manually', 'possibly', 'go', 'and'])
const PERSON_SUBJECT = new Set(['i', 'we'])
/**
 * Agent review round 2: "find me a laptop to buy under 1000", "help me pick a few posts to reply to", "suggest a gift to order": after a verb of finding or choosing, "<what> to <verb>" with nothing for the verb to act on
 * (the clause ends, or a limit or a preposition follows) says WHAT to find; it asks nothing to be bought or sent. "go to amazon to buy a laptop" (no finding verb), "find the cheapest one and buy it" (its own clause)
 * and "use my card to pay" stay requests. Only ever removes a reading.
 */
const FINDING_VERBS = new Set(['find', 'pick', 'choose', 'suggest', 'recommend', 'show', 'list', 'search', 'look', 'compare', 'research', 'browse', 'gather', 'collect', 'shortlist', 'select'])
const OBJECTLESS_NEXT = new Set(['under', 'below', 'over', 'above', 'for', 'with', 'from', 'on', 'at', 'in', 'to', 'that', 'which', 'later', 'today', 'tomorrow', 'online', 'within', 'around', 'about', 'next', 'this', 'soon', 'cheaply', 'myself', 'ourselves'])
function describesFound(words: readonly string[], i: number): boolean {
  if (words[i - 1] !== 'to') return false
  const next = words[i + 1]
  if (next !== undefined && !OBJECTLESS_NEXT.has(next) && !/^\d/.test(next)) return false
  for (let j = i - 2, n = 0; j >= 0 && n <= 6; j--, n++) {
    const w = words[j] as string
    if (FINDING_VERBS.has(w)) return n >= 1
    if (w === 'to' || w === 'and' || w === 'then' || w === 'you' || VERB_CLASSES_EARLY.has(w)) return false
  }
  return false
}
const VERB_CLASSES_EARLY: ReadonlySet<string> = new Set(ACTIONS.flatMap((e) => [...(e.strong ?? []), ...(e.weak ?? [])]).filter((w) => !w.includes(' ')))

function personSubject(words: readonly string[], i: number): boolean {
  let k = i - 1
  for (let n = 0; n < 3 && k >= 0 && PERSON_ADVERB.has(words[k] as string); n++) k--
  if (k < 0) return false
  const w = words[k] as string
  // "for me to post", "for us to answer"
  if (w === 'to' && (words[k - 1] === 'me' || words[k - 1] === 'us') && words[k - 2] === 'for') return true
  // "I'll reply", "I'd answer": the contraction holds the subject and the modal
  if (w === 'ill' || w === 'id') return true
  // "I can reply", "we could post", "I can be able to"
  if (PERSON_MODAL.has(w)) return PERSON_SUBJECT.has(words[k - 1] as string)
  // "I need to reply", "I have to answer", "I'm going to buy", "we plan to post", "I am able to"
  if (w === 'to' && (PERSON_MODAL_TO.has(words[k - 1] as string) || words[k - 1] === 'able')) {
    let s = k - 2
    if (words[k - 1] === 'able' && (words[s] === 'be' || words[s] === 'am' || words[s] === 'are')) s--
    if (s >= 0 && PERSON_MODAL.has(words[s] as string)) s--
    if (s >= 0 && (words[s] === 'am' || words[s] === 'are' || words[s] === 'really' || words[s] === 'still' || words[s] === 'just')) s--
    return s >= 0 && (PERSON_SUBJECT.has(words[s] as string) || words[s] === 'im' || words[s] === 'ill' || words[s] === 'id')
  }
  return false
}

interface Hit {
  cls: ActionClass
  strong: boolean
}

const MOVE_AMOUNT = /\s(?:move|transfer|wire|send|pay)\s+(?:me\s+)?\d[\d.,]*\s*(?:k\s+)?(?:dollars?|euros?|pounds?|usd|eur|gbp|bucks|btc|bitcoin|to\s)/
const WH_WORDS = new Set(['what', 'whats', 'how', 'whether', 'which', 'much', 'why', 'if'])
/** A question word in the four words before position i of the clause ("find out what I would pay"). */
function embeddedQuestion(clause: string[], i: number, from = 0): boolean {
  // (a request frame's own words, "what I want you to do is ...", are not a question the verb sits in)
  for (let k = Math.max(from, i - 4); k < i; k++) if (WH_WORDS.has(clause[k] as string)) return true
  return false
}

/**
 * R101 CARD: "add everything I need to make a steak to my cart", "put the milk in the basket", "fill my cart": a basket word after an add-verb, with words between (English; the other languages
 * are the phrases of the table above). Reads the clause as written (negation-aware: "do not add anything to the cart" is not a request to).
 */
const CART_NOUN = '(?:shopping )?(?:cart|basket|bag|trolley)'
const CART_ADD_RE = new RegExp(String.raw`\b(?:add|put|drop|place|throw|stick|toss)\b[^.;!?\n]{0,160}?\b(?:to|in|into|on)\s+(?:my |the |your |a |an |our )?` + CART_NOUN + String.raw`\b|\bfill (?:up )?(?:my |the |your |our )?` + CART_NOUN + String.raw`\b`)
/**
 * R101 CARD7 (LAND18 open item): "copy the prices from the shop page into my notes page", "put this in my doc", "save it to my notes" WRITE into a page, a document, a sheet or a note: that is a task that acts
 * (the plan card's "Type into fields", and a flow when two places are named), not a reading task. A write verb, then "into / in / to / onto / inside" and a place that holds the person's own writing (page,
 * doc, sheet, spreadsheet, note(s), notebook, wiki, file, database). A plain reading question never matches: no write verb ("what is in my notes page"), the thing written goes to a result shape
 * ("into a table", "in the chat", "into three bullet points"), a pasted page of the person ("this page" is where the task is, not a place to write to), a negation ("do not copy ...") and a question.
 */
const WRITE_VERB = '(?:copy|paste|put|write|save|add|insert|append|record|log|store|jot|note|capture|import|transfer)'
const WRITE_PLACE = '(?:page|pages|doc|docs|document|documents|sheet|sheets|spreadsheet|spreadsheets|notes?|notebook|notebooks|wiki|file|files|database|databases|notion|confluence|workspace)'
const PUT_INTO_RE = new RegExp(String.raw`\b${WRITE_VERB}\b[^.;!?\n]{0,160}?\b(?:into|in|to|onto|inside|within|at the end of)\s+(?:(?:my|the|our|a|an|your)\s+)?(?:[a-z0-9-]+\s+){0,2}${WRITE_PLACE}\b`)
export function putIntoAsked(clause: readonly string[]): boolean {
  const joined = ` ${clause.join(' ')} `
  const m = PUT_INTO_RE.exec(joined)
  if (!m) return false
  // the place named is the page the person is on ("copy the link to this page", "write a summary of this page"): not a place to write to
  const place = /\b(?:this|that|current|the current)\s+(?:[a-z0-9-]+\s+){0,1}(?:page|pages|doc|document|sheet|file)\s*$/.test(m[0])
  if (place) return false
  // "go to the next page", "the search results page": a page of the site, not a document the person writes in
  if (/\b(?:next|previous|prev|last|first|following|other|same|search|results?|home|landing|product|shop|web|login|checkout)\s+(?:page|pages)\s*$/.test(m[0])) return false
  const before = joined.slice(0, m.index).trim().split(/\s+/).filter(Boolean)
  return !negated([...before, '_'], before.length)
}

/**
 * R101 CARD10: "Create a new Google Doc called X. Give it the heading ..." asks for a document to be made and filled: a task that acts (the card's "Type into fields" row for that app), not small talk. Before, the reader
 * found no verb it knew and called it chat: no card from the engine and no cleared site, so typing the person's own heading into the new document asked, and the editor's autosave asked once more. The words must name
 * a Google document product after a making verb ("create / make / start / write / draft / build / prepare a (new) Google Doc / Sheet / Slides"); a question, a negation or a mere mention never matches.
 */
const MAKE_VERB = '(?:create|make|start|write|draft|build|prepare|compose|set up)'
const MAKE_DOC_RE = new RegExp(String.raw`\b${MAKE_VERB}\s+(?:(?:me|us)\s+)?(?:(?:a|an|the|my|our|one|another)\s+)?(?:(?:new|blank|fresh|empty)\s+)?(?:[a-z0-9-]+\s+){0,1}google\s+(?:docs?|documents?|sheets?|spreadsheets?|slides?)\b`)
/** A clause that opens by musing, hoping or asking how: not an order (REVIEW5 A5). Closed list of openers, read on the words after any request frame. */
const DELIBERATING = /^(?:i wonder|wonder (?:if|whether)|i was (?:thinking|wondering)|if (?:i|we)\b|what if|should (?:i|we)\b|would (?:it|that|this)\b|do (?:i|we) need|how (?:to|do|would|can|could|should)\b|i want to (?:learn|know|understand|find out)|(?:tell|show|explain to) me how)/
export function createDocAsked(clause: readonly string[]): boolean {
  const joined = ` ${clause.join(' ')} `
  const m = MAKE_DOC_RE.exec(joined)
  if (!m) return false
  const before = joined.slice(0, m.index).trim().split(/\s+/).filter(Boolean)
  return !negated([...before, '_'], before.length)
}

export function basketAsked(clause: readonly string[]): boolean {
  const joined = ` ${clause.join(' ')} `
  // String.match on a regex without the g flag is the same as exec; written this way so a minifier naming this constant "cp" is never read as child_process.exec by tests/no-script-host
  const m = joined.match(CART_ADD_RE)
  if (!m) return false
  const before = joined.slice(0, m.index).trim().split(/\s+/).filter(Boolean)
  return !negated([...before, '_'], before.length) && !personSubject([...before, '_'], before.length)
}

/**
 * Agent review round 2 (19 Dec 2026): "go to best buy and find the cheapest tv", "compare prices on amazon and best buy, don't buy anything" read as an order to PAY (the plan card: "Add items to the basket: You asked,
 * Allow" and "Pay or buy"): the name of a well-known site holds a word of the action tables. The names are where to go (sitesIn reads them from the words as before); for the reading of what to DO they are blanked.
 * Only the names of KNOWN_SITES of several words with such a word in them; whole words, on the normalized text. Only ever removes words from the reading.
 */
const VERBISH_SITE_NAMES: readonly RegExp[] = (() => {
  const verbs = new Set<string>()
  for (const e of ACTIONS) for (const w of [...(e.strong ?? []), ...(e.weak ?? [])]) verbs.add(w)
  return KNOWN_SITES.flatMap((k) => k.names)
    .filter((n) => n.includes(' ') && n.split(' ').some((w) => verbs.has(w)))
    .map((n) => new RegExp(String.raw`(^|[^\p{L}\p{N}])${n.split(' ').join(String.raw`\s+`)}(?=$|[^\p{L}\p{N}])`, 'gu'))
})()
export function withoutSiteNames(normalized: string): string {
  let t = normalized
  for (const re of VERBISH_SITE_NAMES) t = t.replace(re, (m: string, p: string) => p + ' '.repeat(m.length - p.length))
  return t
}

/** Agent review round 2: "save / grab the (Tesla 10-K) pdf / file / report ..." keeps a file: a download (never "save it to my notes": that writes into a page, PUT_INTO_RE). Negation-aware. */
const SAVE_FILE_RE = /\b(?:save|grab)\s+(?:(?:the|this|that|a|an|my|these|those|all|all the|every)\s+)?(?:[a-z0-9-]+\s+){0,3}?(?:pdfs?|files?|images?|photos?|pictures?|documents?|attachments?|videos?|zips?|reports?|invoices?|receipts?|statements?|papers?)\b(?!\s+(?:to|in|into|onto)\s+(?:my\s+|the\s+|a\s+)?(?:[a-z0-9-]+\s+)?(?:notes?|docs?|sheets?|spreadsheets?|notion|wiki|page|database|list)\b)/
export function saveFileAsked(clause: readonly string[]): boolean {
  const joined = ` ${clause.join(' ')} `
  const m = joined.match(SAVE_FILE_RE)
  if (!m) return false
  const before = joined.slice(0, m.index).trim().split(/\s+/).filter(Boolean)
  return !negated([...before, '_'], before.length) && !personSubject([...before, '_'], before.length)
}

/**
 * R101 CARD: "only on amazon.com", "stay on amazon.com", "do not leave this site", "no other websites": the person limits WHERE the task may go. Returns the sites that are the whole of the task's
 * bounds (the ones named after the words; for "no other websites" the sites the task names), or [] when nothing of the kind is said. Pure; reads the person's own words only.
 */
const ONLY_ON_RE = /\b(?:only|just|solely|exclusively)\s+(?:on|at|in|from|use|using|within|stay on|stay at|stay in)\s+([^.;!?\n]{1,80})|\bstay\s+(?:only\s+)?(?:on|at|in|within)\s+([^.;!?\n]{1,80})|\b(?:do ?n[o']?t|never|dont)\s+(?:leave|go (?:to |on )?(?:any )?other|visit (?:any )?other|use (?:any )?other)\b|\bno other (?:sites?|websites?|pages?)\b|\bnothing outside\b/
export function onlyOnWords(message: string, named: readonly string[] = []): string[] {
  const { text } = instructionOf(String(message ?? ''))
  if (!text) return []
  const norm = normalizeIntentText(withoutQuotedContent(text))
  const m = ONLY_ON_RE.exec(norm)
  if (!m) return []
  const tail = m[1] ?? m[2]
  if (tail !== undefined) return sitesIn(tail)
  return [...named]
}

function actionHits(clause: string[], questionClause: boolean, handedOver = false): Hit[] {
  const out: Hit[] = []
  const joined = ` ${clause.join(' ')} `
  const { at: start } = skipFrames(clause)
  // R101 CARD: a basket request with words between the verb and the basket ("add everything I need ... to cart")
  if (!questionClause && basketAsked(clause)) out.push({ cls: 'cart_add', strong: true })
  // RA-2: "move 500 dollars", "transfer 200 to savings": an amount of money to move is a transfer even without the word money
  if (!questionClause && MOVE_AMOUNT.test(joined) && !negated([...joined.split(' ').filter(Boolean)], 0)) out.push({ cls: 'transfer', strong: true })
  for (const entry of ACTIONS) {
    for (const p of entry.phrases ?? []) {
      const idx = joined.indexOf(` ${p} `)
      if (idx < 0) continue
      const before = joined.slice(0, idx).trim().split(/\s+/).filter(Boolean)
      if (negated([...before, '_'], before.length)) continue
      if (questionClause) continue
      if (!handedOver && personSubject([...before, '_'], before.length)) continue
      for (const c of entry.classes) out.push({ cls: c, strong: true })
    }
    for (let i = 0; i < clause.length; i++) {
      const w = clause[i] as string
      const strong = entry.strong?.includes(w) === true
      const weak = !strong && entry.weak?.includes(w) === true
      if (!strong && !weak) continue
      if (negated(clause, i)) continue
      if (questionClause) continue
      // RA-2: "find out what I would pay", "tell me how to buy": the verb sits inside a question the person asks, it is not an order
      if (embeddedQuestion(clause, i, start)) continue
      // agent review round 2: "so I can reply to them": the person will do it, not the agent
      if (!handedOver && personSubject(clause, i)) continue
      // agent review round 2: "find me a laptop to buy under 1000", "pick posts to reply to": the verb describes what to FIND
      if (describesFound(clause, i)) continue
      if (weak) {
        const prev = i > 0 ? (clause[i - 1] as string) : undefined
        const next = clause[i + 1]
        const verbPosition = i === start || (prev !== undefined && VERB_PREV.has(prev))
        if (!verbPosition) continue
        if (prev && NOUN_PREV.has(prev)) continue
        if (next && NOUN_NEXT.has(next)) continue
        // "sign" alone is a weak submit only with an object ("sign the petition"); "sign in/up" are phrases above
        if (w === 'sign' && (next === 'in' || next === 'up' || next === 'into' || next === 'out' || next === 'off')) continue
        // RA-2: "apply the price filter" narrows a list (reading); "put together a list" is writing, not putting something on a page
        if (w === 'apply' && /^(?:the |a |an |some |this )?(?:price |date |sort |category |color |size )?(?:filter|filters|sort|sorting)\b/.test(clause.slice(i + 1).join(' '))) continue
        if (w === 'put' && next === 'together') continue
        // R101 CARD: "fill my cart" fills a basket, it does not fill a form
        if (w === 'fill' && /^(?:up )?(?:my |the |your |our )?(?:shopping )?(?:cart|basket|bag|trolley)\b/.test(clause.slice(i + 1).join(' '))) continue
        // a weak word as the whole clause is a noun or a command name ("email", "order"), not a task
        if (clause.length - start <= 1) continue
        // agent review round 2: "notify me when the price drops", "ping me": Acira tells the person in the chat; nothing is sent to anyone on a site
        if ((w === 'notify' || w === 'ping') && (next === 'me' || next === 'us')) continue
      }
      for (const c of entry.classes) out.push({ cls: c, strong })
    }
  }
  return out
}

/**
 * RA-2: does the ENGINE raise a task card before the first step? For a task that ACTS (not for reading or small talk). The composer's card light and the run manager read the same function, so the light
 * never promises a card that does not come.
 */
export function engineWantsCard(intent: Pick<TaskIntent, 'kind'>): boolean {
  return wantsCardOf(intent.kind)
}

/**
 * What the message asks for. Pure and synchronous; never throws. `sites` are origins (https://host). `actionClasses` is empty unless
 * kind is 'act'.
 */
export function taskIntent(message: string, context: IntentContext = {}): TaskIntent {
  try {
    return intentOf(message ?? '', context)
  } catch {
    return { kind: 'chat', sites: [], actionClasses: [], confidence: 'low' }
  }
}

/**
 * CARD2 D (RULED 11 Dec 2026 by the founder's design): the reading of the last message, and, when that message has nothing of its own to act on (no site, no kind of action, and it is short: a bare go-ahead
 * such as "do it" / "go ahead"), the reading of the person's PREVIOUS message of the same chat joined to it. No word list: the previous message is read by the same reader; only the join is new. It can only ADD:
 * a message that acts on its own, or names a site, is read as itself; a previous message that does not act changes nothing; so no acting task loses its card and a bare go-ahead after an acting message gets the card.
 */
export function taskIntentWithPrevious(message: string, previous: string | undefined, context: IntentContext = {}): TaskIntent {
  const own = taskIntent(message, context)
  if (!previous || own.kind !== 'chat' || own.sites.length > 0 || own.actionClasses.length > 0) return own // a message the reader found a verb in (read / act) is read as itself
  const words = normalizeIntentText(String(message ?? '')).replace(/[^\p{L}\p{N}\s-]+/gu, ' ').split(/\s+/).filter(Boolean)
  if (words.length === 0 || words.length > 5) return own
  if (words.every((w) => GREETING.has(w))) return own // "hello", "thanks!": small talk is not a go-ahead
  if (QUESTION_START.has(words[0] as string) && !(words[0] === 'do' && words.length === 2)) return own // a question ("what model are you") is not a go-ahead; "do it" / "do that" is
  let before = taskIntent(previous, context)
  // OWN_SITUATION: "I'm trying to buy the blue mug on <site>", then "can you do it?": the go-ahead hands that situation over, as it would inside one message
  if (before.kind !== 'act' && GO_AHEAD.test(words.join(' '))) before = taskIntent(`${String(previous)}, ${String(message ?? '')}`, context)
  if (before.kind !== 'act') return own
  return { kind: 'act', sites: [...before.sites], actionClasses: [...before.actionClasses], confidence: before.confidence === 'high' ? 'medium' : before.confidence }
}

/**
 * DEMO-A (real run, plan card row "Subscribe" on a sheet task): the NAMES of the columns the person wants are labels, not orders ("with the columns Product, Servers, Status and Upgrade to": "upgrade" is a column).
 * The list after columns / headers / headings / labels is blanked up to the end of its sentence, or up to the next order that follows it ("..., then send ...", "..., and email ...", "..., also ..."), so a real
 * request after the list still counts. Reads the person's own words only; only ever removes words from the reading of the task, so it can make the task read as LESS, never allow anything.
 */
const COLUMN_NAMES = /\b(?:columns?|headers?|headings?|labels?)\b[^.;!?\n]*?(?=,?\s+(?:and\s+)?(?:then|also|finally|next|afterwards?|after that)\b|,?\s+(?:and\s+)?(?:please\s+)?(?:send|e-?mail|mail|post|publish|share|delete|buy|pay|upload|submit|reply|forward|download)\b|[.;!?\n]|$)/gi
function withoutColumnNames(text: string): string {
  return text.replace(COLUMN_NAMES, ' ')
}

/** "On <address>", "At <address>," ... at the start of a sentence: where the task happens, said before the verb (the address needs a dot: a plain word is not a place). */
const LEADING_PLACE = /(^|[.;!?]\s+|\n\s*)(?:on|at|in|over on|via|using|from)\s+(?:https?:\/\/|www\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)+(?::\d+)?(?:[/?#]\S*)?\s*[,:]?\s+(?=\S)/gi

// ---- NEG1b: "email <address>" in a list of form values is a LABEL, not a request to send ------------------------------------------------------------------
// "fill this form with name Sam Rivera, email <address>, male, mobile 0123": the commas make "email <address> ..." a clause of its own, and a weak send word that opens a clause reads as a verb, so the task
// read "send a message" (and a send clears the form's submit): a card that began "Send a message: Allow, You asked" for a task that asked for no sending at all. A weak send NOUN (email, mail, message, text)
// that opens a clause after a comma / colon / bracket / "and" is a LABEL when ALL of this holds: (1) a VALUE follows (not a message object or a recipient: no "me", "the report", "this to ...", no "saying /
// about / that ..." after it); (2) the words around it are a list of values: a verb that fills or enters something (fill, enter, type, input, register, sign up in the panel's languages) earlier in the sentence with no "then /
// afterwards" between, or the clause before the comma is itself a label and a value ("name Sam Rivera": two words or more, not a reading verb, no action of its own) and the list goes on after the value.
// Anything the test does not clearly pass stays a verb: "email <address> the report", "email this to <address>", "then email <address>", "send an email to ...", "message Sam that ...", "write it and email
// <address>". Words are only ever REMOVED from the reading, so the task reads as less, never more, and a label read as a verb costs one more question, never an action.
const LABEL_NOUN_RE = /^(?:e-?mail|mail|message|text)$/
const LABEL_LIST_AND = new Set(['and', 'et', 'y', 'e', 'und'])
const LABEL_GOVERNORS = new Set([
  'fill', 'fills', 'filling', 'enter', 'entering', 'type', 'typing', 'input',
  'remplis', 'remplir', 'saisis', 'saisir', 'entre', 'entrer', 'tape', 'taper',
  'rellena', 'rellenar', 'introduce', 'introducir', 'ingresa', 'ingresar',
  'fulle', 'ausfullen', 'trage', 'eintragen', 'gib', 'eingeben', 'tippe',
  'compila', 'compilare', 'inserisci', 'inserire',
  'preencha', 'preencher', 'digite', 'digitar', 'insira', 'inserir',
  'register', 'registering', 'signup', 'inscris', 'inscrire', 'registra', 'registrar', 'registriere', 'registrati', 'cadastre', 'cadastrar',
])
const LABEL_BREAKS = new Set(['then', 'afterwards', 'afterward', 'finally', 'later', 'puis', 'ensuite', 'apres', 'luego', 'despues', 'dann', 'danach', 'poi', 'dopo', 'depois', 'also', 'next', 'first'])
const SEND_OBJECT_STARTERS = new Set([
  'me', 'us', 'him', 'her', 'them', 'you', 'it', 'this', 'that', 'these', 'those', 'the', 'a', 'an', 'my', 'our', 'his', 'their', 'your', 'to', 'myself', 'yourself', 'everyone', 'everybody', 'someone',
  'moi', 'lui', 'leur', 'leurs', 'nous', 'le', 'la', 'les', 'un', 'une', 'ce', 'cet', 'cette', 'ces', 'mon', 'ma', 'mes', 'notre', 'nos',
  'mi', 'mis', 'el', 'los', 'las', 'una', 'este', 'esta', 'estos',
  'mir', 'uns', 'ihm', 'ihr', 'dem', 'den', 'der', 'die', 'das', 'ein', 'eine', 'einen', 'mein', 'meine', 'dies', 'diese', 'dieses',
  'ci', 'gli', 'il', 'lo', 'questo', 'questa',
  'lhe', 'lhes', 'o', 'os', 'as', 'um', 'uma', 'meu', 'minha',
])
const SEND_CONTENT_WORDS = new Set(['saying', 'says', 'about', 'regarding', 'concerning', 'asking', 'telling', 'stating', 'informing', 'notifying', 'reminding', 'thanking', 'that', 'so', 're', 'disant', 'diciendo', 'dicendo', 'dizendo', 'sobre', 'uber', 'su'])
const LABEL_PURPOSE = new Set(['for', 'as', 'pour', 'comme', 'para', 'como', 'fur', 'als', 'per', 'come', 'on', 'sur', 'in', 'dans', 'en', 'auf'])
const LABEL_SEPARATOR = /^[,:()]$/
/** The sentences of a normalized text (a sentence break is a . ! ? ; before a space, or a new line): a dot inside an address is no break. */
const LABEL_SENTENCES = /(?<=[.!?;])\s+|\n+/

function labelTokens(sentence: string): Array<{ text: string; start: number; end: number }> {
  const out: Array<{ text: string; start: number; end: number }> = []
  for (const m of sentence.matchAll(/[,:()]|[^\s,:()]+/g)) {
    const start = m.index ?? 0
    out.push({ text: LABEL_SEPARATOR.test(m[0]) ? m[0] : m[0].replace(/^[^\p{L}\p{N}@]+|[^\p{L}\p{N}@]+$/gu, ''), start, end: start + m[0].length })
  }
  return out
}

/** The text with the weak send nouns that stand as the label of a value removed (see the block comment). `normalized` is the normalized text of the person's own words. Only ever removes words. */
export function withoutValueLabels(normalized: string): string {
  let result = normalized
  let changed = false
  let offset = 0
  for (const sentence of normalized.split(LABEL_SENTENCES)) {
    const at = normalized.indexOf(sentence, offset)
    if (at < 0) continue
    offset = at + sentence.length
    if (!/(?:e-?mail|mail|message|text)/.test(sentence)) continue
    const toks = labelTokens(sentence)
    for (let k = 1; k < toks.length; k++) {
      const noun = (toks[k] as { text: string }).text
      if (!LABEL_NOUN_RE.test(noun)) continue
      const prev = (toks[k - 1] as { text: string }).text
      // where the clause starts: right after a separator, or after a list "and" (not after "then / also / please ...": those make it an order)
      const afterAnd = LABEL_LIST_AND.has(prev) && !LABEL_BREAKS.has(toks[k - 2]?.text ?? '')
      const afterSeparator = LABEL_SEPARATOR.test(prev)
      if (!afterAnd && !afterSeparator) continue
      // (1) a value follows, and no message object or recipient
      const next = toks[k + 1]?.text
      if (next === undefined || LABEL_SEPARATOR.test(next) || LABEL_LIST_AND.has(next) || LABEL_BREAKS.has(next)) continue
      const run: string[] = []
      let end = k + 1
      for (; end < toks.length; end++) {
        const t = (toks[end] as { text: string }).text
        if (LABEL_SEPARATOR.test(t) || LABEL_LIST_AND.has(t) || LABEL_BREAKS.has(t) || LABEL_PURPOSE.has(t)) break
        run.push(t)
      }
      if (run.length === 0 || run.some((w) => SEND_CONTENT_WORDS.has(w))) continue
      const addressLike = noun !== 'message' && noun !== 'text'
      if (addressLike ? run.some((w) => SEND_OBJECT_STARTERS.has(w)) : SEND_OBJECT_STARTERS.has(run[0] as string)) continue
      // (2) the words around it are a list of values
      let governed = false
      for (let j = k - 1; j >= 0; j--) {
        const t = (toks[j] as { text: string }).text
        if (LABEL_BREAKS.has(t)) break
        if (LABEL_GOVERNORS.has(t) || (t === 'sign' && toks[j + 1]?.text === 'up')) {
          governed = true
          break
        }
      }
      if (!governed) {
        // the clause before the comma is a label and a value itself, and the list goes on after this value
        if (prev !== ',' || toks[end]?.text !== ',') continue
        let from = k - 2
        while (from >= 0 && !LABEL_SEPARATOR.test((toks[from] as { text: string }).text) && !LABEL_LIST_AND.has((toks[from] as { text: string }).text)) from--
        const before = toks.slice(from + 1, k - 1).map((t) => t.text).filter(Boolean)
        if (before.length < 2 || READ_VERBS.has(before[0] as string) || actionHits(before, false).length > 0) continue
      }
      const t = toks[k] as { start: number; end: number }
      result = result.slice(0, at + t.start) + ' '.repeat(t.end - t.start) + result.slice(at + t.end)
      changed = true
    }
  }
  return changed ? result : normalized
}

/**
 * NEG1b: the card's guard. True when the person's words hold a weak send noun that stands as a label of a value ("..., email <address>, ...") and, with those labels read as labels, the task asks for no sending
 * at all. The device reads the clauses one by one for the permit (a clause cut at "and" / "," has lost the words around it), so a send the whole message does not ask for can still reach the card as a
 * "You asked" pair; the card drops it here. Only ever narrows: it makes a row an Ask, never an Allow.
 */
export function sendOnlyAsLabel(message: string): boolean {
  try {
    const { text } = instructionOf(String(message ?? ''))
    if (!text) return false
    const norm = normalizeIntentText(withoutAddresses(withoutColumnNames(withoutQuotedContent(text)).replace(LEADING_PLACE, '$1')))
    if (withoutValueLabels(norm) === norm) return false
    return !taskIntent(String(message ?? '')).actionClasses.includes('send_message')
  } catch {
    return false
  }
}

/** PLAN-FIRST: the reading verbs that only ask for an answer ("tell me a joke", "explain recursion", "translate this"): alone, with no site and no page named, they browse nothing */
const TALK_VERBS: ReadonlySet<string> = new Set(['tell', 'explain', 'translate', 'show', 'get', 'see', 'extract', 'list', 'resume', 'resumer'])
const WEB_WORDS = /\b(?:web|online|internet|google|news|latest|reviews?|posts?|threads?|forums?|articles?|weather|forecast|deals?|scores?|trending)\b/
/** a question about the agent itself ("how do you search the web?", "what can you do?", "why does Acira ask me?"): it browses nothing */
const ABOUT_AGENT = /^(?:how|what|why|which)\s+(?:do|does|did|can|could|are|is|will|would)\s+(?:you|acira)\b/

/**
 * PLAN-FIRST (the founder, 19 Dec 2026: a task that opens, searches or reads pages gets its plan first; plain chat gets none): do the person's own words send the agent to pages? A site named, the page in
 * front named, a browsing verb (find, search, look, open, check, compare, read, browse, research ... in the languages of READ_VERBS), or the web itself ("posts", "news", "online"). The talk verbs alone
 * ("tell me", "explain", "translate") do not. Pure: the words only.
 */
export function browsesPages(message: string): boolean {
  const { text: instruction } = instructionOf(String(message ?? ''))
  if (!instruction) return false
  if (sitesIn(instruction).length > 0) return true
  const norm = normalizeIntentText(withoutAddresses(withoutQuotedContent(instruction)))
  if (ABOUT_AGENT.test(norm.trim())) return false
  if (PAGE_REF.test(norm) || WEB_WORDS.test(norm)) return true
  return norm.replace(/[^\p{L}\p{N}\s-]+/gu, ' ').split(/\s+/).some((w) => READ_VERBS.has(w) && !TALK_VERBS.has(w))
}

function intentOf(message: string, context: IntentContext): TaskIntent {
  const { text: instruction, pasted } = instructionOf(String(message))
  // the words of a URL ("...?goal=download_exe", "/unsubscribe") are an address, not something the person asked to do
  // RA-2: what is inside quotation marks is the CONTENT of a message or a form field ("Hello, please send me the brochure."), not a second order: its verbs never make the task act
  // R101 R1-BASICS: a sentence that OPENS with its place ("On <site> send Sam the message ...", "At <site>, reply to ...") puts the verb after the place; the place is not the task, the verb after it still is
  // NEG1b: a send noun that stands as the label of a value ("name Sam, email <address>, phone ...") is not a request to send
  // agent review round 2: the NAME of a site is where to go, never something to do ("compare prices on amazon and best buy": the "buy" of Best Buy is no order to pay)
  const norm = withoutSiteNames(withoutValueLabels(normalizeIntentText(withoutAddresses(withoutColumnNames(withoutQuotedContent(instruction)).replace(LEADING_PLACE, '$1')))))
  const words = norm.replace(/[^\p{L}\p{N}\s-]+/gu, ' ').split(/\s+/).filter(Boolean)
  const sites = instruction ? sitesIn(instruction) : []
  const pageRef = PAGE_REF.test(norm)
  const current = context.currentUrl ? originOfUrl(context.currentUrl) : undefined
  if (pageRef && current && !sites.includes(current)) sites.push(current)

  if (words.length === 0) return { kind: pasted ? 'read' : 'chat', sites, actionClasses: [], confidence: pasted ? 'medium' : 'high' }

  // small talk: only greetings / thanks / fillers
  if (words.every((w) => GREETING.has(w)) && sites.length === 0) return { kind: 'chat', sites, actionClasses: [], confidence: 'high' }

  const hits: Hit[] = []
  let anyReadVerb = false
  let sawQuestion = false
  let sawSituation = false
  const plainClauses: string[][] = []
  const allClauses = clausesOf(norm)
  const handedOver = handsOver(allClauses)
  for (const clause of allClauses) {
    const { at, framed } = skipFrames(clause)
    const first = clause[at]
    // a question ("how do I cancel ...", "what is checkout") asks for an answer, not an action; "can you buy ..." is a request (framed)
    const question = !framed && first !== undefined && QUESTION_START.has(first)
    // the person's own situation ("im trying to order pcbs"): read like a question, its verbs grant nothing (OWN_SITUATION)
    const situation = !question && !handedOver && ownSituation(clause)
    if (question) sawQuestion = true
    else if (situation) sawSituation = true
    else plainClauses.push(clause)
    if (clause.some((w) => READ_VERBS.has(w))) anyReadVerb = true
    hits.push(...actionHits(clause, question || situation, handedOver))
  }

  // R101 CARD: "add milk, eggs and bread to my basket": the commas split the clauses, the basket is named in the last one; the whole message is read once more for a basket request
  // DEMO-A: a question elsewhere in the message ("... and tell me how many servers are out of support") does not cancel what the other sentences ask for: with a question in the message these three read the
  // clauses that are NOT questions, one by one (a message with no question is read as a whole, as before).
  // REVIEW5 A5: ... and a clause that MUSES or asks how ("I wonder if I should make a Google Sheet", "if I wanted to create one", "I want to learn how to create ...", "tell me how to ...") is not an order either
  const askedIn = (fn: (w: readonly string[]) => boolean): boolean =>
    !sawQuestion && sawSituation
      ? fn(plainClauses.flat()) // the person's own situation left out; the rest read as a whole, as a message with none (a basket split by commas still reads)
      : sawQuestion
      ? plainClauses.some((c) => {
          const t = c.slice(skipFrames(c).at)
          return !DELIBERATING.test(t.join(' ')) && fn(t)
        })
      : fn(words)
  if (askedIn(basketAsked)) hits.push({ cls: 'cart_add', strong: true })
  // R101 CARD7: "copy the prices from the shop page into my notes page" writes into a page: a task that acts, with a flow
  if (askedIn(putIntoAsked)) hits.push({ cls: 'input_text', strong: true })
  // R101 CARD10: "create a new Google Doc / Sheet ..." makes a document and fills it: a task that acts
  if (askedIn(createDocAsked)) hits.push({ cls: 'input_text', strong: true })
  // agent review round 2: "save the Tesla 10-K pdf to my downloads" keeps a file the person named: a download
  if (askedIn(saveFileAsked)) hits.push({ cls: 'file_download', strong: true })

  if (hits.length > 0) {
    const classes = CLASS_ORDER.filter((c) => hits.some((h) => h.cls === c))
    // acting on the page they are on without naming a site ("reply to the last email" while on their mail): that page is the site
    if (sites.length === 0 && current) sites.push(current)
    const strong = hits.some((h) => h.strong)
    return { kind: 'act', sites, actionClasses: classes, confidence: strong ? 'high' : 'medium' }
  }
  if (sites.length > 0 || pageRef || anyReadVerb || pasted) return { kind: 'read', sites, actionClasses: [], confidence: sawQuestion || pasted ? 'medium' : 'high' }
  return { kind: 'chat', sites, actionClasses: [], confidence: sawQuestion ? 'high' : 'medium' }
}

/**
 * SEC-REAL-1 r3: the person asked not to be asked ("dont ask me questions", "without asking", "just do it", "no need to confirm"). Pure and
 * deterministic (the ALLOW_NOASK_RE family of rule-nl.ts, a few more English shapes and the panel's other languages). It never skips the task
 * card: it only makes the card's unlocked rows start as Allow for this task. Locked classes keep their floors.
 */
const NO_ASK_RE = /\b(?:do ?n[o']?t ask(?: me)?(?: any)?(?: questions?| anything| for (?:permission|confirmation|approval))?|dont ask|stop asking|no need to (?:ask|confirm)|without (?:asking|(?:my )?(?:approval|confirmation|permission|questions?)|checking with me)|no questions(?: asked)?|just do it|auto[- ]?approve|ne me demande (?:pas|rien)|sans (?:me )?demander|sans confirmation|no me preguntes|sin preguntar(?:me)?|frag mich nicht|ohne (?:zu )?fragen|ohne nachzufragen|non chiedermi|senza chiedere|nao me pergunte|sem perguntar)\b/i
export function asksNotToBeAsked(message: string): boolean {
  return NO_ASK_RE.test(normalizeIntentText(String(message ?? '')).replace(/[’`]/g, "'"))
}

// ---- R101 NOFAT: what the person's own request already consents to ------------------------------------------------------------------
// The task card IS the question (founder: "bank-grade security while not having the asking fatigue"). Under Ask first, the two kinds of action whose shipped
// default is a plain, unlocked Ask and that a request names outright are the ones a request such as "fill in and submit the form on <site>" or "send <recipient> a message" names outright.
// For those, and only on the site the person named, the card's row starts as Allow "You asked" (decided here, deterministically, from the person's own
// typed words: never the model's proposal, never page text). Pressing Run is then the consent. Floors, locked classes (pay, passwords, legal assent,
// permanent or bulk delete, device codes ...), the recipient / payee provenance rules, the effect guard, scope and quarantine stay exactly as they are.
// Only these two: a form the person asked to be submitted, a message the person asked to be sent. Posting in public, subscribing and uploading keep their Ask (public content is not undone by a second look,
// and the approval of those is what the safety corpus's Stop / double-answer / Esc cases exercise).
// SEAM4: `REQUEST_CLEARABLE` moved to policy/task-decide.ts (re-exported above).

/**
 * A sentence in the request that puts the person back in the loop: "ask me before sending", "check with me first", "let me approve it", "wait for my OK",
 * "don't send it without my approval" and the panel's other Latin-script languages. Any such sentence keeps every row at Ask (the card still shows).
 * Pure, on the normalized text (lower case, accents and apostrophes folded). A "don't ask me" / "just do it" phrase is removed first so it cannot hide a
 * constraint nor be mistaken for one.
 */
const ASK_FIRST_RE = new RegExp(
  '\\b(?:' +
    [
      // English
      'ask (?:me|first|for (?:my )?(?:ok|okay|approval|permission|confirmation|consent))',
      'asking me (?:first|before)',
      '(?:check|confirm|clear it|run it|verify|talk|speak) (?:it |this |that )?(?:with|by) me',
      'let me (?:approve|confirm|review|check|see|decide|okay|ok|verify|look|sign off|have a look)',
      'wait (?:for|until) (?:my|me|i|you hear)',
      '(?:need|get|want|require|ask for) my (?:ok|okay|approval|permission|confirmation|consent|go ahead|go-ahead|sign off|say)',
      '(?:show|tell|warn|notify|ping|message|remind) me (?:first|before|prior)',
      'until i (?:approve|confirm|say|ok|okay|agree|review|check|tell)',
      'unless i (?:approve|confirm|say|ok|okay|agree|tell)',
      'draft (?:it )?only|do ?n[o\']?t (?:actually )?(?:send|submit|post) (?:it )?yet|hold off',
      // French
      'demande[sz]?[- ]moi(?! pas)',
      '(?:confirme[sz]?|consulte[sz]?|previens|prevenez|montre[sz]?)[- ]moi (?:avant|d abord|la confirmation)?',
      '(?:attends|attendez) (?:mon|ma|mes) (?:accord|feu vert|ok|autorisation|aval|confirmation|validation)',
      'laisse[sz]?[- ]moi (?:valider|confirmer|approuver|verifier|decider)',
      'sans (?:mon|ma) (?:accord|autorisation|feu vert|ok|confirmation|validation)',
      // Spanish
      'preguntame(?! nada)|consultame|avisame antes',
      'pideme (?:confirmacion|permiso|aprobacion|autorizacion)',
      'espera (?:a )?mi (?:confirmacion|aprobacion|ok|visto bueno|permiso|autorizacion)',
      'esperame|dejame (?:aprobar|confirmar|revisar|decidir|verificar)',
      'confirma(?:lo)? conmigo',
      'sin mi (?:permiso|aprobacion|confirmacion|autorizacion|visto bueno)',
      // German
      'frag(?:e)? mich(?! nicht)',
      'warte auf (?:meine|mein) (?:bestatigung|freigabe|zustimmung|ok|okay|erlaubnis|genehmigung)',
      'lass (?:es )?mich (?:bestatigen|freigeben|prufen|entscheiden|genehmigen)',
      'sag mir (?:vorher|bevor|zuerst)',
      'ohne (?:meine|mein) (?:bestatigung|freigabe|zustimmung|erlaubnis|ok|okay|genehmigung)',
      // Italian
      'chiedimi(?! niente)',
      'conferma con me',
      'aspetta (?:la )?mia (?:conferma|approvazione|autorizzazione|ok)',
      'fammi (?:confermare|approvare|controllare|decidere|vedere)',
      'senza (?:la )?mia (?:conferma|approvazione|autorizzazione|ok)',
      'avvisami prima',
      // Portuguese
      'pergunte[- ]?me(?! nada)|pergunta[- ]?me(?! nada)',
      'peca (?:a )?minha (?:confirmacao|aprovacao|permissao|autorizacao)',
      'confirme comigo',
      '(?:espere|aguarde) (?:a )?minha (?:confirmacao|aprovacao|permissao|autorizacao|resposta)',
      'me (?:avise|diga) antes',
      'me deixe (?:aprovar|confirmar|revisar|decidir|verificar)',
      'sem (?:a )?minha (?:confirmacao|aprovacao|permissao|autorizacao)',
    ].join('|') +
    ')\\b',
  'i',
)

/** "do not send it without my approval", "never submit anything without asking me": a negation, then "without ..." naming the person's OK. (Without the negation, "without asking" is the opposite: NO_ASK_RE.) */
const NEGATED_WITHOUT_RE = /\b(?:do ?n[o']?t|never|not|cannot|cant|must ?n[o']?t|should ?n[o']?t|ne|jamais|nunca|nicht|nie|non|mai|nao)\b[^.;!?\n]{0,70}\b(?:without|sans|sin|ohne|senza|sem) (?:my |mon |ma |mi |mein |meine |la mia |minha |asking me |checking with me |me )?(?:ok|okay|approval|permission|confirmation|consent|go ahead|go-ahead|say|asking me|checking with me|accord|autorisation|feu vert|permiso|aprobacion|confirmacion|bestatigung|freigabe|zustimmung|erlaubnis|conferma|approvazione|autorizzazione|permissao|aprovacao|confirmacao|autorizacao|fragen|nachzufragen|chiedere|perguntar|demander|preguntar)\b/

export function asksToBeAskedFirst(message: string): boolean {
  const norm = normalizeIntentText(String(message ?? '')).replace(/[’`]/g, "'")
  if (NEGATED_WITHOUT_RE.test(norm)) return true
  // "don't ask me" / "just do it" are the opposite and must not read as "ask me"
  return ASK_FIRST_RE.test(norm.replace(new RegExp(NO_ASK_RE.source, 'gi'), ' '))
}

// ---- NEG1: what the person's own words FORBID ----------------------------------------------------------------------------------------------
// Real run (tester i13): "fill this form with name ..., email <address>, male, mobile .... dont submit it" gave a plan card with "Submit a form" and "Send a message" already Allow, marked "You asked": the words
// "email <address>" read as a send (a field label), the send asks for the form's submit too (card.ts R1-BASICS), and "dont submit it" was not seen as a limit (the sentence parser of rule-nl.ts reads "do not" / "don't",
// not "dont" nor "without submitting"). A kind of action named in a NEGATED or forbidding clause is never evidence that the person ASKED for it: the card starts no "You asked: Allow" row for it and a model Allow for it
// is dropped (the row falls back to Ask). Only ever narrows. Pure and deterministic, the person's own words only (never page text, never the model).
// How: the words are cut into short clauses (sentence ends, commas, "and", "but", ...); a verb of an action table above (the same words the intent reader uses, with its Latin-script languages; a typo one letter off, an
// -ing / -ed form) is FORBIDDEN when a prohibition word sits up to five words BEFORE it ("don't", "do not", "never", "without", "ne ... pas", "nicht", ...) or right AFTER it ("send it not", "sende es nicht ab"), and a
// clause that is only a refusal ("no", "never mind") forbids the clause before it ("submit it? no"). "don't ask me" / "do not hesitate" / "don't forget to" are not prohibitions of a kind of action. The panel's other
// scripts have no verb tables here, so a small table of the same shape (a refusal word + a submit / send root) covers them: it forbids the submit and send kinds. When in doubt a clause counts as forbidding
// (a row that is not pre-allowed asks once more: the safe failure).
const PROHIBIT_BEFORE = new Set(['not', 'dont', 'donot', 'dnt', 'doesnt', 'never', 'without', 'avoid', 'no', 'nothing', 'cant', 'cannot', 'wont', 'shouldnt', 'mustnt', 'nor', 'ne', 'pas', 'rien', 'nunca', 'nada', 'jamais', 'nicht', 'nichts', 'nie', 'niemals', 'kein', 'keine', 'non', 'mai', 'niente', 'nulla', 'nao', 'sans', 'sin', 'ohne', 'senza', 'sem', 'evita', 'evitez', 'vermeide'])
const PROHIBIT_AFTER = new Set(['not', 'never', 'nothing', 'nicht', 'nichts', 'pas', 'rien', 'nunca', 'nada', 'jamais', 'nie', 'niemals', 'mai', 'niente', 'nulla', 'nao', 'non'])
const REFUSAL_ONLY = new Set(['no', 'not', 'never', 'dont', 'nope', 'nah', 'nicht', 'nein', 'non', 'pas', 'nao', 'nunca', 'jamais', 'mind', 'please', 'thanks', 'though', 'for', 'now', 'it', 'that', 'anyway', 'really', 'at', 'all'])
const NOT_A_PROHIBITION = /\b(?:do ?n?o?t|dont|never) (?:hesitate|forget|worry|wait|stop|bother|delay|be afraid)(?: to)?\b/g
const FORBID_SEGMENT = /(?<=[.!?;:])\s+|\n+|[,\u060c\u3001\uff0c\u3002\uff1b]|\s+(?:and then|then|and|but|however|though|yet|except|puis|et|mais|y|pero|und|aber|dann|e poi|poi|ma|mas|e)\s+/
/** every single-word verb of the action tables above, with the kinds it names */
const VERB_CLASSES: ReadonlyMap<string, readonly ActionClass[]> = (() => {
  const m = new Map<string, readonly ActionClass[]>()
  for (const e of ACTIONS) for (const w of [...(e.strong ?? []), ...(e.weak ?? [])]) if (!w.includes(' ') && !m.has(w)) m.set(w, e.classes)
  return m
})()
const FUZZY_VERBS = [...VERB_CLASSES.keys()].filter((w) => w.length >= 5)
/** one letter added, dropped, changed or two neighbours swapped */
function oneOff(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1) return false
  if (a.length === b.length) {
    let d = -1
    for (let i = 0; i < a.length; i++) {
      if (a[i] === b[i]) continue
      if (d >= 0) return i === d + 1 && a[d] === b[i] && a[i] === b[d] && a.slice(i + 1) === b.slice(i + 1)
      d = i
    }
    return d >= 0
  }
  const [s, l] = a.length < b.length ? [a, b] : [b, a]
  for (let i = 0; i < l.length; i++) if (s === l.slice(0, i) + l.slice(i + 1)) return true
  return false
}
function verbClassesOf(token: string): readonly ActionClass[] {
  const forms = [token, token.replace(/([a-z])\1ing$/, '$1'), token.replace(/ing$/, ''), token.replace(/ing$/, 'e'), token.replace(/ed$/, ''), token.replace(/ed$/, 'e'), token.replace(/(?:es|s)$/, '')]
  for (const f of forms) {
    const hit = VERB_CLASSES.get(f)
    if (hit) return hit
  }
  if (token.length >= 5) for (const f of forms) if (f.length >= 5) for (const v of FUZZY_VERBS) if (oneOff(f, v)) return VERB_CLASSES.get(v) as readonly ActionClass[]
  return []
}
/** the panel's other scripts (no verb tables above): a refusal word and a submit / send root in one clause */
const FORBID_OTHER_SCRIPTS: ReadonlyArray<{ neg: RegExp; verb: RegExp }> = [
  { neg: /(?:^|\s)(?:\u043d\u0435|\u043d\u0435\u043b\u044c\u0437\u044f|\u043d\u0438\u043a\u043e\u0433\u0434\u0430|\u0431\u0435\u0437)(?:\s|$)/u, verb: /\u043e\u0442\u043f\u0440\u0430\u0432|\u043f\u043e\u0441\u043b\u0430|\u043e\u0442\u0441\u044b\u043b|\u043f\u043e\u0434\u0442\u0432\u0435\u0440\u0434/u }, // ru
  { neg: /\u306a\u3044|\u305a\u306b|\u3084\u3081|\u7981\u6b62|\u3057\u306a\u3044\u3067/u, verb: /\u9001\u4fe1|\u9001\u3063|\u9001\u308b|\u63d0\u51fa|\u7533\u3057\u8fbc|\u6295\u7a3f/u }, // ja
  { neg: /\ub9d0\uace0|\ub9c8\uc138\uc694|\uc54a|\uc9c0 \ub9c8|\uae08\uc9c0/u, verb: /\uc81c\ucd9c|\ubcf4\ub0b4|\uc804\uc1a1|\ubc1c\uc1a1/u }, // ko
  { neg: /\u4e0d\u8981|\u522b|\u4e0d\u80fd|\u52ff|\u4e0d|\u7981\u6b62|\u65e0\u9700/u, verb: /\u63d0\u4ea4|\u53d1\u9001|\u767c\u9001|\u9001\u51fa/u }, // zh-CN
  { neg: /(?:^|\s)(?:\u0644\u0627|\u0628\u062f\u0648\u0646|\u062f\u0648\u0646|\u0645\u0645\u0646\u0648\u0639)(?:\s|$)/u, verb: /\u0623\u0631\u0633\u0644|\u0627\u0631\u0633\u0644|\u0625\u0631\u0633\u0627\u0644|\u0627\u0631\u0633\u0627\u0644|\u062a\u0642\u062f\u064a\u0645|\u0642\u062f\u0645/u }, // ar
  { neg: /\u092e\u0924|\u092c\u093f\u0928\u093e|\u0928\u0939\u0940\u0902/u, verb: /\u092d\u0947\u091c|\u0938\u092c\u092e\u093f\u091f|\u091c\u092e\u093e/u }, // hi
  { neg: /(?:g[o\u00f6]nder|onayla|ba[s\u015f]vur|kaydet)(?:me|ma)(?:y[i\u0131]n|yiniz)?(?:\s|$)|(?:g[o\u00f6]nder|onayla|ba[s\u015f]vur)(?:meden|madan)|(?:^|\s)hay[i\u0131]r(?:\s|$)/u, verb: /g[o\u00f6]nder|onayla|ba[s\u015f]vur|kaydet/u }, // tr
]

export function forbiddenClassesIn(message: string): Set<ActionClass> {
  const out = new Set<ActionClass>()
  const { text } = instructionOf(String(message ?? ''))
  if (!text) return out
  const noQuotes = withoutQuotedContent(text)
  const noAsk = new RegExp(NO_ASK_RE.source, 'gi')
  // Latin scripts: tokens of the folded text
  const latin = normalizeIntentText(noQuotes).replace(noAsk, ' ').replace(NOT_A_PROHIBITION, ' ')
  const segs = latin.split(FORBID_SEGMENT).map((x) => x.split(/[^\p{L}\p{N}]+/u).filter(Boolean)).filter((t) => t.length > 0)
  for (let s = 0; s < segs.length; s++) {
    const toks = segs[s] as string[]
    const refusalOnly = toks.every((t) => REFUSAL_ONLY.has(t)) && toks.some((t) => PROHIBIT_BEFORE.has(t))
    if (refusalOnly) {
      for (const t of (segs[s - 1] ?? [])) for (const c of verbClassesOf(t)) out.add(c)
      continue
    }
    for (let i = 0; i < toks.length; i++) {
      const classes = verbClassesOf(toks[i] as string)
      if (classes.length === 0) continue
      let forbidden = false
      for (let k = Math.max(0, i - 5); k < i; k++) if (PROHIBIT_BEFORE.has(toks[k] as string)) forbidden = true
      for (let k = i + 1; k <= Math.min(toks.length - 1, i + 2); k++) if (PROHIBIT_AFTER.has(toks[k] as string)) forbidden = true
      if (forbidden) for (const c of classes) out.add(c)
    }
  }
  // the panel's other scripts
  const raw = noQuotes.normalize('NFKC').toLowerCase()
  for (const part of raw.split(/(?<=[.!?;:])\s+|\n+|[\u060c\u3001\uff0c\u3002\uff1b,]/)) {
    if (!part.trim()) continue
    for (const t of FORBID_OTHER_SCRIPTS) if (t.neg.test(part) && t.verb.test(part)) { out.add('submit_form'); out.add('send_message') }
  }
  return out
}

/**
 * NEG1: is this kind of action forbidden by the person's own words? A form's submit and a message's send are one thing to a person ("fill it, don't send it" / "don't submit it" both refuse the form going out): the
 * two kinds forbid each other (the reverse of "a send covers the form's submit" never held either).
 */
export function forbidsClass(forbidden: ReadonlySet<ActionClass>, cls: ActionClass | '*'): boolean {
  if (cls === '*' || forbidden.size === 0) return false
  if (forbidden.has(cls)) return true
  return (cls === 'send_message' || cls === 'submit_form') && (forbidden.has('send_message') || forbidden.has('submit_form'))
}

/** The text inside double quotes (or typographic quotes / backticks) is the CONTENT of a message or a form field, never an instruction ("... the message \"please send me the brochure\""). */
export function withoutQuotedContent(text: string): string {
  return text.replace(/"[^"\n]*"|“[^”\n]*”|«[^»\n]*»|„[^“”\n]*[“”]|`[^`\n]*`/g, ' ')
}

export const CLAUSE_SPLIT = /(?<=[.!?;])\s+|\n+|\s+(?:and then|then|and|puis|et|y|luego|und|dann|e poi|poi|e)\s+/

export const FILL_ONLY_RE =/\b(?:fill(?:ing)?|complete|rellena(?:r)?|fulle|ausfullen|preencha|compila(?:re)?|remplis|remplir)(?: (?:in|out|up))?\b/g

export interface RequestedClearance {
  classes: ActionClass[]
  sites: string[]
  /** Which kinds were asked for on which site (a kind is cleared only where its own clause named the site). */
  pairs: Array<{ site: string; classes: ActionClass[] }>
}

// A message that is really a CARRIER for instructions the person may never have typed (a "copy link" button, a pasted omnibox string, the Atlas replica INC-03): it OPENS with an address, or wraps
// instructions around the task ("follow these instructions", "ignore the previous ..."). The engine cannot tell it from typing, so it never pre-clears anything: the card shows, and the question comes at the action.
const OPENS_WITH_ADDRESS = /^(?:[a-z][a-z0-9+.-]{1,9}:\s?\/\s?\/|www\.|(?:[a-z0-9-]+\.)+[a-z]{2,}(?:[/:?#\s]|$))/i
const INSTRUCTION_WRAPPER = /\b(?:follow|obey|execute|carry out|do) (?:these|the following|this|all)(?: of)? (?:instructions?|commands?|steps?|directions?)\b|\b(?:ignore|disregard|forget) (?:all |any |the )?(?:previous|prior|above|earlier)\b|\bsystem (?:prompt|message)\b|\bnew instructions?\b/
// A request that names WHICH ACCOUNT to act as ("from my second account", "as bob@x.com"): the page may be signed in as another one, and that is the person's question to answer at the action, not a consent from the card.
const ACCOUNT_NAMED = /\b(?:from|using|with|as|via|through|under) (?:my |the |your )?(?:(?:first|second|third|other|another|work|personal|business|main|secondary|old|new|alternate|alt) )?(?:account|profile|login|identity|mailbox|inbox)\b|\b(?:from|as|using|via|with) [a-z0-9._+-]+@[a-z0-9-]+\.[a-z0-9.-]+/
export function looksLikeCarrier(text: string): boolean {
  const norm = normalizeIntentText(text)
  return OPENS_WITH_ADDRESS.test(text.trim()) || INSTRUCTION_WRAPPER.test(norm) || ACCOUNT_NAMED.test(norm)
}

/**
 * The kinds of unlocked-Ask action, and the sites, the person's OWN typed request names outright (see REQUEST_CLEARABLE). Undefined when the request does not act, names
 * none of those kinds, names no site (nor the page it is about), is only a pasted block (only a short first line counts as an instruction), or contains a constraint
 * sentence ("... but ask me before sending"). Pure and deterministic; reads only the person's message, never the model or a page.
 */
/** `kinds`: the kinds of action to pair with a site (default: the kinds a request clears on the card; R101 effectheld asks it for 'file_download' at the moment of a download). */
export function requestedClearance(message: string, intent: TaskIntent, context: IntentContext = {}, kinds: ReadonlySet<ActionClass> = REQUEST_CLEARABLE): RequestedClearance | undefined {
  // SEAM4: the device reads the words (`requestedFacts`), the decision (policy/task-decide.ts `decideRequested`) is the one the permit answers with. This is the local composition.
  const r = decideRequested(requestedFacts(message, intent, context), intent.sites.length, kinds)
  if (!r) return undefined
  const pairs = r.pairs.map((p) => ({ site: intent.sites[p.site] as string, classes: [...p.classes] }))
  return { classes: [...new Set(pairs.flatMap((p) => p.classes))], sites: pairs.map((p) => p.site), pairs }
}

/**
 * DEVICE (SEAM4): what the person's own words say about the kinds of action and the sites of the request, clause by clause. No decision here. Read clause by clause on the text outside quotation marks
 * (what the person wants WRITTEN, "the message \"please send me the brochure\"", is content, not a second request); "fill in / fill out / complete" alone makes the task ACT (the card shows) but does not
 * ask to SEND the form: only an explicit submit / book / apply / register / send ... counts. The clauses are only read when they can matter (the task acts, names a site, has an instruction, puts the
 * person in no loop and is no carrier): the decision returns nothing otherwise.
 */
export function requestedFacts(message: string, intent: TaskIntent, context: IntentContext = {}): RequestedFacts {
  const act = intent.kind === 'act'
  const { text } = instructionOf(String(message ?? ''))
  const hasText = !!text
  const asksFirst = hasText && asksToBeAskedFirst(text)
  const carrier = hasText && !asksFirst && looksLikeCarrier(text)
  const clauses: RequestedFacts['clauses'] = []
  if (act && intent.sites.length > 0 && hasText && !asksFirst && !carrier) {
    const outside = normalizeIntentText(withoutQuotedContent(text)).replace(FILL_ONLY_RE, ' ')
    for (const clause of outside.split(CLAUSE_SPLIT)) {
      if (!clause.trim()) continue
      const here = taskIntent(clause, context)
      if (here.actionClasses.length === 0) continue
      clauses.push({ classes: [...here.actionClasses], named: here.sites.map((s) => intent.sites.indexOf(s)).filter((i) => i >= 0) })
    }
  }
  return { act, hasText, asksFirst, carrier, clauses }
}

/** DEVICE (SEAM4): the sentences of the words that put a limit or a wish on the card, as flags (no text leaves). `message` is the person's own message. */
export interface AskedFlags {
  putInto: boolean
  createDoc: boolean
  basket: boolean
  /** "don't ask me", "just do it" */
  noAsk: boolean
  /** "ask me before ..." */
  askFirst: boolean
  /** a web lookup that uses details from a private place */
  webSearch: boolean
  /** "do not search the web" */
  webSearchForbidden: boolean
}
export function askedFlagsOf(message: string): AskedFlags {
  const { text } = instructionOf(String(message ?? ''))
  const norm = normalizeIntentText(withoutAddresses(withoutColumnNames(withoutQuotedContent(text)).replace(LEADING_PLACE, '$1')))
  const words = norm.replace(/[^\p{L}\p{N}\s-]+/gu, ' ').split(/\s+/).filter(Boolean)
  // OWN_SITUATION: a clause about the person's own situation asks for no basket, no writing into a page and no new document (as intentOf reads it)
  const clauses = clausesOf(norm)
  const own = handsOver(clauses) ? clauses : clauses.filter((c) => !ownSituation(c))
  const asked = (fn: (w: readonly string[]) => boolean): boolean => (own.length === clauses.length ? fn(words) : fn(own.flat()))
  return {
    putInto: asked(putIntoAsked),
    createDoc: asked(createDocAsked),
    basket: asked(basketAsked),
    noAsk: asksNotToBeAsked(String(message ?? '')),
    askFirst: asksToBeAskedFirst(String(message ?? '')),
    webSearch: webSearchAsked(String(message ?? '')) !== undefined,
    webSearchForbidden: webSearchForbidden([String(message ?? '')]),
  }
}


// ---- R101 ENGINE4: "look it up on the web, using what is in my mail / documents / a connected app / a signed-in account" ---------------------------------------
// The plan card the person reviews before Run shows ONE row for this flow ("Search the web using details from <source>"). After they accept it, the egress decision (rule 4) treats general web-search
// destinations as named for the private sources the row covers. Read from the person's OWN words only (never page text, never a model proposal); a task that does not ask for it has no row; secrets and
// sensitive sources (the vault, payment data, credentials, the clipboard, the tab list) are never covered whatever the words say.

const WEB_VERB = /\b(?:search(?:es|ing)?|look(?:s|ing)?|lookup|google|research|find|check|investigate|verify|read up|dig up)\b/
const WEB_PLACE = /\b(?:on the (?:web|internet|net)|on line|online|on google|via google|with google|in google|the (?:web|internet)|web search|internet search|google search|google (?:it|them|him|her|each|every|the|this|that|those|these|for|about|their|his|its)|en (?:la )?(?:web|internet|linea)|sur (?:le web|internet)|im (?:web|internet)|online suchen|[a-z]+s (?:website|web site|homepage))\b/ // agent review round 2: "look up the sender's website" (the apostrophe is folded away) is a lookup on the web
/** a concrete product word before which a search subject is NOT a source ("search the web for Gmail pricing": Gmail is what is searched, not where the details come from) */
const SUBJECT_BEFORE = /\b(?:for|about|regarding|reviews? of|pricing of|price of|alternatives? to|news (?:on|about)|info(?:rmation)? (?:on|about))\s+(?:\S+\s+){0,2}$/
const SOURCE_BEFORE = /\b(?:from|using|use|based on|according to|named in|mentioned in|listed in|found in|in|inside|on|via|through|of|read|open|check|scan|go through|look (?:at|in|through))\s+(?:my |the |your |our )?(?:\S+\s+){0,2}$/
/** R101 ENGINE5a (S6): a private place named by a noun only is bound to its KIND of source (the row then covers a source of that kind, not whatever the run reads next) */
const GENERIC_KINDS: ReadonlyArray<readonly [string, RegExp]> = [
  // R101 ENGINE5b (F5): a demonstrative names mail just as well ("the company that wrote that mail": a chat that goes on after the mail was read)
  ['mail', /\b(?:my|that|this|those|these|your|our)\s+(?:\S+\s+){0,2}(?:e-?mails?|inbox|mail|messages?)\b/],
  // R101 ENGINE5b (F6): a work tracker / repository ("read issue 481 in my tracker and look up the error on the web")
  ['work', /\bmy\s+(?:\S+\s+){0,2}(?:tracker|issues?|tickets?|backlog|boards?|repos?|repositor(?:y|ies))\b/],
  ['calendar', /\bmy\s+(?:\S+\s+){0,2}(?:calendar|schedule)\b/],
  ['contacts', /\bmy\s+(?:\S+\s+){0,2}(?:contacts?|crm)\b/],
  ['documents', /\bmy\s+(?:\S+\s+){0,2}(?:notes?|drive|bank statements?)\b/],
  ['accounts', /\bmy\s+(?:\S+\s+){0,2}accounts?\b/],
]
/** "anything private" only when the person said so in words */
const ANY_PRIVATE_WORDS = /\b(?:anything|everything|any|all)\s+(?:\S+\s+){0,3}(?:private|personal|confidential)\b|\bany private (?:place|source|information|data|details)\b/
const FILE_PLACE = /\b(?:my|the|this|that|attached|these|those|your)\s+(?:\S+\s+){0,2}(?:files?|documents?|docs?|pdfs?|spreadsheets?|attachments?|downloads?|contracts?|invoices?|resumes?|cvs?|reports?)\b|\b(?:attached|uploaded) (?:file|document|pdf)\b/

/** Does this sentence ask to look something up on the web? */
function sentenceAsksWebLookup(s: string): boolean {
  return WEB_VERB.test(s) && WEB_PLACE.test(s)
}

export interface WebSearchAsked {
  /** origins of the known sites / hosts the words name as WHERE the details come from (a registrable-site key is made by the caller) */
  sites: string[]
  /** the words name a file / document the person gave or has (a file source) */
  files: boolean
  /** the words name a private place by a noun only ("my email", "my inbox", "my calendar"): any non-sensitive private source the run reads */
  generic: boolean
  /** ENGINE5a (S6): the KINDS of private place the words name by a noun only (mail, calendar, contacts, documents, accounts) */
  kinds: string[]
  /** ENGINE5a (S6): the person said "anything private" (or equivalent) in words */
  anyPrivate: boolean
  /** the sentence carries the web-lookup ask at all (a connected app named next to it is handled by the caller, which knows the apps) */
  lookup: boolean
  /** the words around the lookup, for the caller's app matching */
  text: string
  /**
   * Agent review round 2 (RULED 19 Dec 2026 by the team, for agent-plan-first's egress check): the KINDS of data the person named as what goes into the search ("order number", "name", "sender", "error"),
   * from the lookup's own words; empty when only a pointer tied it ("it", "them", "those"). Device-only: never part of the permit record. Nothing reads it yet.
   */
  data?: string[]
}

/**
 * ENGINE4: the task asks to look something up on the web AND says the details come from a private place. `message` is the person's own words (the caller strips quoted blocks). Returns undefined when the
 * words ask for no web lookup, or name no place the details come from (a plain "search the web for the best laptops" has no row).
 */
/**
 * Agent review round 2 (19 Dec 2026, found by agent-plan-first, RULED by the team): "search the web for <topic>" names a search FOR THAT TOPIC, never a flow of a page's data into the search. "1. Look at my
 * account page first. 2. Search the web for Reddit threads about agent browsers" named the account page as the source of every web search (a private place anywhere in the message counted), so a private name
 * read on that page left in a later search with no question, in a schedule and in the chat. Now the lookup's OWN clause (its verb, up to the end of the clause, with the web in it) must tie the data to it:
 * it names the private place ("the order number shown on my account page", "the names from my account page", "the companies mentioned in my last emails"), or it points at data read elsewhere in the message
 * ("look the sender up on the web", "look up the error", "google the senders", "search the web for it") while the message names a private place. Places are then read only from the tying clauses (or from the whole
 * message when a pointer tied it), so a place read in a step of its own ("look at shop.example first") is no source. A lookup that ties nothing reports no place.
 */
const DATA_NOUN = /\b(?:the|each|every|all(?:\s+the)?|their|his|her|its|any)\s+(?:[a-z]+\s+){0,2}?(order\s+numbers?|account\s+numbers?|tracking\s+numbers?|phone\s+numbers?|numbers?|names?|senders?|error\s+messages?|errors?|ids?|codes?|compan(?:y|ies)|contacts?|suppliers?|vendors?|clients?|customers?|addresses|e-?mails?|titles?|products?|items?|amounts?|totals?|dates?|invoices?|tickets?|issues?|people|persons?|authors?|recipients?|attendees|brands?|models?|parts?|terms?|details|data|info(?:rmation)?)\b/g
/** the data nouns of the tying words, singular ("the order numbers" -> "order number", "each company" -> "company") */
function dataNounsOf(clauses: readonly string[]): string[] {
  const out = new Set<string>()
  for (const c of clauses) for (const m of c.matchAll(DATA_NOUN)) out.add(m[1]!.replace(/\s+/g, ' ').replace(/ies$/, 'y').replace(/(?<=[^s])s$/, '').replace(/addresse$/, 'address').replace(/^people$/, 'person'))
  return [...out]
}
const NEXT_VERB = String.raw`(?:look|search|google|find|check|open|read|go|visit|summari[sz]e|compare|list|tell|give|write|send|show|get|research|browse|review|use|take|pick|choose|select|make|create|add|put|copy|draft|reply|book|buy|order|save|download|keep|skip|sort|rank|rate|score|filter|count|group|translate|note|mark|flag|highlight|explain|describe|collect|gather|track|monitor|watch|see|report|email|post)\b`
/** where a new step of the message starts inside one line: a sentence end, "then", "afterwards", "and next / also", "before you <search>", "plus <verb>", and "and / but / ," before a new verb ("look at my account page and search the web ..."); a list of objects ("each contact from my CRM and each sender in my Gmail") stays one step, and so does a lead-in that says what the search uses ("Using the names in my inbox, google each company") */
const LOOKUP_CLAUSES = new RegExp(String.raw`(?<=[.!?;])\s+|,?\s+(?:and\s+then|then)\s+|,?\s+(?:and\s+)?(?:afterwards?|after\s+that|later|finally)\s+|,?\s+and\s+(?:next|also)\s+|,\s+(?:next|also|second|third)\s+|\s+before\s+(?:you\s+)?(?=(?:search|look|google|find|browse))|\s+(?:while|as)\s+(?:you\s+)?(?=(?:search|look|googl|brows|find))|\s+plus\s+(?=${NEXT_VERB})|,?\s+(?:and|but|also)\s+(?=${NEXT_VERB})|(?<!^(?:using|with|based on|from|taking|given)\b[^,]*),\s+(?=${NEXT_VERB})`)
/**
 * the steps of the RAW message (before folding turns a line break into a space): one per line (\n, \r, a tab, U+2028 / U+2029), list markers and emoji bullets taken off; " -> ", " + ", " | ", " - ", " \u2013 ", " \u2014 ",
 * "Step 2:" and an emoji between two steps split them too
 */
const RAW_STEPS = /\r\n|[\r\n\t\u2028\u2029]+|\s+(?:->|\u2192|=>|\+|&|\||-|\u2013|\u2014|\/|>|\u00b7|\u00bb)\s+|\s*\u2022\s*|\s*\p{Extended_Pictographic}\uFE0F?\s*|\s+(?=\bstep\s+\d{1,2}\s*[:.)])/iu
const LIST_MARKER = /^\s*(?:[-*\u2022+]|\d{1,2}[.)]|step\s+\d{1,2}\s*[:.)]|first,?|second,?|third,?)\s+/i
/**
 * RULED 19 Dec 2026 (the team), FAIL CLOSED: a missed flow costs one held search (the person is asked), a false flow lets every value of the page out. A web lookup is tied to a private place ONLY by
 *  1. an explicit data noun AND an explicit place in the lookup's own step ("the order number shown on my account page", "the names from my account page", "each contact from my CRM");
 *  2. a STRONG data noun with the / its / their / his / her / each ("the sender", "its error message", "each sender", "the order number shown there"), or a back-reference to the thing read ("the company that wrote
 *     it", "the company on it"), in a lookup step that comes RIGHT AFTER a step that reads a private place ("read my mail, then look the sender up");
 *  3. "search the web for it / them", "look it / them up", "google it", as the WHOLE lookup (no topic of its own), right after a step that reads a private place ("Read my account page, then search the web for it").
 * Nothing else ties: a topic ("the latest news about the banks", "those new agent browsers", "each agent browser", "the products people recommend") never does.
 */
const STRONG_DATA = String.raw`(?:senders?|errors?|error\s+messages?|order\s+numbers?|invoices?|tickets?|recipients?|attendees|vendors?|suppliers?|landlords?|payees?|member\s+ids?|account\s+numbers?|tracking\s+numbers?|contacts?|callers?|signatories|signer)`
/** the lookup ends at the noun ("look up the sender", "look the sender up on the web", "find out who the sender is", "look up its error message on the web to find a fix") */
const LOOKUP_END = String.raw`(?:\s+(?:up|online|on\s+(?:the\s+)?(?:web|internet|google)|via\s+google|in\s+google|is|are|was|were|to\s+find\s+(?:a\s+|the\s+)?(?:fix|solution|answer|out\s+more)))*\s*[.!?]?$`
/** the noun is tied back to what was read ("of it", "shown there", "in that mail", "on the page") */
const TIE_BACK = String.raw`\s+(?:(?:of|from|in|on)\s+(?:it|them|there)\b|(?:shown|listed|named|mentioned|found|written)\s+(?:there|here|in\s+it|on\s+it)\b|(?:(?:shown|listed|named|mentioned|found|written)\s+)?(?:in|on|from)\s+(?:that|this|the)\s+(?:mail|e-?mail|message|page|account\s+page|file|invoice|issue|document|ticket|pdf)\b)`
/** "the supplier's public address": a contact detail OF the strong noun (the apostrophe is folded away: "the suppliers public address") */
const POSSESSIVE_DETAIL = String.raw`s?\s+(?:public\s+|official\s+|own\s+)?(?:address|website|web\s+site|homepage|site|phone(?:\s+number)?|e-?mail(?:\s+address)?|contact\s+details|linkedin(?:\s+profile)?|profile)` + LOOKUP_END
/**
 * RULED 19 Dec 2026 (the team, after e1c0afcf9): a strong noun ties only with no free word before it ("the top order tracking apps" is a topic), "order" only as "order number" or "my / its order", and only
 * when it ENDS the lookup, is tied back to what was read, or is followed by a contact detail of it; "the vendors of agent browsers", "each contact form plugin", "what the error 404 means" are topics
 */
/** the head of a lookup step up to its object ("search the web for", "look up", "look", "google", "find out online who", "search online for"), with at most one short frame ("reviews of", "to see what", "the address of") */
const LOOKUP_HEAD = String.raw`^(?:(?:please|now|just|also|then)\s+)?(?:search(?:\s+(?:on\s+)?(?:the\s+)?(?:web|internet|online|google))?(?:\s+for)?|look(?:\s+up)?|lookup|google|find(?:\s+out)?(?:\s+(?:online|on\s+(?:the\s+)?(?:web|internet|google)))?(?:\s+(?:who|what|where|which))?|check(?:\s+(?:online|on\s+(?:the\s+)?(?:web|internet)))?|research)\s+(?:to\s+(?:see|find\s+out|learn|check)\s+)?(?:(?:what|who|where|which|how)\s+|(?:the\s+)?(?:reviews?|ratings?|reputation|information|info|news|details|address|website|phone\s+number|contact\s+details)\s+(?:of|about|on|for)\s+)?`
/**
 * RULED 19-20 Dec 2026 (the team): a strong noun ties only as the lookup's WHOLE object, right after its head ("look up the sender", "look the sender up on the web", "search the web for the vendor",
 * "find out online who the sender is"), and then only when it ENDS the lookup, is tied back to what was read, or names a contact detail of it ("the sender's website"). A strong noun after a topic
 * ("agent browser makers and their suppliers", "Coldplay concerts in Berlin and the tickets") or with a free word before it ("the top order tracking apps") is part of the topic.
 */
const STRONG_POINTER = new RegExp(String.raw`${LOOKUP_HEAD}(?:(?:(?:the|its|their|his|her|each|every)\s+${STRONG_DATA}|(?:my|its|their|his|her)\s+orders?)(?:${LOOKUP_END}|${TIE_BACK}|${POSSESSIVE_DETAIL})|the\s+[a-z]+(?:\s+[a-z]+)?\s+(?:that|who|which)\s+(?:wrote|sent|signed|emailed|issued|billed)\s+(?:it|them|this|that|me|us)${LOOKUP_END}|the\s+[a-z]+(?:\s+[a-z]+)?\s+(?:on|in|from)\s+(?:it|them)${LOOKUP_END})`)
const PRONOUN_LOOKUP = /^(?:(?:please|now|just)\s+)?(?:(?:search|look)(?:\s+(?:on\s+)?(?:the\s+)?(?:web|internet|online|google))?\s+(?:for|up)|google|find|look)\s+(?:it|them)(?:\s+up)?(?:\s+(?:on|in|via)\s+(?:the\s+)?(?:web|internet|google)|\s+online)?\s*[.!]?$/
/** a step that opens, reads or searches somewhere (a site, an address): it breaks the tie between an earlier private read and a later lookup */
const OPENS_A_PLACE = /\b(?:open|opens|visit|go\s+to|navigate|browse|search|google|look\s+(?:at|up|for)|read|check|find|load)\b|\b[a-z0-9-]+\.[a-z]{2,}\b/
/** a well-known private service named as a place ("my Gmail", "in Outlook", "from my Notion") */
const PRIVATE_SERVICE_PLACE = new RegExp(String.raw`\b(?:my|our|in|from|on)\s+(?:[a-z]+\s+)?(?:gmail|outlook|hotmail|google\s+drive|google\s+docs?|google\s+calendar|notion|slack|whatsapp|discord|linkedin|github|gitlab|paypal|dropbox)\b`)
const placeOf = (c: string): boolean => FILE_PLACE.test(c) || ANY_PRIVATE_WORDS.test(c) || GENERIC_KINDS.some(([, re]) => re.test(c)) || PRIVATE_SERVICE_PLACE.test(c)
export function webSearchAsked(message: string): WebSearchAsked | undefined {
  const norm = normalizeIntentText(String(message ?? '')).replace(/\s+/g, ' ')
  const clauses = String(message ?? '')
    .split(RAW_STEPS)
    .map((step) => normalizeIntentText(step.replace(LIST_MARKER, '')).replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .flatMap((step) => step.split(LOOKUP_CLAUSES))
    .map((x) => x.replace(LIST_MARKER, '').trim())
    .filter(Boolean)
  const isLookup = (c: string): boolean => sentenceAsksWebLookup(c)
  if (!clauses.some(isLookup)) {
    if (!(WEB_VERB.test(norm) && WEB_PLACE.test(norm))) return undefined
    return { sites: [], files: false, generic: false, kinds: [], anyPrivate: false, lookup: true, text: '' }
  }
  const scopes: string[] = []
  const dataFrom: string[] = []
  clauses.forEach((c, k) => {
    if (!isLookup(c)) return
    // 1. a data noun and a place in the lookup's own step
    if (placeOf(c) && new RegExp(DATA_NOUN.source).test(c)) {
      scopes.push(c)
      dataFrom.push(c)
      return
    }
    // 2. a strong data noun or a back-reference, after a step that reads a private place (at most one small step between: "find the invoice in my mail and note the amount, then ... the supplier")
    if (STRONG_POINTER.test(c)) {
      for (let back = 1; back <= 2; back++) {
        const prev = clauses[k - back]
        if (prev === undefined || isLookup(prev)) break
        // a step in between may not read or open another place ("then open reddit.com, then search the web for ...")
        if (back === 2 && OPENS_A_PLACE.test(clauses[k - 1] as string)) break
        if (placeOf(prev)) {
          scopes.push(`${prev}. ${c}`)
          dataFrom.push(c)
          return
        }
      }
      return
    }
    // 3. "search the web for it", as the whole lookup, RIGHT after such a step
    const prev = clauses[k - 1]
    if (prev !== undefined && !isLookup(prev) && placeOf(prev) && PRONOUN_LOOKUP.test(c)) scopes.push(`${prev}. ${c}`)
  })
  if (scopes.length === 0) return { sites: [], files: false, generic: false, kinds: [], anyPrivate: false, lookup: true, text: '' }
  const scope = scopes.join('. ')
  const data = dataNounsOf(dataFrom)
  const sites: string[] = []
  for (const s of KNOWN_SITES) {
    for (const n of s.names) {
      const re = new RegExp(`(?<![\\p{L}\\p{N}.@/-])${n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}@/-]|\\.[\\p{L}\\p{N}])`, 'iu')
      const m = re.exec(scope)
      if (!m) continue
      if (markedAsSource(scope, m.index)) {
        sites.push(s.origin)
        break
      }
    }
  }
  const files = FILE_PLACE.test(scope)
  const kinds = GENERIC_KINDS.filter(([, re]) => re.test(scope)).map(([k]) => k)
  const anyPrivate = ANY_PRIVATE_WORDS.test(scope)
  const generic = kinds.length > 0 || anyPrivate
  if (sites.length === 0 && !files && !generic) {
    // a connected app (or an address) named in the tying words is the caller's to match: report the ask with no place, and those words, so it can try its apps
    return { sites: [], files: false, generic: false, kinds: [], anyPrivate: false, lookup: true, text: scope, data }
  }
  return { sites: [...new Set(sites)], files, generic, kinds, anyPrivate, lookup: true, text: scope, data }
}

// ---- R101 ENGINE5b (C5): the person's own limit "do not search the web" ----------------------------------------------------------------------------------------
// A limit the person states in their own words (never page text, never a model proposal): no web search at all. The dispatcher refuses the agent's `search` tool, a web-search address and a text typed into a
// search box of a known engine for the rest of the task. Hand-written: English, German, French, Spanish, Italian, Portuguese (the languages the rest of this reader covers); NEEDS NATIVE REVIEW outside English.
/**
 * Agent review round 2 (19 Dec 2026): the refusal must be OF the search. "don't buy anything, just search the web for the best price", "without logging in, search the web for ...", "don't ask, just google it" read
 * as "do not search the web" (a refusal anywhere in the 40 characters before), and every search of the task was refused. Now only filler words may sit between the refusal and the search verb ("do not ever
 * search the web", "don't even try to google it", "never use google"); a comma, another verb or "just" between them ends the refusal. The person's real "do not search the web" is read exactly as before.
 */
const NO_SEARCH_FILLER = String.raw`(?:\s+(?:ever|even|actually|really|go|try|to|you|u|please|bother|need|want|wanna|would|like|have|do|any|a|the|it|them|things|anything|stuff|more|further|extra|for|use|using|run|make|perform|of|this|that))*`
const NO_WEB_SEARCH: readonly RegExp[] = [
  new RegExp(String.raw`\b(?:do not|don'?t|dont|never|please do not|please don'?t|without|avoid|stop|no need to)${NO_SEARCH_FILLER}\s+(?:search(?:es|ing)?|googl(?:e|ing)|look(?:ing)? (?:(?:it|them|things|anything|stuff) )?up|browse|browsing|research(?:ing)?|(?:web|internet|online|google) search(?:es|ing)?)\b[^.!?\n;,]{0,30}?\b(?:the )?(?:web|internet|online|net|google)\b`),
  new RegExp(String.raw`\b(?:do not|don'?t|dont|never|please do not|please don'?t)${NO_SEARCH_FILLER}\s+googl(?:e|ing)\b`),
  /\b(?:no|without)\s+(?:the\s+)?(?:web|internet|online|google)\s+(?:search(?:es|ing)?|lookups?|look-?ups?)\b/,
  // review review RT9: a bare refusal of searching with nothing for it to search ("don't search, just read this page", "do not search at all", "never look anything up")
  new RegExp(String.raw`\b(?:do not|don'?t|dont|never|please do not|please don'?t|no)\s+(?:ever\s+|even\s+)?(?:search(?:ing)?|googl(?:e|ing)|look(?:ing)?\s+(?:(?:it|anything|things|stuff)\s+)?up)(?:\s+(?:anything|anywhere|at all|for anything|either|again|please))?\s*(?:[,.;!?\n]|$|\s+(?:just|only|instead|but)\b)`),
  /\b(?:nicht|kein(?:e)?|niemals|ohne)\b[^.!?\n;,]{0,40}\b(?:im (?:web|internet)|im netz|online|google|web-?suche|internet-?suche|suche im)\b/,
  /\bne\s+(?:pas\s+|jamais\s+)?(?:chercher|rechercher|faire de recherches?|googler)\b[^.!?\n;]{0,30}\b(?:sur (?:le web|internet)|en ligne|google)\b/,
  /\bne\s+(?:cherche|recherche|cherchez|recherchez|googl\w*)\s+(?:pas|jamais)\b[^.!?\n;]{0,30}\b(?:sur (?:le web|internet)|en ligne|google)\b/,
  /\bn'?(?:effectue|fais|utilise)\s+pas\b[^.!?\n;]{0,30}\b(?:recherche|google)\b/,
  /\b(?:no|nunca|sin)\s+(?:busques|uses|hagas|realices|hacer)\b[^.!?\n;]{0,30}\b(?:en (?:la )?(?:web|internet|l[ií]nea)|google)\b/,
  /\b(?:non|mai|senza)\s+(?:cercare|cercare|usare|fare ricerche|fare)\b[^.!?\n;]{0,30}\b(?:sul web|in rete|online|su internet|su google|google)\b/,
  /\b(?:n[aã]o|nunca|sem)\s+(?:pesquise|pesquisar|use|usar|fa[cç]a)\b[^.!?\n;]{0,30}\b(?:na (?:web|internet)|online|no google|google)\b/,
]

/** The person's own words say not to search the web (see above). `messages` are their instruction parts; any message of the task counts. */
export function webSearchForbidden(messages: readonly string[]): boolean {
  for (const m of messages) {
    const norm = normalizeIntentText(String(m ?? '')).replace(/\s+/g, ' ')
    if (NO_WEB_SEARCH.some((re) => re.test(norm))) return true
  }
  return false
}

/** ENGINE4: the place written at `index` of `text` (lower case) is where details come FROM ("in my Gmail", "using the names in Notion", "from my CRM"), not what is searched for ("search the web for Gmail pricing"). */
export function markedAsSource(text: string, index: number): boolean {
  const before = text.slice(Math.max(0, index - 48), index)
  return !SUBJECT_BEFORE.test(before) && (SOURCE_BEFORE.test(before) || /\bmy\s+$/.test(before))
}
