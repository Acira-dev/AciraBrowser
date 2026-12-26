// SPDX-License-Identifier: AGPL-3.0-only
/* "Three strengths" of the AI in use: quick, everyday, strongest. Only families whose order is certain by their names are ranked (Claude: Haiku, Sonnet, Opus; Gemini: Flash-Lite, Flash, Pro); a connection with two or three
 * models shows those as they come, with no claim about them; anything else has no strengths and shows its model as a row. A model that is in use but not one of the three is never hidden: then there are none either. */
export interface Strength<M> { model: M; /** 0 quick, 1 everyday, 2 strongest: only where it is certain */ rank?: 0 | 1 | 2 }
const FAMILIES: ReadonlyArray<ReadonlyArray<RegExp>> = [[/\bhaiku\b/i, /\bsonnet\b/i, /\bopus\b/i], [/\bflash[- ]?lite\b/i, /\bflash\b(?![- ]?lite)/i, /\bpro\b/i]];
export function strengthsOf<M extends { id: string; name: string }>(models: readonly M[], current: M | undefined, mark: string): Strength<M>[] {
  const family = /claude|anthropic/.test(mark) ? FAMILIES[0] : /gemini|google/.test(mark) ? FAMILIES[1] : undefined;
  if (family) {
    const three = family.map((name, rank) => ({ model: current && name.test(current.name) ? current : models.find(m => name.test(m.name)), rank: rank as 0 | 1 | 2 })).filter((s): s is { model: M; rank: 0 | 1 | 2 } => !!s.model);
    if (three.length >= 2 && (!current || three.some(s => s.model === current))) return three;
  }
  return models.length === 2 || models.length === 3 ? models.map(model => ({ model })) : [];
}
