// SPDX-License-Identifier: AGPL-3.0-only
/* The Acira box (UX-1/UX-2, .scratch/council/80-agent-ux.md §2.2): one input for an address (Go), a search with the person's own engine (Search)
 * and Acira (Ask). Round 101 (G3, spec 105 §2.6): there is ONE AI mode. Whether the agent only answers or also acts is decided by the engine and the model
 * (the permission card, the posture, the rules), never by a mode of this box; `task` below is only what the text looks like, kept for the tests and never drawn.
 * This module decides which one, LOCALLY: a pure, synchronous function of the text and a few flags. No network, no model, no storage. Nothing typed here goes
 * anywhere before Enter.
 *
 * Rules run in order and the first match wins (R0..R16; audit 99 BOX-1 added R14, a request addressed to the assistant, and R15, text about the page; UX pass FD added R16, the person saying the mode in words). When unsure: Search. A pasted string can never turn into an Acira
 * start on its own (the Atlas pasted-URL attack): an address followed by words is an inert Search (R5), and any other task-shaped guess is flagged `pasteCapped` until the
 * person has typed at least 3 characters of their own after the paste. */
import { resolveNavigation } from '../runtime/navigation';

export type BoxMode = 'go' | 'search' | 'ask';
export type IntentRule = 'R0' | 'R1' | 'R3' | 'R4' | 'R5' | 'R6' | 'R7' | 'R8' | 'R9' | 'R10' | 'R11' | 'R12' | 'R13' | 'R14' | 'R15' | 'R16';
export type Sensitive = 'card' | 'iban' | 'secret' | 'code';

export interface IntentInput {
  text: string;
  /** Ask and Agent may be offered at all (R2): false in a private or Tor window, with AI-free mode on, on the legacy stack or without the agent bridge. */
  ai?: boolean;
  /** A model (or a ready coding agent) is connected. Unknown counts as connected; main still keeps the text as a draft if it is not. */
  model?: boolean;
  /** The person chose a mode for this text (click, Tab, Ctrl+Enter, the menu): frozen until the box is emptied (R0). */
  override?: BoxMode | null;
  /** Some of the text arrived by paste or drop (the input event's insertFromPaste/Drop/Yank). */
  pasted?: boolean;
  /** Characters the person typed after the last paste. */
  typedAfterPaste?: number;
  /** The text has a line break (Shift+Enter). */
  multiline?: boolean;
  /** An open tab, bookmark or history entry matches every typed token (R12). */
  localMatch?: boolean;
  /** "When Acira isn't sure: Ask" (default Search). */
  preferAsk?: boolean;
  /** Words an interrogative-start question needs before it becomes Ask (3; 6 after the person corrected R10 three times). */
  questionWords?: number;
  /** BOX-3 "Detect questions and tasks in the search box" (Settings > Acira > Behaviour). false: the box is only Search or Go until the person switches it by hand. Default true. */
  detect?: boolean;
  /** BOX-3 "Questions go to": 'ask' (default, audit 99 section 23 item 5) or 'search'. Only a plain question follows it: a line addressed to the assistant ("can you ...", "tell me ...") is always Ask or Agent. */
  questionsTo?: 'ask' | 'search';
  /** A search keyword or bang of the person's providers ("!w", "yt cats"): a Search (R6). */
  isKeyword?: (text: string) => boolean;
}

export interface Intent {
  /** 'idle' only for an empty box (it shows the Search look). */
  mode: BoxMode | 'idle';
  rule: IntentRule;
  /** True when the person chose it (R0). */
  manual: boolean;
  sensitive?: Sensitive;
  /** A task-shaped guess for text that was pasted (it still says Ask Acira: nothing starts before Enter, and the engine's permission card guards every action). */
  pasteCapped?: boolean;
  /** The text looks like a task (an imperative, a schedule, a request with a task verb). Internal: never drawn, never sent; the engine decides what Acira does. */
  task?: boolean;
}

/** Verbs that change something for the person (the task verbs): the first word of an imperative, after a polite prefix, with 3 or more words.
 *  Words that are as often nouns ("order of the phoenix", "book of mormon", "post office hours", "monitor arm") are in NOUN_VERBS and need more. */
