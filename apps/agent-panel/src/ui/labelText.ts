// SPDX-License-Identifier: AGPL-3.0-only
// DSNB11 3: the NAME OF A CONTROL as a step line quotes it ("Hovered the "Electronics" link"). A page's own label can carry characters no font of ours draws (an icon-font glyph in the private use area, a
// control character, a replacement character: a stray box) and the same words twice (an icon's text plus the visible text: "Electronics Electronics"). Both are taken out of what is SHOWN, by a general rule:
//   - private-use code points, control characters, lone surrogates, the replacement / object-replacement characters and the non-characters become a space (runs of spaces collapse);
//   - a label that is EXACTLY one word group said twice ("Electronics Electronics", "New York New York") is said once. A repeat inside a longer name ("New York New York hotel") stays, and so does a
//     group with no letter in it ("2 2").
// DISPLAY ONLY: the panel's text for a step line. The label the engine decides with, matches rules on, records and hands to the guard is the page's own and never passes through here.
const UNPRINTABLE = /[\p{Co}\p{Cc}\p{Cs}\uFFFC\uFFFD\p{Noncharacter_Code_Point}]/gu

export function controlLabelText(name: string): string {
  const cleaned = name.replace(UNPRINTABLE, ' ').replace(/\s+/g, ' ').trim()
  const words = cleaned.split(' ')
  if (words.length >= 2 && words.length % 2 === 0) {
    const half = words.length / 2
    const group = words.slice(0, half).join(' ')
    if (group === words.slice(half).join(' ') && /\p{L}/u.test(group)) return group
  }
  return cleaned
}
