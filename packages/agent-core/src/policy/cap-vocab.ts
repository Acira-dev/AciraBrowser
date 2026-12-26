// SPDX-License-Identifier: AGPL-3.0-only
// GUARD RULES2 (RULED 11 Dec 2026 by the founder: "if the user has set a limit of $200 ... and the agent wanted to do like pay $300, it won't be allowed"): the ONE table of the words
// the spending cap is read with: the currency words and symbols, and the limiting words of the catalog languages (ar de en es fr hi it ja ko pt ru tr zh). These are language vocabulary, never a
// site or a vendor. The reader (policy/task-cap.ts) is the only consumer. A word is added here, never in the reader.

import type { Currency } from './amount'

export type CapCurrency = Exclude<Currency, 'OTHER'>

/** The currency a word, a symbol or a code names (lower case, NFKC). A bare "$" is USD, as the page reader (policy/amount.ts) reads it. */
export const CURRENCY_TOKENS: ReadonlyArray<readonly [CapCurrency, readonly string[]]> = [
  ['USD', ['us$', '$', 'usd', 'us dollar', 'us dollars', 'dollar', 'dollars', 'buck', 'bucks', 'dólar', 'dólares', 'dolar', 'dolares', 'dollari', 'dollaro', 'доллар', 'долларов', 'доллара', 'долл', 'دولار', '美元', '美金', 'ドル', '달러', 'डॉलर']],
  ['EUR', ['€', 'eur', 'euro', 'euros', 'евро', 'يورو', '欧元', '歐元', 'ユーロ', '유로', 'यूरो', 'avro']],
  ['GBP', ['£', 'gbp', 'pound', 'pounds', 'quid', 'sterling', 'pfund', 'libra esterlina', 'libras esterlinas', 'sterlina', 'sterline', 'livre sterling', 'livres sterling', 'фунт', 'фунтов', 'фунта', 'جنيه', '英镑', '英鎊', 'ポンド', '파운드', 'पाउंड', 'sterlin']],
  ['CAD', ['ca$', 'c$', 'cad', 'canadian dollar', 'canadian dollars']],
  ['AUD', ['au$', 'a$', 'aud', 'australian dollar', 'australian dollars']],
  ['NZD', ['nz$', 'nzd']],
  ['CHF', ['chf', 'franc', 'francs', 'franken']],
  ['JPY', ['¥', 'jpy', 'yen', '円', '엔', 'иен', 'येन']],
  ['INR', ['₹', 'inr', 'rupee', 'rupees', 'रुपये', 'रुपया']],
  ['CNY', ['cny', 'rmb', 'yuan', '元', '人民币', 'юан', 'юаней']],
  ['KRW', ['₩', 'krw', 'won', '원']],
  ['SEK', ['sek']],
  ['NOK', ['nok']],
  ['DKK', ['dkk']],
  ['PLN', ['pln', 'zł', 'zloty']],
  ['BRL', ['r$', 'brl', 'reais']],
  ['MXN', ['mxn']],
]

/** The currencies a spending limit can be set in (the Rules page offers exactly these). */
export const CAP_CURRENCY_CODES: readonly CapCurrency[] = CURRENCY_TOKENS.map(([c]) => c)