export const ACTION_VERBS = new Set(['buy', 'purchase', 'reorder', 'fill', 'apply', 'send', 'email', 'e-mail', 'reply', 'respond', 'tweet', 'schedule', 'reschedule', 'remove', 'delete', 'cancel', 'unsubscribe', 'subscribe', 'pay', 'renew', 'submit', 'create', 'archive', 'reserve', 'register', 'enroll', 'enrol', 'rsvp', 'invite', 'forward', 'refund', 'checkout', 'accept', 'decline', 'approve', 'confirm', 'notify', 'remind', 'unfollow', 'redeem', 'rename', 'upgrade', 'downgrade',
  // multilingual basics (UI languages): fr, es, de, pt, it imperatives/infinitives of the commonest task verbs
  'réserve', 'réserver', 'achète', 'acheter', 'commande', 'commander', 'envoie', 'envoyer', 'annule', 'annuler', 'remplis', 'remplir', 'paye', 'payer', 'résilie',
  'reserva', 'reservar', 'compra', 'comprar', 'envía', 'envia', 'enviar', 'pide', 'pedir', 'cancela', 'cancelar', 'rellena', 'paga', 'pagar',
  'buche', 'buchen', 'kaufe', 'kaufen', 'sende', 'senden', 'schicke', 'schicken', 'bestelle', 'bestellen', 'kündige', 'kündigen', 'storniere', 'bezahle', 'fülle',
  'compre', 'envie', 'peça', 'cancele', 'preencha', 'pague',
  'prenota', 'invia', 'ordina', 'annulla', 'compila']);
/** Task verbs that are as often nouns: an imperative only when a determiner or pronoun follows ("book a table", "track my parcel", "sign up for"),
 *  or with 4+ words and a destination ("order pizza from dominos", "book flights to lisbon"). Never before "of", "and", "vs". */
