/** Metadata boundary for the trusted chrome card manager. Never accept secrets in list/mutation replies. */
export type CardNetwork = 'visa' | 'mastercard' | 'amex' | 'discover' | 'jcb' | 'diners' | 'unionpay' | 'unknown';
export interface CardMeta {
  id: string; kind: 'card'; revision: number; nickname: string; network: CardNetwork;
  last4: string; cardholder: string; expiryMonth: number; expiryYear: number; expired: boolean;
  createdAt: number; updatedAt: number;
}
const networks: readonly string[] = ['visa', 'mastercard', 'amex', 'discover', 'jcb', 'diners', 'unionpay', 'unknown'];
const keys = ['id', 'kind', 'revision', 'nickname', 'network', 'last4', 'cardholder', 'expiryMonth', 'expiryYear', 'expired', 'createdAt', 'updatedAt'];
const invalid = (): never => { throw new Error('Invalid card metadata.'); };
const object = (value: unknown): Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : invalid();
const exact = (value: Record<string, unknown>, expected: readonly string[]) => { if (Object.keys(value).length !== expected.length || expected.some(key => !Object.hasOwn(value, key))) invalid(); };
const integer = (value: unknown, min: number, max: number) => Number.isSafeInteger(value) && (value as number) >= min && (value as number) <= max;
const text = (value: unknown, max: number) => typeof value === 'string' && value.length <= max && value.trim() === value && !/[\x00-\x1f\x7f]/.test(value);

export function cardMetadata(value: unknown): CardMeta {
  const card = object(value); exact(card, keys);
  if (typeof card.id !== 'string' || !/^[a-f0-9]{32}$/.test(card.id) || card.kind !== 'card' || !integer(card.revision, 1, Number.MAX_SAFE_INTEGER) ||
    !text(card.nickname, 80) || !networks.includes(card.network as string) || typeof card.last4 !== 'string' || !/^\d{4}$/.test(card.last4) ||
    !text(card.cardholder, 128) || !integer(card.expiryMonth, 1, 12) || !integer(card.expiryYear, 2000, 2199) || typeof card.expired !== 'boolean' ||
    !integer(card.createdAt, 0, Number.MAX_SAFE_INTEGER) || !integer(card.updatedAt, card.createdAt as number, Number.MAX_SAFE_INTEGER)) invalid();
  // Copy only the closed metadata fields; callers never retain a raw IPC object.
  return Object.fromEntries(keys.map(key => [key, card[key]])) as unknown as CardMeta;
}
export function cardList(value: unknown): CardMeta[] {
  const reply = object(value); exact(reply, ['cards']);
  const source = reply.cards;
  if (!Array.isArray(source) || source.length > 10000) return invalid();
  const cards = source.map(cardMetadata);
  if (new Set(cards.map(card => card.id)).size !== cards.length) invalid();
  return cards;
}
export function cardMutation(value: unknown, original?: CardMeta): { card: CardMeta; cards: CardMeta[]; status: string } {
  const reply = object(value); exact(reply, ['card', 'cards', 'status']);
  const card = cardMetadata(reply.card), cards = cardList({ cards: reply.cards });
  if (!['saved', 'updated', 'unchanged'].includes(reply.status as string) || !cards.some(item => JSON.stringify(item) === JSON.stringify(card))) invalid();
  if (original && (card.id !== original.id || (reply.status === 'updated' ? card.revision !== original.revision + 1 : reply.status !== 'unchanged' || card.revision !== original.revision))) invalid();
  if (!original && reply.status !== 'saved' && reply.status !== 'unchanged') invalid();
  return { card, cards, status: reply.status as string };
}
export function cardDeletion(value: unknown, original: CardMeta): CardMeta[] {
  const reply = object(value); exact(reply, ['cards', 'deleted']);
  const cards = cardList({ cards: reply.cards });
  if (reply.deleted !== true || cards.some(card => card.id === original.id)) invalid();
  return cards;
}
export function revealedCardNumber(value: unknown, original: CardMeta): string {
  const reply = object(value); exact(reply, ['card']);
  const card = object(reply.card); exact(card, [...keys, 'number']);
  const { number, ...metadata } = card;
  if (JSON.stringify(cardMetadata(metadata)) !== JSON.stringify(original) || typeof number !== 'string' || !/^\d{12,19}$/.test(number) || !number.endsWith(original.last4)) invalid();
  return number as string;
}

/** A retired profile/editor/Lock generation can never apply a late IPC response. */
export class VaultResponseFence {
  private generation = 0;
  ticket(): number { return this.generation; }
  current(ticket: number): boolean { return ticket === this.generation; }
  retire(): void { this.generation++; }
}