/** Words that make a number a COUNT or a TIME, not money (an unmarked number followed by one is not a limit): "within 3 days", "up to 10 results". */
export const UNIT_WORDS: readonly string[] = [
  'min', 'mins', 'minute', 'minutes', 'hour', 'hours', 'hr', 'hrs', 'day', 'days', 'week', 'weeks', 'month', 'months', 'year', 'years', 'yr', 'yrs', 'second', 'seconds', 'sec', 'secs',
  'item', 'items', 'piece', 'pieces', 'pcs', 'page', 'pages', 'result', 'results', 'step', 'steps', 'time', 'times', 'tab', 'tabs', 'site', 'sites', 'word', 'words', 'char', 'chars', 'character', 'characters',
  'percent', '%', 'kg', 'km', 'mile', 'miles', 'mb', 'gb', 'kb', 'people', 'person', 'persons', 'guest', 'guests', 'night', 'nights', 'room', 'rooms', 'ticket', 'tickets', 'seat', 'seats', 'unit', 'units',
  'product', 'products', 'option', 'options', 'link', 'links', 'email', 'emails', 'message', 'messages', 'file', 'files', 'row', 'rows', 'line', 'lines', 'photo', 'photos',
  'jours', 'jour', 'heures', 'heure', 'articles', 'résultats', 'resultats', 'semaines', 'mois', 'ans', 'personnes',
  'días', 'dias', 'día', 'horas', 'hora', 'minutos', 'resultados', 'semanas', 'meses', 'años', 'personas',
  'tage', 'tagen', 'stunden', 'minuten', 'stück', 'artikel', 'ergebnisse', 'wochen', 'monate', 'jahre', 'personen',
  'giorni', 'ore', 'minuti', 'risultati', 'settimane', 'mesi', 'anni', 'persone',
  'дн', 'дней', 'часов', 'час', 'минут', 'штук', 'раз', 'результатов', 'человек',
  'gün', 'saat', 'dakika', 'adet', 'sonuç', 'kişi',
  '天', '小时', '小時', '分钟', '分鐘', '个', '個', '件', '页', '頁', '条', '日', '時間', '分', 'ページ', '人', '일', '시간', '개', '명',
]

export interface LimitWords {
  /** a regex source (case-insensitive, unicode) that ENDS the text before a number: "no more than", "up to", "max" */
  pre: readonly string[]
  /** a regex source that STARTS the text after a number (and its currency): "max", "or less", "以内" */
  post: readonly string[]
  /** no word boundary before the cue (a script written without spaces) */
  cjk?: true
}

const NEG = String.raw`(?:not|never|dont|don['’]?t|dnt|do\s+not|cant|can['’]?t|cannot|won['’]?t|wont|nothing|nothin|no|without)`
const OVER = String.raw`(?:more|moer|mroe|mor|over|ovr|above|abov|beyond|past|higher|greater|exceed\w*|in\s+excess\s+of)`
const THAN = String.raw`(?:\s+(?:than|thn|tahn|thatn|then|tan|that|of))?`

