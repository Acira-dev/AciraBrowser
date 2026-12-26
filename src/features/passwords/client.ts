/** Trusted-UI channel to the main-process password service (desktop/passwords/passwords.cjs). Only the chrome can call it. */
export interface PwItem { id: string; origin: string; host: string; username: string; updatedAt: number }
export interface PwNever { id: string; origin: string }
export interface PwDenied { code: string; message: string }
export interface PwFlags { strength: 'weak' | 'fair' | 'strong'; reused: number }
export interface PwStatus { private?: boolean; ok?: boolean; available?: boolean; locked?: boolean; cardsAvailable?: boolean; count?: number; unreadable?: number; code?: string; message?: string; enabled?: boolean }
export interface PwImportPreview { cancelled?: boolean; unreadable?: string; token?: string; total?: number; new?: number; update?: number; same?: number; skipped?: number; name?: string }
export interface PwMaskService { id: string; name: string; keyPage: string }
export interface PwMask { id: string; origin: string; host: string; address: string; enabled: boolean; provider: string; createdAt: number }
/** Email masks (desktop/passwords/masks.cjs). The API key is never in an answer. */
export interface PwMasks { connected: boolean; provider?: string; name?: string; offer?: boolean; note?: boolean; count?: number; providers: PwMaskService[]; items: PwMask[] }
type Request =
  | { type: 'masks.status' | 'masks.disconnect' }
  | { type: 'masks.connect'; provider: string; key: string }
  | { type: 'masks.settings'; offer?: boolean; note?: boolean }
  | { type: 'masks.enable'; id: string; enabled: boolean }
  | { type: 'masks.delete'; id: string }
  | { type: 'passwords.status' | 'passwords.list' | 'passwords.check' | 'passwords.deleteAll' | 'passwords.export' | 'passwords.import.preview' | 'passwords.lock' | 'passwords.unlock' | 'passwords.cards.list' }
  | { type: 'passwords.cards.detail'; id: string }
  | { type: 'passwords.cards.reveal' | 'passwords.cards.delete'; id: string; expectedRevision: number }
  | { type: 'passwords.cards.save'; number: string; cardholder: string; expiryMonth: number; expiryYear: number; nickname?: string }
  | { type: 'passwords.cards.update'; id: string; expectedRevision: number; number?: string; cardholder?: string; expiryMonth?: number; expiryYear?: number; nickname?: string }
  | { type: 'passwords.settings'; enabled: boolean }
  | { type: 'passwords.detail' | 'passwords.reveal' | 'passwords.delete' | 'passwords.never.remove'; id: string }
  | { type: 'passwords.copy'; id: string; field: 'password' | 'username' }
  | { type: 'passwords.generate'; length?: number; symbols?: boolean }
  | { type: 'passwords.save'; origin: string; username: string; password: string; note?: string }
  | { type: 'passwords.update'; id: string; origin?: string; username?: string; password?: string; note?: string }
  | { type: 'passwords.import.apply' | 'passwords.import.delete-file' | 'passwords.import.trash-file'; token: string };
const bridge = () => (window as unknown as { acira?: { passwords?: (request: Request) => Promise<{ passwords: unknown }> } }).acira?.passwords;
export const passwordsAvailable = () => Boolean(bridge());
/** Main-owned Lock notification only. It carries no profile, metadata or secret and never unlocks or loads the vault. */
export function subscribePasswordsLock(listener:()=>void):()=>void {
  const subscribe=(window as unknown as {acira?:{subscribePasswordsLock?:(listener:(value:unknown)=>void)=>()=>void}}).acira?.subscribePasswordsLock;
  if(!subscribe)return()=>{};
  return subscribe(value=>{
    if(!value||typeof value!=='object'||Array.isArray(value))return;
    const event=value as Record<string,unknown>;
    if(Object.keys(event).sort().join('|')!=='generation|locked'||event.locked!==true||!Number.isSafeInteger(event.generation)||(event.generation as number)<0)return;
    listener();
  });
}
export async function pw<T = Record<string, unknown>>(request: Request): Promise<T> {
  const call = bridge(); if (!call) throw new Error('Passwords need the desktop browser.');
  return (await call(request)).passwords as T;
}
/** IPC errors arrive as "Error invoking remote method '…': Error: <message>". */
export const readable = (error: unknown) => String((error as Error)?.message ?? error).replace(/^Error invoking remote method '[^']*':\s*(?:\w*Error:\s*)?/, '');
