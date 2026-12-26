// SPDX-License-Identifier: AGPL-3.0-only
// 22 Dec 2026 (the drawing the founder approved on 21 Dec): each step of a plan carries its own 16 px glyph of the browser's line set, not a dot. A step is the AI's own words and has no kind
// of its own, so the glyph is chosen from the words, for the eye only: it decides nothing and says nothing the words do not. Unknown words get the plain list glyph.
import type { IconName } from '@browser/features/agent-ui/icons'

const KINDS: ReadonlyArray<[IconName, RegExp]> = [
  ['bag', /\b(order|buy|pay|purchase|checkout|check out|cart|basket|bag|book)\w*|\b(bestell|kauf|bezahl|warenkorb|commande|achet|pagar|compra|ordin|acquist|заказ|куп|sipariş|satın)/iu],
  ['mail', /\b(send|e-?mail|mail|write to|message|reply|post)\w*|\b(senden|schick|antwort|envoy|envia|invia|отправ|gönder)/iu],
  ['search', /\b(look|search|find|browse|check|read|go through|review|scan|explore)\w*|\b(such|lies|prüf|cherch|lis|busca|revis|cerca|контрол|ищ|найд|ara|bak)/iu],
  ['frame', /\b(picture|photo|image|frame|print|poster|painting)\w*|\b(bild|foto|rahmen|cadre|imagen|marco|cornice|картин|рамк|resim|çerçeve)/iu],
  ['scale', /\b(compare|keep|best|cheap|choose|pick|select|rank|filter|sort|decide)\w*|\b(vergleich|wähl|behalt|compar|choisi|elegi|scegli|сравн|выбер|karşılaştır|seç)/iu],
  ['file', /\b(file|document|download|save|pdf|sheet|table|list|note)\w*|\b(datei|speicher|fichier|archivo|salva|файл|dosya|kaydet)/iu],
  ['pen', /\b(fill|type|enter|sign|form|edit|write)\w*|\b(ausfüll|formular|rempli|rellen|compila|заполн|doldur)/iu],
  ['clock', /\b(schedule|remind|every|daily|wait)\w*|\b(erinner|täglich|rappel|recorda|ricorda|напомн|hatırlat)/iu],
  ['globe', /\b(open|go to|visit|navigate|sign in|log in)\w*|\b(öffne|ouvr|abri|apri|откр|aç)/iu],
]

/** The glyph for one step of the plan, from its words. */
export function stepIcon(words: string): IconName {
  for (const [icon, re] of KINDS) if (re.test(words)) return icon
  return 'list'
}
