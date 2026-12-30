import { t } from '../../i18n';

/** A drawing's words in the person's language: `name, word, word` (tabicon.i.<id>). The name is the tooltip and what a screen reader says; the search finds all of them, and the English ones of the drawing itself in every language. */
const own = (id: string): string => t(`tabicon.i.${id}` as Parameters<typeof t>[0]);
export const drawingName = (id: string): string => own(id).split(',')[0].trim();
export const drawingWords = (item: { id: string; words: string }): string => `${own(item.id).replaceAll(',', ' ')} ${item.words}`;

/** Accents and capitals do not count: "etoile" finds the French star, "gunes" the Turkish sun. */
const plain = (text: string): string => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replaceAll('ı', 'i').normalize('NFC');
export const typedWords = (query: string): string[] => plain(query).split(/\s+/).filter(Boolean);
/** Chinese and Japanese write without spaces: there a typed part may stand anywhere in a word. */
const UNSPACED = /[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}]/u;
/** Every word typed must begin one of the entry's words: "pap pl" finds the paper plane, "art" does not find a cart. */
export const found = (words: string, typed: readonly string[]): boolean => {
  const list = plain(words).split(/\s+/);
  return typed.every(part => list.some(word => UNSPACED.test(part) ? word.includes(part) : word.startsWith(part)));
};
