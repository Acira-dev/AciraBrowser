// SPDX-License-Identifier: AGPL-3.0-only
// Agent review 2 (19 Dec 2026, the founder: "we can like automate agents to work on things"): the task text of an unattended run that the PERSON wrote or confirmed word for word (a schedule's task
// saved in Settings, an agent-written one they confirmed) or that is Acira's own (a built-in skill, filled with the person's values) has no composer to say "typed". By the length rule alone a
// normal written task of a few lines ("Every morning: 1. search Reddit ... 2. ... 7. ...") was read as PASTED material: the run held private data from its first step and every web search,
// even one in the task's own words, was refused, with nobody there to answer.
// Such a text is read the way the SAME words written as one paragraph in the chat are read (policy/intent.ts instructionOf, unchanged): the line breaks of a list are not a paste. What
// still reads as pasted is exactly what the chat reads as pasted in one paragraph: more than 800 characters, marks of copied material (mail headers, a quoted line, "wrote:", a
// salutation, separators, markup, a very long link), or an opening that is no request. A quoted or fenced block inside stays material (runtime/pasted.ts), as for a typed message.

import { instructionOf } from '../policy/intent'

/** The full text the run will read: the task and, for a skill, its start address line (the run manager adds it the same way). */
export function taskTextOf(prompt: string, startUrl?: string): string {
  return startUrl ? `${prompt}\nStart at ${startUrl}` : prompt
}

/**
 * Marks of copied material, checked at EVERY length here (the chat's own reader checks them only above its short-message length, where a short paste of a few lines is told apart by its
 * line count, which a written list does not keep): a mail header line, a salutation or a sign-off line, "wrote:" / a forwarded message, a separator, markup, a fence or a quoted line, mail
 * footer boilerplate (as review F7 narrowed it: "Hi Acira," is a greeting to the agent), a very long link. Any one of them: pasted, as before.
 */
const COPIED_LINE = /^\s*(?:from|to|cc|bcc|subject|sent|date|reply-to)\s*:\s|^\s*(?:dear|hi|hello|hey|greetings|good (?:morning|afternoon|evening))\s+(?!acira\b)[\p{L}][\p{L}'’-]*(?:\s+[\p{L}][\p{L}'’-]*)?\s*[,:]\s*$|^\s*(?:(?:kind|best|warm|with) regards|regards|sincerely|cheers|thanks|thank you|best)\s*,?\s*$|^\s*>/imu
const COPIED_ANYWHERE = /<\/?[a-z][^>]*>|```|\bwrote:|\bforwarded message\b|-{3,}|={3,}|_{3,}|\bunsubscribe (?:here|from this list)\b|\bclick here to unsubscribe\b|\|\s*manage preferences\b|\bview (?:this email )?in (?:your )?browser\b|©|\bcopyright (?:\(c\)|\d{4})|\ball rights reserved\b|https?:\/\/\S{90,}/i

/** True when the task text, its lines joined into one paragraph, is an instruction by the chat's own reading (not pasted material). Never throws: a failure reads as pasted. */
export function readsAsWritten(text: string): boolean {
  try {
    const t = String(text ?? '').trim()
    if (!t) return false
    if (t.split(/\r?\n/).some((line) => COPIED_LINE.test(line)) || COPIED_ANYWHERE.test(t)) return false
    // the line breaks of a written list are not a paste: the same words as ONE paragraph, through the chat's own reader
    const paragraph = t.replace(/\s*[\r\n]+\s*/g, ' ').replace(/[ \t]{2,}/g, ' ').trim()
    return !instructionOf(paragraph).pasted
  } catch {
    return false
  }
}