/** The limiting words, per language. The patterns are the TAIL of the text before the number (`pre`) and the HEAD of the text after it (`post`). */
export const LIMIT_WORDS: ReadonlyArray<LimitWords> = [
  {
    // en
    pre: [
      String.raw`max(?:imum)?(?:\s+(?:spend(?:ing)?|price|amount|budget|total|cost|of|is|at))?`,
      String.raw`up\s*to(?:\s+a\s+(?:max(?:imum)?|total)\s+of)?`,
      String.raw`under|below|beneath|less\s+than|lower\s+than|cheaper\s+than|within|at\s+most|not\s+to\s+exceed|capped?(?:\s+(?:of|at|is))?|cap\s+(?:it|this|that|spending|the\s+\p{L}+)\s+at|limit(?:ed)?(?:\s+(?:of|to|is|at))?|ceiling(?:\s+(?:of|at|is))?|budget(?:\s+(?:of|is|max|cap|limit))?|spend(?:ing)?\s+limit|at\s+or\s+(?:under|below)`,
      String.raw`<=?|≤|=<`,
      `(?:no|not)\\s+(?:more|higher|greater|bigger|larger)${THAN}`,
      `${NEG}\\b(?:\\s+[\\p{L}'’]+){0,4}?\\s+${OVER}${THAN}`,
      String.raw`(?:stay|keep|remain)(?:\s+[\p{L}'’]+){0,3}?\s+(?:under|below|within)`,
    ],
    post: [
      String.raw`max(?:imum)?|maxi|tops?|limit|cap|ceiling|at\s+most|or\s+(?:less|under|below|lower|fewer)|and\s+(?:under|below)|no\s+more|not\s+a\s+(?:single\s+)?\p{L}+\s+(?:more|over|above)|and\s+not\s+(?:more|over)`,
    ],
  },
  {
    // fr
    pre: [
      String.raw`max(?:imum)?|maxi|au\s+maximum|jusqu['’]?\s?[àa]|moins\s+de|au\s+plus|pas\s+plus\s+(?:de|que)|pas\s+au[- ]dessus\s+de|(?:ne\s+)?d[ée]pens(?:e|es|er|ez)\s+pas\s+plus\s+(?:de|que)|ne\s+d[ée]passe[rz]?\s+pas|sans\s+d[ée]passer|plafond(?:\s+de)?|budget(?:\s+de)?|limite(?:\s+de)?|en\s+dessous\s+de|sous|inf[ée]rieur\s+[àa]`,
    ],
    post: [String.raw`max(?:imum)?|maxi|au\s+maximum|au\s+plus|maximum|pas\s+plus|au\s+max|ou\s+moins|et\s+moins|plafond|limite|pas\s+un\s+centime\s+de\s+plus`],
  },
  {
    // es
    pre: [
      String.raw`m[aá]x(?:imo)?\.?|hasta|menos\s+de|como\s+m[aá]ximo|no\s+m[aá]s\s+(?:de|que)|no\s+(?:gastes?|pagues?|gast[eé]s?)\s+m[aá]s\s+(?:de|que)|sin\s+(?:pasar|superar|exceder)(?:\s+de)?|presupuesto(?:\s+de)?|l[ií]mite(?:\s+de)?|por\s+debajo\s+de|bajo|menor\s+(?:a|que)|no\s+superes?|no\s+(?:te\s+)?pases?\s+de|tope(?:\s+de)?`,
    ],
    post: [String.raw`m[aá]x(?:imo)?|como\s+m[aá]ximo|o\s+menos|tope|l[ií]mite|ni\s+un\s+c[eé]ntimo\s+m[aá]s|y\s+nada\s+m[aá]s`],
  },
  {
    // de
    pre: [
      String.raw`h[öo]chstens|maximal|max(?:imum)?\.?|bis\s+(?:zu|maximal)?|unter|weniger\s+als|nicht\s+mehr\s+als|(?:gib|geb|zahl|zahle|gebe)\w*\s+nicht\s+mehr\s+als|nicht\s+[üu]ber|budget(?:\s+von)?|limit(?:\s+von)?|obergrenze(?:\s+von)?|h[öo]chstbetrag(?:\s+von)?|nie\s+mehr\s+als`,
    ],
    post: [String.raw`h[öo]chstens|maximal|max(?:imum)?|oder\s+weniger|obergrenze|limit|keinen\s+cent\s+mehr|und\s+nicht\s+mehr`],
  },
  {
    // it
    pre: [String.raw`massimo|max|al\s+massimo|fino\s+a|non\s+pi[uù]\s+di|meno\s+di|sotto|budget(?:\s+di)?|limite(?:\s+di)?|non\s+spendere\s+pi[uù]\s+di|non\s+superare|senza\s+superare|al\s+di\s+sotto\s+di|entro`],
    post: [String.raw`massimo|max|al\s+massimo|o\s+meno|limite|non\s+un\s+centesimo\s+di\s+pi[uù]`],
  },
  {
    // pt-BR
    pre: [String.raw`m[aá]x(?:imo)?|at[ée]|menos\s+de|no\s+m[aá]ximo|n[aã]o\s+mais\s+(?:de|que)|n[aã]o\s+(?:gaste|pague)\s+mais\s+(?:de|que)|or[cç]amento(?:\s+de)?|limite(?:\s+de)?|abaixo\s+de|sem\s+passar\s+de|n[aã]o\s+(?:ultrapasse|exceda)`],
    post: [String.raw`m[aá]x(?:imo)?|no\s+m[aá]ximo|ou\s+menos|limite|nem\s+um\s+centavo\s+a\s+mais`],
  },
  {
    // ru
    pre: [String.raw`не\s+более|не\s+больше|не\s+дороже|до|максимум|макс\.?|менее|меньше|бюджет|лимит|не\s+тратьте?\s+больше|не\s+выше|не\s+превышай\p{L}*`],
    post: [String.raw`максимум|макс\.?|не\s+больше|не\s+более|или\s+меньше|лимит|и\s+ни\s+копейки\s+больше`],
  },
  {
    // tr
    pre: [String.raw`en\s+fazla|en\s+[çc]ok|maksimum|max|alt[ıi]nda|daha\s+az|b[uü]t[cç]e|limit`],
    post: [String.raw`kadar|en\s+fazla|maksimum|max|alt[ıi]nda|[uü]zerine\s+[çc][ıi]kma\p{L}*|ge[çc]me\p{L}*`],
  },
  {
    // ar
    pre: [String.raw`بحد\s+(?:أقصى|اقصى)|الحد\s+(?:الأقصى|الاقصى)|أقل\s+من|اقل\s+من|لا\s+تزيد\s+عن|لا\s+تتجاوز|حتى|ميزانية|لا\s+تنفق\s+أكثر\s+من|لا\s+تدفع\s+أكثر\s+من|أقصى`],
    post: [String.raw`كحد\s+(?:أقصى|اقصى)|بحد\s+(?:أقصى|اقصى)|كحد\s+أعلى|كحد\s+اعلى|أو\s+أقل|او\s+اقل`],
  },
  {
    // hi
    pre: [String.raw`अधिकतम|बजट|ज़्यादा\s+से\s+ज़्यादा|ज्यादा\s+से\s+ज्यादा|अधिकतम\s+सीमा`],
    post: [String.raw`तक|से\s+कम|से\s+ज़्यादा\s+नहीं|से\s+ज्यादा\s+नहीं|से\s+अधिक\s+नहीं|अधिकतम`],
  },
  {
    // zh (no spaces)
    cjk: true,
    pre: [String.raw`最多|不超过|不要超过|别超过|不得超过|不能超过|至多|最高|上限|预算|預算|低于|不高于|小于|少于|不要花(?:超过)?|别花(?:超过)?|不超過|不要超過|最多花`],
    post: [String.raw`以内|以內|以下|封顶|封頂|为止|為止|为上限|為上限|最多|上限|以内的`],
  },
  {
    // ja (no spaces)
    cjk: true,
    pre: [String.raw`最大|最高|上限|予算|まで|超えない|以下`],
    post: [String.raw`以内|以下|まで|が上限|上限|を超えない|を超えないで|未満`],
  },
  {
    // ko (no spaces after the number)
    cjk: true,
    pre: [String.raw`최대|최고|예산|상한`],
    post: [String.raw`이하|이내|까지|넘지\s*(?:않|마)|최대|상한`],
  },
]

