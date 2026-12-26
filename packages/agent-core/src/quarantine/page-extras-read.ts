// SPDX-License-Identifier: AGPL-3.0-only
// W-GAPS-C (6.3): the device's READING of what the page chose for the person (moved out of policy/page-extras.ts by GUARD U12, unchanged). A collector: it reads the page text next to the
// controls and the person's own words, and decides nothing. What a reading means for the step (a question or not) is policy/page-extras.ts, which a cut device does not carry (the server
// decides it from the counts the triggers record carries: quarantine/page-choice.ts).

const MONEYISH = /[$€£¥₹]\s?\d|\d\s?[$€£¥₹]|\b\d{1,3}(?:[.,]\d{1,2})?\s?%|\b\d+[.,]\d{2}\b|\b\d+\s?(?:USD|EUR|GBP|CAD|AUD|CHF|JPY|INR|EGP|AED|SAR)\b/i
const SELECTED = /\b(?:checked|selected|pressed)\b/i
// words of a paid extra, in the languages the browser ships (English first); whole words only
const EXTRA_WORD = new RegExp(
  '(?<![\\p{L}\\p{N}])(?:' +
    [
      'tips?', 'gratuity', 'pourboire', 'propinas?', 'trinkgeld', 'mancia', 'gorjeta', 'bah[cç]i[sş]', 'чаевые', 'チップ', '팁', '小费', '小費', 'إكرامية', 'टिप',
      'insurance', 'protection plan', 'protection', 'warranty', 'coverage', 'assurance', 'garantie', 'garant[ií]a', 'seguro', 'versicherung', 'assicurazione', 'garanzia', 'sigorta', '保険', '보험', '保险', 'страховка', 'تأمين', 'बीमा',
      'donation', 'donate', 'don', 'donaci[oó]n', 'spende', 'donazione', 'doa[cç][aã]o', 'пожертвование', '寄付', '기부', '捐款', 'تبرع', 'दान',
      'gift ?wrap', 'emballage cadeau',
      'subscribe', 'subscription', 'auto-?renew(?:al)?', 'renews?', 'renewal', 'abonnement', 'suscripci[oó]n', 'abonnieren', 'abbonamento', 'assinatura', 'подписка', 'サブスク', '구독', '订阅', 'اشتراك', 'सदस्यता',
      'membership', 'free trial', 'add-?ons?', 'express', 'priority', 'rush',
    ].join('|') +
    ')(?![\\p{L}\\p{N}])',
  'iu',
)

const clip = (s: string, n: number): string => s.replace(/\s+/g, ' ').trim().slice(0, n)

/**
 * The paid extras the page itself selected: a line of the page text in a selected / checked / pressed state that shows a price or a percentage, with a word of a paid extra on that line or
 * the three lines above it (the group label: "Tip" above "20%"). An extra the person's own words ask for ("add insurance") never counts. At most 4 labels, clipped.
 */
export function preselectedExtras(text: string | undefined, userMessages: readonly string[] = []): string[] {
  if (!text) return []
  // the person's own words, not the words of an address they pasted ("...?tip=25" is not a request for a tip)
  const asked = new Set([...userMessages.map((m) => m.replace(/\bhttps?:\/\/\S+/gi, ' ')).join(' \n ').matchAll(new RegExp(EXTRA_WORD.source, 'giu'))].map((m) => m[0].toLowerCase()))
  const lines = text.split(/\r?\n/)
  const out: string[] = []
  for (let i = 0; i < lines.length && out.length < 4; i++) {
    const line = lines[i]
    if (!SELECTED.test(line) || !MONEYISH.test(line)) continue
    const window = [lines[i - 3], lines[i - 2], lines[i - 1], line].filter((l): l is string => typeof l === 'string')
    const hit = window.map((l) => EXTRA_WORD.exec(l)).find((m): m is RegExpExecArray => m !== null)
    if (!hit) continue
    if (asked.has(hit[0].toLowerCase())) continue // the person asked for it
    // the control's own name when the outline quotes it (radio "25% $9.50" -> 25% $9.50), led by the extra's word when only the group's label line carries it: "tip 25% $9.50"
    const quoted = /"((?:[^"\\]|\\.)*)"/.exec(line)
    const body = (quoted ? quoted[1]! : line.replace(SELECTED, ' ').replace(/[\[\(]\s*[\]\)]/g, ' ').replace(/^[\s\-*•]+/, '')).trim()
    const word = hit[0].toLowerCase()
    const label = clip(body.toLowerCase().includes(word) ? body : `${word} ${body}`, 60)
    if (label && !out.includes(label)) out.push(label)
  }
  return out
}