export const NOUN_VERBS = new Set(['book', 'order', 'sign', 'log', 'post', 'add', 'download', 'upload', 'update', 'move', 'track', 'monitor', 'share', 'publish', 'message', 'dm', 'mail', 'claim', 'sell', 'list', 'save', 'transfer', 'return', 'follow', 'print', 'install']);
const DETERMINER = new Set(['a', 'an', 'the', 'my', 'our', 'your', 'his', 'her', 'their', 'me', 'us', 'it', 'them', 'him', 'this', 'that', 'these', 'those', 'some', 'all', 'any', 'every', 'each', 'up', 'in', 'into', 'out', 'off', 'on', 'one', 'two', 'three', 'four', 'five', 'six', 'ten', 'both']);
/** The second word that makes a two-word imperative a task ("buy it", "cancel that"); "sign in", "log out" and "add one" are not. */
const ONE_OBJECT = new Set(['it', 'them', 'this', 'that', 'these', 'those', 'my', 'our', 'the', 'a', 'an']);
const NOT_AFTER_VERB = new Set(['of', 'and', 'vs', 'vs.', 'versus', 'or', '&', '-', 'is', 'are', 'was', 'were']);
const DESTINATION = /\s(?:to|for|from|at|on|with|into|via|by|before|tomorrow|tonight|today)\s/i;
/** Verbs that read, which make a task only with a second clause ("find X and …", "open X and …", "go to X and …", "check my …"). */
const COMPOUND_VERBS = new Set(['find', 'open', 'go', 'visit', 'get', 'look', 'search', 'browse', 'gather', 'collect', 'research', 'check', 'read', 'navigate', 'scan']);
/** BOX-1 rule 1: greetings and fillers in front of the request ("hey", "hi", "hello", "yo", "ok", "so", "um", "please", "hey acira", "acira"), each optionally followed by a comma. Stripped before any other rule looks at the text. */
const GREETING = /^(?:(?:hey acira|hi acira|hello acira|hey there|hey|hi|hello|yo|ok|okay|so|um|uh|well|please|pls|plz|kindly|acira)[,!.:]?\s+)+/i;
const POLITE = /^(?:(?:hey acira|hi acira|hello acira|hey there|hey|hi|hello|yo|so|um|uh|well|please|pls|plz|kindly|acira|ok|okay|can you|could you|would you|will you|can u|could u|would you please|help me(?: to)?|i need you to|i want you to|i'd like you to|i would like you to|go ahead and|try to|s'il te plaît|s'il vous plaît|por favor|bitte|per favore)[,!.:]?\s+)+/i;
/** Question starts (R10). English plus the UI languages' commonest ones. */
const QUESTION_START = new Set(['what', "what's", 'whats', 'why', 'how', "how's", 'who', "who's", 'whom', 'whose', 'when', 'where', "where's", 'which', 'is', 'are', 'was', 'were', 'am', 'can', 'could', 'should', 'would', 'will', 'shall', 'does', 'do', 'did', 'has', 'have', 'had', 'may', 'might', 'explain', 'summarize', 'summarise', 'compare', 'tell', 'describe', 'define', 'translate',
  'que', "qu'est-ce", 'quoi', 'pourquoi', 'comment', 'qui', 'quand', 'où', 'quel', 'quelle', 'quels', 'quelles', 'combien', 'est-ce',
  'qué', 'por', 'cómo', 'quién', 'cuándo', 'dónde', 'cuál', 'cuánto', 'cuánta',
  'was', 'warum', 'wieso', 'weshalb', 'wie', 'wer', 'wann', 'wo', 'welche', 'welcher', 'welches',
  'o', 'quem', 'quando', 'onde', 'qual', 'quanto', 'porque',
  'cosa', 'perché', 'chi', 'quale']);
/** Words that are only questions (never a reading verb): the third R9 form ("summarize X and email it") does not apply after them. */
const WH_ONLY = new Set(['what', "what's", 'whats', 'why', 'how', "how's", 'who', "who's", 'whom', 'whose', 'when', 'where', "where's", 'which', 'is', 'are', 'was', 'were', 'am', 'can', 'could', 'should', 'would', 'will', 'shall', 'does', 'do', 'did', 'has', 'have', 'had', 'may', 'might']);
const ACCOUNT = /\bmy\s+(?:inbox|e-?mails?|mail|cart|basket|orders?|calendar|account|accounts|subscriptions?|bookings?|reservations?|tickets?|invoices?|bills?|bank|statements?|messages?|dms|notifications|profile|settings|playlist|drive|documents?|files|meetings?|appointments?)\b/i;
const SCHEDULE = /\b(?:every\s+(?:day|morning|evening|night|week|weekday|weekend|month|hour|monday|tuesday|wednesday|thursday|friday|saturday|sunday|\d+\s+(?:minutes?|hours?|days?|weeks?))|each\s+(?:day|morning|evening|night|week|month)|remind\s+me|daily\s+at|weekly\s+on|every\s+other\s+day)\b/i;
const OPERATORS = /(?:^|\s)(?:site|filetype|ext|intitle|allintitle|inurl|allinurl|intext|before|after|related|cache|define):\S|"[^"]+"|\sOR\s|(?:^|\s)-[\p{L}\d]/u;
const URL_INSIDE = /\bhttps?:\/\/\S+|\bwww\.\S+\.\S+|\b[\w-]+(?:\.[\w-]+)*\.(?:com|org|net|io|dev|app|co|uk|de|fr|es|it|nl|edu|gov|ai)(?:\/\S*)?\b/i;
const CJK = /[぀-ヿ㐀-䶿一-鿿가-힯]/g;

/** Words of the text: whitespace tokens, and for scripts written without spaces (Chinese, Japanese, Korean) one word per two characters. */
export function wordCount(text: string): number {
  let count = 0;
  for (const token of text.split(/\s+/)) {
    if (!token) continue;
    const cjk = token.match(CJK)?.length ?? 0;
    count += cjk >= 2 ? Math.ceil(cjk / 2) + (token.length - cjk > 1 ? 1 : 0) : 1;
  }
  return count;
}

function luhn(digits: string): boolean {
  let sum = 0, double = false;
  for (let index = digits.length - 1; index >= 0; index--) { let digit = digits.charCodeAt(index) - 48; if (double) { digit *= 2; if (digit > 9) digit -= 9; } sum += digit; double = !double; }
  return sum % 10 === 0;
}
function ibanValid(value: string): boolean {
  const moved = value.slice(4) + value.slice(0, 4);
  let remainder = 0;
  for (const char of moved) { const code = /\d/.test(char) ? char : String(char.charCodeAt(0) - 55); for (const digit of code) remainder = (remainder * 10 + Number(digit)) % 97; }
  return remainder === 1;
}
/** R3: card numbers, IBANs, "password: …" and one-time codes. Such text is never guessed as Ask or Agent (and Enter asks before searching it). */
export function sensitiveKind(text: string): Sensitive | undefined {
  const value = text.trim();
  if (value.length > 80) { if (/\b(?:password|passcode|passwd|pwd|pin)\b\s*(?:is|=|:)?\s*\S{3,}/i.test(value)) return 'secret'; return undefined; }
  const compact = value.replace(/[\s-]/g, '');
  if (/^\d{13,19}$/.test(compact) && luhn(compact)) return 'card';
  const iban = value.replace(/\s/g, '').toUpperCase();
  if (/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(iban) && ibanValid(iban)) return 'iban';
  if (/\b(?:password|passcode|passwd|pwd|pin)\b\s*(?:is|=|:)?\s*\S{3,}/i.test(value) && !/^(?:how|what|why|where|when|which|who|reset|change|forgot|forgotten|recover|lost)\b/i.test(value)) return 'secret';
  if (/^\d{6,8}$/.test(compact) && compact.length === value.replace(/\s/g, '').length) return 'code';
  return undefined;
}

/** R4: the text is an address the browser opens as typed (the same test as Enter's own navigation: explicit http(s), localhost, an IP, host:port,
 *  a dotted word with a real top-level name, an acira:// page). No whitespace. */
export function isAddress(text: string): boolean {
  const value = text.trim();
  if (!value || /\s/.test(value)) return false;
  if (/^acira:\/\//i.test(value)) { const target = resolveNavigation(value); return target.contentKind === 'internal' && !target.error; }
  const target = resolveNavigation(value);
  return target.contentKind === 'web' && target.query === undefined && !target.error;
}
/** R5: starts like an address but is not one (a broken URL, or an address followed by more words). Never Agent: an inert Search. */
export function startsLikeAddress(text: string): boolean {
  const value = text.trim();
  if (/^(?:https?:|www\.)/i.test(value)) return true;
  if (/^[a-z][a-z\d+.-]*:\/\//i.test(value)) return true;
  const first = value.split(/\s+/)[0] || '';
  return first !== value && (isAddress(first) || /^[^\s@/?#]+\.[a-z]{2,}\//i.test(first));
}

function stripPolite(text: string): string {
  let value = text.trim().replace(POLITE, '');
  value = value.replace(/^[¿¡]/, '');
  return value;
}
/** BOX-1 rule 1: only the greetings and fillers ("hey", "hi", "ok", "so", "please", "acira"): the polite frames ("can you ...") stay, they are what rule 3 reads. */
export function stripGreeting(text: string): string { return text.trim().replace(GREETING, '').replace(/^[¿¡]/, ''); }
function firstWord(value: string): string { return (value.split(/\s+/)[0] || '').toLowerCase().replace(/[.,:;!?¿¡]+$/g, ''); }

const LATER_ACTION = new RegExp(`(?:^|\\s)(?:and|then|&)\\s+(?:then\\s+)?(?:${[...ACTION_VERBS, ...NOUN_VERBS].map(verb => verb.replace(/[-]/g, '\\-')).join('|')})(?=\\s|$)`, 'i');

/** R9: an imperative task. */
export function imperative(text: string): boolean {
  const value = stripPolite(text), words = value.split(/\s+/).filter(Boolean), first = firstWord(value), second = (words[1] || '').toLowerCase();
  // Two words are enough when the second is a determiner or a host ("buy it", "cancel it", "pay nodejs.org"): the verb and its one object (rule 6).
  if (words.length === 2) return (ACTION_VERBS.has(first) || NOUN_VERBS.has(first)) && (ONE_OBJECT.has(second) || isAddress(words[1]));
  if (words.length < 3) return false;
  if (NOT_AFTER_VERB.has(second)) return false;
  if (ACTION_VERBS.has(first)) return true;
  if (NOUN_VERBS.has(first) && (DETERMINER.has(second) || words.length >= 4 && DESTINATION.test(` ${words.slice(2).join(' ')} `))) return true;
  if (first === 'check' && /^check\s+(?:my|our)\b/i.test(value)) return true;
  if (words.length >= 4 && COMPOUND_VERBS.has(first) && /\s(?:and|then)\s/i.test(value)) return true;
  if (words.length >= 4 && first === 'go' && second === 'to' && /\s(?:and|then)\s/i.test(value)) return true;
  if (words.length >= 4 && !WH_ONLY.has(first) && LATER_ACTION.test(value)) return true;
  if (ACCOUNT.test(value) && !QUESTION_START.has(first)) return true;
  return false;
}

/** Auxiliary-verb starters ("is it ...", "can i ...", "do you ..."): they open a question only with a pronoun or a determiner after them, never "can of beans recipe" or "do re mi". ("was" is also the German "what": it is not here.) */
const AUX = new Set(['is', 'are', 'am', 'can', 'could', 'should', 'would', 'will', 'shall', 'does', 'do', 'did', 'has', 'have', 'had', 'may', 'might']);
const SUBJECT = new Set(['i', 'you', 'he', 'she', 'it', 'we', 'they', 'there', 'this', 'that', 'these', 'those', 'the', 'a', 'an', 'my', 'your', 'our', 'his', 'her', 'their', 'any', 'some', 'anyone', 'anybody', 'everyone', 'someone', 'one']);

/** R10: a question (BOX-1 rule 7): a "?" after 2+ words, a question word with 3+ words (6 after the person turned it into Search three times), or 10+ words. */
export function question(text: string, questionWords = 3): boolean {
  const value = stripPolite(text), words = wordCount(value), first = firstWord(value), second = (value.split(/\s+/)[1] || '').toLowerCase().replace(/[.,:;!?]+$/g, '');
  if (/[?？]\s*$/.test(value) && words >= 2) return true;
  if (/^¿/.test(text.trim()) && words >= 2) return true;
  if (QUESTION_START.has(first) && words >= questionWords && (!AUX.has(first) || SUBJECT.has(second))) return true;
  if (words >= 10 && !URL_INSIDE.test(value)) return true;
  return false;
}

/** Task verbs after a request frame ("can you ...", "i need you to ...", "help me ..."): the verbs that change something, the noun-or-verb ones too (the frame says it is a verb), and "open", "play", "click", "visit", "navigate". "do", "write", "find", "explain" are not: those are answers (Ask). */
const REQUEST_TASK = new Set([...ACTION_VERBS, ...NOUN_VERBS, 'order', 'make', 'get', 'open', 'play', 'click', 'navigate', 'visit', 'checkout', 'login', 'pay', 'reserve']);
function taskAfterFrame(rest: string): boolean {
  const value = stripGreeting(rest).replace(/^to\s+/i, ''), first = firstWord(value), second = (value.split(/\s+/)[1] || '').toLowerCase();
  if (first === 'go' && second === 'to') return true;
  if (first === 'check' && second === 'out') return true;
  if (first === 'make') return /^make\s+(?:a|an|the)\s+(?:reservation|booking|appointment|payment|purchase|order|transfer|deposit|donation)\b/i.test(value);
  if (first === 'get') return /^get\s+(?:me|us|my)\s+(?:an?\s+)?(?:refund|tickets?|table|reservation|ride|cab|taxi|uber|appointment|booking|quote|visa)\b/i.test(value);
  return REQUEST_TASK.has(first);
}
/** "can you ...", "i need you to ...", "i want to ...", "help me ...", "let's ...": a request. What follows decides Ask or Agent. */
const FRAME = /^(?:(?:can|could|would|will)\s+(?:you|u)|(?:i|we)\s+(?:need|want)\s+(?:you\s+)?to|i'd\s+like\s+(?:you\s+)?to|i\s+would\s+like\s+(?:you\s+)?to|help\s+me(?:\s+to)?|let'?s|go\s+ahead\s+and)(?:\s+please)?[,:]?\s+(.+)$/i;
/** First person, no verb yet ("i need a new laptop", "do my taxes"): Ask. */
const FIRST_PERSON = /^(?:i\s+(?:need|want)|i'd\s+like|i\s+would\s+like|do\s+my)\s+\S/i;
/** Text that addresses the assistant itself (BOX-1 rule 3) is never a web search. */
const ADDRESSED = /(?:^|[\s,])(?:(?:can|could|would|will)\s+(?:you|u)|are\s+you|do\s+you|did\s+you|who\s+are\s+you|what\s+are\s+you|(?:i|we)\s+(?:need|want)\s+you\s+to|help\s+me|tell\s+me|show\s+me|give\s+me|for\s+me)(?=$|[\s,.?!])/i;
/** BOX-1 rules 3 and 5: the line is a request to the assistant. task: a task verb follows (Agent), else Ask. null: it is not addressed to the assistant. */
export function assistantRequest(text: string): { task: boolean } | null {
  const value = stripGreeting(text);
  if (wordCount(value) < 2) return null;
  const frame = value.match(FRAME);
  if (frame) return { task: taskAfterFrame(frame[1]) };
  if (FIRST_PERSON.test(value) || /^explain\b/i.test(value)) return { task: false };
  if (ADDRESSED.test(value) && (wordCount(value) >= 3 || /^(?:tell|show|give)\s+me\b/i.test(value))) return { task: false };
  return null;
}
/** BOX-1 rule 4: about the page the person is on ("summarize this page", "translate this"). Ask; where a page exists the Ask carries it (boxRowsFor attach). */
const PAGE_WORDS = /\bthis\s+(?:page|article|site|website|tab|video|pdf|document|post|thread|story|recipe)\b/i;
export function aboutThisPage(text: string): boolean {
  const value = stripPolite(text), first = firstWord(value);
  if (PAGE_WORDS.test(value)) return true;
  return ['summarize', 'summarise', 'tl;dr', 'tldr', 'translate', 'explain'].includes(first) && wordCount(value) < 4;
}

/** UX pass FD (U2-31), rule R16: the person SAYS which mode they want, in words ("find me the cheapest cable, use the agent", "use the agent to ...", "ask acira what ..."). Said in words, it is honoured
 *  before any guess. The phrase has to start or end the line, so a sentence that merely contains it ("how does an agent assistant work") is untouched. */
const SAYS_AGENT = /(?:^|[\s,.;:!–—-])(?:use|using|with|via|let)\s+(?:the\s+|your\s+|acira(?:'s)?\s+)*(?:agent|assistant|ai)\s*[.!]*$|^(?:please\s+)?(?:use|let)\s+(?:the\s+|your\s+|acira(?:'s)?\s+)*(?:agent|assistant)\s+(?:to|and)\s+\S/i;
const SAYS_ASK = /(?:^|[\s,.;:!–—-])(?:ask|using|with|via)\s+acira\s*[.!?]*$|^(?:please\s+)?ask\s+acira\s+(?:to|about|if|whether|what|why|how|when|where|who|which|for)\s+\S/i;
export function saysMode(text: string): 'agent' | 'ask' | null {
  const value = text.trim();
  if (wordCount(value) < 3) return null;
  if (SAYS_AGENT.test(value)) return 'agent';
  if (SAYS_ASK.test(value)) return 'ask';
  return null;
}

const EMPTY: Intent = { mode: 'idle', rule: 'R1', manual: false };

/** The box's decision for this text. Synchronous, deterministic, no I/O. */
export function classifyInput(input: IntentInput): Intent {
  const text = input.text ?? '';
  const value = text.trim();
  const ai = input.ai !== false, model = input.model !== false;
  // R0: the person's choice (an AI mode they can no longer use falls back to the guess).
  if (input.override && (ai || input.override === 'go' || input.override === 'search') && value) {
    if (input.override !== 'go' || isAddress(value)) return { mode: input.override, rule: 'R0', manual: true, ...(sensitiveKind(value) ? { sensitive: sensitiveKind(value) } : {}) };
  }
  if (!value) return EMPTY;
  const sensitive = sensitiveKind(value);
  if (sensitive) return { mode: 'search', rule: 'R3', manual: false, sensitive };
  if (isAddress(value)) return { mode: 'go', rule: 'R4', manual: false };
  if (startsLikeAddress(value)) return { mode: 'search', rule: 'R5', manual: false };
  if (/^![a-z0-9]/i.test(value) || OPERATORS.test(value) || input.isKeyword?.(value)) return { mode: 'search', rule: 'R6', manual: false };
  // BOX-3 "Detect questions and tasks" off: only the address tests above, then Search; Tab and the segments are the only way to Ask or Agent.
  if (ai && input.detect !== false) {
    const pasteCap = Boolean(input.pasted) && (input.typedAfterPaste ?? 0) < 3;
    const agent = (rule: IntentRule): Intent => ({ mode: 'ask', rule, manual: false, task: true, ...(pasteCap ? { pasteCapped: true } : {}) });
    const said = saysMode(value);
    if (said) return said === 'agent' ? agent('R16') : { mode: 'ask', rule: 'R16', manual: false };
    const task = imperative(value.replace(/(?:^|\s)@[\p{L}\d_-]+/gu, ' ').trim());
    if (SCHEDULE.test(value) && wordCount(value) >= 3) return agent('R7');
    if (/(?:^|\s)@[\p{L}\d_-]+/u.test(value) && model) return task ? agent('R8') : { mode: 'ask', rule: 'R8', manual: false };
    if (task) return agent('R9');
    // BOX-1 rules 3-5: a request to the assistant (Ask, or Agent once a task verb follows), then text about the page the person is on. Both hold with no model too: the box then says "Connect your AI".
    const requested = assistantRequest(value);
    if (requested) return requested.task ? agent('R14') : { mode: 'ask', rule: 'R14', manual: false };
    if (aboutThisPage(value)) return { mode: 'ask', rule: 'R15', manual: false };
    // BOX-3 "Questions go to": Search skips only this rule; a line addressed to the assistant above is always Ask.
    if (model ? question(value, input.questionWords ?? 3) : /[?？]\s*$/.test(value) && wordCount(value) >= 2) { if (input.questionsTo !== 'search') return { mode: 'ask', rule: 'R10', manual: false }; }
    else if (input.multiline && model) return { mode: 'ask', rule: 'R11', manual: false };
  }
  if (input.localMatch) return { mode: 'go', rule: 'R12', manual: false };
  if (ai && model && input.preferAsk && input.detect !== false && wordCount(value) >= 4) return { mode: 'ask', rule: 'R13', manual: false };
  return { mode: 'search', rule: 'R13', manual: false };
}

/** The modes Tab cycles through for this text, in order: Search, Ask Acira, then Go (only for an address). */
export function availableModes(text: string, ai: boolean): BoxMode[] {
  const modes: BoxMode[] = ['search'];
  if (ai) modes.push('ask');
  if (isAddress(text)) modes.push('go');
  return modes;
}
/** Tab / Shift+Tab: the next mode after the one shown. */
export function cycleMode(current: BoxMode | 'idle', text: string, ai: boolean, back = false): BoxMode {
  const modes = availableModes(text, ai);
  const index = modes.indexOf(current === 'idle' ? 'search' : current);
  const next = index < 0 ? 0 : (index + (back ? modes.length - 1 : 1)) % modes.length;
  return modes[next];
}
export const isAiMode = (mode: BoxMode | 'idle'): mode is 'ask' => mode === 'ask';