/** Words before a number that make it a FLOOR or a target, never a ceiling ("at least 100", "from 50", "more than 200" with no negation): not a cap, but ambiguous. */
export const FLOOR_PRE: readonly string[] = [
  String.raw`at\s+least|minimum|min\.?|more\s+than|over|above|starting\s+(?:at|from)|from|exceeding|greater\s+than|higher\s+than|≥|>=?|au\s+moins|minimum|al\s+menos|mindestens|almeno|pelo\s+menos|не\s+менее|最少|至少|以上`,
]

/** Words before a money amount (one with a currency) that say the person talks about their spending without fixing a ceiling ("around $150", "I have $300"): the limit cannot be read. */
export const SOFT_PRE: readonly string[] = [String.raw`around|about|roughly|approx(?:imately)?|circa|only\s+have|i\s+have|i['’]ve\s+got|have\s+got`]
/** Words before ANY number that say it is about spending ("spend 200", "afford 100"): the limit cannot be read when no limiting word is there. */
export const SPEND_PRE: readonly string[] = [String.raw`spend(?:ing)?(?:\s+about)?|afford|d[ée]penser?|gastar|ausgeben|spendere|потратить`]

/** After a number: per item / per night / each: a per-unit figure is not the task's total. */
export const PER_POST: readonly string[] = [String.raw`per\b|each\b|apiece\b|every\b|a\s+piece\b|\/|par\s+(?:article|pi[eè]ce|nuit|jour)|por\s+(?:art[ií]culo|noche|d[ií]a|unidad)|pro\s+(?:st[uü]ck|nacht|tag)|每(?:个|件|晚|天)`]
