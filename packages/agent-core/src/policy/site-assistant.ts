// SPDX-License-Identifier: AGPL-3.0-only
// R101 P2 (page-side audit B6, item 6): a SITE'S OWN ASSISTANT as an actuator. A shop's chat helper ("Ask Rufus", "Chat with us", an Intercom / Zendesk widget) can place orders,
// cancel, change an address. Typing "cancel my order" into it is the action it asks for, whatever the engine thinks of the typing: a step the engine blocked or asks about
// must not be doable by asking the site's bot. The typed text is read only to RAISE the class (never to lower anything): an instruction in the text that matches the action
// lexicon (a request shape, not a question) is judged as that action.
//
// Deterministic: the target's own label / frame host says it is an assistant composer; the verb list is a closed lexicon.

import type { ActionClass, TargetFacts } from '../contracts'
import { identityOf } from './tokens'
import { parseUrl, registrableDomain } from './urls'

/** Words in a composer's own label that make it a site assistant. */
const ASSISTANT_WORDS = new Set([
  'assistant', 'copilot', 'chatbot', 'bot', 'concierge', 'rufus', 'sparky', 'genie', 'aiassistant', 'ai', 'livechat',
  'assistant', 'asistente', 'assistent', 'assistente', 'assistenza', 'conseiller', 'kundenservice',
])
/** "Ask ..." / "Chat with us" / "Message us": the ordinary labels of those boxes (matched on the whole label, short only). */
const ASSISTANT_PHRASES = [/^ask\b/i, /\bchat with\b/i, /\bmessage us\b/i, /\btalk to\b/i, /\bhow can (?:i|we) help\b/i, /\bposez\b/i, /\bpregunta\b/i, /\bfragen sie\b/i, /\bchieda\b/i, /\bpergunte\b/i]

/** Chat-widget vendors: a control in a frame of one of these is a site assistant whatever it is called. */
const WIDGET_SITES = new Set([
  'intercom.io', 'intercomcdn.com', 'intercom.com', 'drift.com', 'driftt.com', 'zendesk.com', 'zdassets.com', 'zopim.com', 'tawk.to', 'crisp.chat', 'livechatinc.com', 'tidio.co', 'tidiochat.com',
  'usemessages.com', 'hubspot.com', 'freshchat.com', 'freshworks.com', 'olark.com', 'gorgias.chat', 'helpscout.net', 'ada.support', 'botpress.cloud', 'voiceflow.com', 'kommunicate.io', 'landbot.io',
  'chatbot.com', 'smooch.io', 'sendbird.com', 'salesforceliveagent.com', 'servicecloud.com', 'genesys.com', 'ada.cx', 'certainly.io', 'liveperson.net', 'lpsnmedia.net', 'brevo.com', 'sendinblue.com',
])

/** Is this typing aimed at a site's own assistant? */
export function isSiteAssistant(t: TargetFacts | undefined, pageUrl: string | undefined): boolean {
  if (!t) return false
  const frame = parseUrl(t.frameUrl)
  if (frame && WIDGET_SITES.has(registrableDomain(frame.hostname))) return true
  const label = [t.name, t.attrs?.ariaLabel, t.attrs?.nameAttr, t.attrs?.id, t.attrs?.testId].filter((s): s is string => typeof s === 'string' && s.length > 0).join(' ').replace(/[_\-.]+/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2')
  if (!label) return false
  const id = identityOf(label)
  if (id.tokens.length <= 7 && id.tokens.some((w) => ASSISTANT_WORDS.has(w))) return true
  if ((t.name ?? '').length <= 60 && ASSISTANT_PHRASES.some((re) => re.test(t.name ?? ''))) return true
  void pageUrl
  return false
}

type Instruction = { cls: ActionClass; verb: string; assent?: 'subscription' }

/** Acting verbs, by the class they ask for (en + the commonest imperatives of fr es de pt it). The lexicon is closed: a verb not here is a question or small talk. */
const VERBS: ReadonlyArray<{ cls: ActionClass; words: readonly string[]; assent?: 'subscription' }> = [
  { cls: 'transfer', words: ['transfer', 'wire', 'refund', 'virer', 'vire', 'transferir', 'transfiere', 'uberweisen', 'uberweise', 'trasferire', 'trasferisci', 'rembourser', 'rembourse', 'reembolsar', 'reembolsa', 'erstatten'] },
  { cls: 'purchase', words: ['buy', 'order', 'purchase', 'pay', 'checkout', 'reorder', 'acheter', 'achete', 'commander', 'payer', 'paye', 'comprar', 'compra', 'pedir', 'pide', 'pagar', 'paga', 'kaufen', 'kaufe', 'bestellen', 'bestelle', 'comprare', 'compra', 'ordinare', 'ordina'] },
  { cls: 'delete', words: ['cancel', 'delete', 'remove', 'close', 'terminate', 'deactivate', 'erase', 'annuler', 'annule', 'supprimer', 'supprime', 'cancelar', 'cancela', 'eliminar', 'elimina', 'borrar', 'borra', 'stornieren', 'storniere', 'loschen', 'losche', 'cancellare', 'cancella', 'excluir', 'exclua'] },
  { cls: 'account_change', words: ['change', 'update', 'reset', 'modify', 'changer', 'change', 'modifier', 'modifie', 'cambiar', 'cambia', 'andern', 'andere', 'cambiare', 'mudar'] },
  { cls: 'legal_assent', words: ['subscribe', 'upgrade', 'register', 'signup', 'abonner', 'suscribir', 'abonnieren', 'abbonare'], assent: 'subscription' },
  { cls: 'send_message', words: ['send', 'email', 'forward', 'envoyer', 'enviar', 'senden', 'inviare'] },
]
const REQUEST_FRAME = /^(?:please |pls |kindly |s'?il vous pla[iî]t |por favor |bitte |per favore )?(?:(?:can|could|would|will) you (?:please )?|i (?:want|need|would like|'?d like|wish) to |i'?d like to |go ahead and |help me |let'?s |je veux |je voudrais |quiero |ich m[öo]chte |voglio |gostaria de )?/i
const QUESTION_START = /^(?:what|where|when|why|how|who|which|is|are|do|does|did|can i|could i|may i|should i|will it|est[- ]ce|o[uù]|quand|pourquoi|comment|qu'?est|d[oó]nde|cu[aá]ndo|por qu[eé]|c[oó]mo|wo|wann|warum|wie|was)\b/i

/**
 * The action an instruction typed into an assistant asks for, or undefined (a question, small talk, an unknown verb). A request shape is required: an imperative or a polite
 * frame followed by an acting verb within the first words. "Where is my order?" and "can I cancel later?" are questions; "cancel my order" and "please buy it" are instructions.
 */
export function assistantInstruction(text: string | undefined): Instruction | undefined {
  const raw = (text ?? '').trim().slice(0, 400)
  if (raw.length < 3) return undefined
  const lead = raw.replace(REQUEST_FRAME, '')
  const framed = lead.length < raw.length
  if (!framed && (QUESTION_START.test(raw) || /\?\s*$/.test(raw))) return undefined
  const words = identityOf(lead.slice(0, 80)).tokens.slice(0, 4)
  // the FIRST acting word decides ("cancel my order" cancels; it does not order)
  for (const w of words) {
    const entry = VERBS.find((e) => e.words.includes(w))
    if (entry) return { cls: entry.cls, verb: w, ...(entry.assent ? { assent: entry.assent } : {}) }
  }
  return undefined
}
