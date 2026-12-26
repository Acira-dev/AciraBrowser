// SPDX-License-Identifier: AGPL-3.0-only
// R101 plat r2 (founder, 21 Nov night): a short sentence typed while a task works that means "stop" ("stop", "stop please", "cancel", "abort" and the same in the other languages) is the person
// pressing Stop, not a message for the queue. A small EXACT list, no model, no fuzzy matching: the whole message (lower-cased, trailing punctuation removed) must be one of the stop words,
// optionally with one polite word before or after it. Anything longer is an ordinary message. This is the PANEL's copy (it must not put such a sentence in the waiting tray); packages/agent-core/src/runtime/stop-phrases.ts is the one the core decides with, and a test compares the two lists.

/** The stop words, per language (13: en fr es de it pt nl ru zh ja ko ar hi) plus Turkish. */
export const STOP_WORDS: readonly string[] = [
  // en
  'stop', 'stop it', 'stop that', 'stop now', 'cancel', 'cancel it', 'cancel that', 'abort', 'halt', 'quit', 'enough', 'stop the task', 'cancel the task',
  // fr
  // i18n-ignore: a code token, never shown as text
  'arrête', 'arrete', 'arrête-toi', 'arrête ça', 'arrête tout', 'stoppe', 'annule', 'annuler', 'annule tout', 'ça suffit', 'stop tout',
  // es
  // i18n-ignore: a code token, never shown as text
  'para', 'detente', 'detén', 'basta', 'alto', 'cancela', 'cancelar', 'cancélalo', 'detén la tarea', 'para ya',
  // de
  'stopp', 'stoppen', 'halt an', 'hör auf', 'hoer auf', 'abbrechen', 'brich ab', 'beende', 'genug', 'abbruch',
  // it
  'ferma', 'fermati', 'fermo', 'basta', 'annulla', 'annullare', 'interrompi', 'smetti',
  // pt
  'pare', 'parar', 'pára', 'para tudo', 'cancele', 'cancelar', 'cancela', 'chega', 'interrompa',
  // nl
  'stop', 'stoppen', 'annuleer', 'annuleren', 'houd op', 'genoeg', 'breek af',
  // ru
  'стоп', 'стой', 'остановись', 'остановите', 'хватит', 'отмена', 'отмени', 'прекрати', 'прекратите',
  // zh
  '停', '停止', '停下', '停下来', '别做了', '不要做了', '取消', '算了', '住手',
  // ja
  '止めて', 'とめて', '停止', 'やめて', 'やめろ', 'ストップ', 'キャンセル', '中止', '中止して',
  // ko
  '중지', '멈춰', '멈추세요', '그만', '그만해', '취소', '정지',
  // ar
  'توقف', 'قف', 'أوقف', 'إلغاء', 'الغ', 'كفى', 'ألغ',
  // hi
  'रुको', 'रुकिए', 'बंद करो', 'रोको', 'रद्द करो', 'बस', 'रद्द',
  // tr
  'dur', 'durdur', 'iptal', 'iptal et', 'yeter',
]

/** One polite word may stand before or after a stop word. */
export const POLITE_WORDS: readonly string[] = [
  // i18n-ignore: a code token, never shown as text
  'please', 'pls', 'now', "s'il vous plaît", "s'il te plaît", 'svp', 'por favor', 'ya', 'bitte', 'per favore', 'por favor', 'alsjeblieft', 'alstublieft',
  'пожалуйста', '请', '請', 'お願い', 'お願いします', 'ください', '제발', '주세요', 'من فضلك', 'कृपया', 'lütfen',
]

const STOP = new Set(STOP_WORDS.map((w) => w.toLowerCase()))
const POLITE = POLITE_WORDS.map((w) => w.toLowerCase()).sort((a, b) => b.length - a.length)

const normalize = (text: string): string =>
  text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s]+/g, ' ')
    .replace(/^[\s"'“”«»¿¡(\[]+|[\s.,;:!?"'“”«»)\]。！？、…]+$/gu, '')
    .trim()

/** True when the WHOLE message is a stop phrase (a stop word, with at most one polite word around it). Deterministic; no model. */
export function isStopPhrase(text: string): boolean {
  if (typeof text !== 'string' || text.length === 0 || text.length > 60) return false
  const t = normalize(text)
  if (!t) return false
  if (STOP.has(t)) return true
  for (const p of POLITE) {
    if (t.startsWith(p + ' ') && STOP.has(normalize(t.slice(p.length)))) return true
    if (t.endsWith(' ' + p) && STOP.has(normalize(t.slice(0, t.length - p.length)))) return true
    // CJK has no spaces: "停止请", "请停止"
    if (/[　-鿿가-힯]/.test(p) && ((t.startsWith(p) && STOP.has(normalize(t.slice(p.length)))) || (t.endsWith(p) && STOP.has(normalize(t.slice(0, t.length - p.length)))))) return true
  }
  return false
}
