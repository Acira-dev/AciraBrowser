// A card that opened under a pointer that lies still has heard nothing of it, and a pointer that leaves in one jump never tells it either. So until the card has heard the pointer itself, main is asked where it is, now and then; from the first word of the pointer on nobody asks.
export interface PointerAsk { /** The card has heard the pointer itself. */ heard: () => boolean; /** Where the pointer is, by main: on the card, not on it, or nobody can say (`null`). */ ask: () => Promise<unknown>; /** It is elsewhere. */ gone: () => void }
const EVERY = 420;
/** Starts asking; the answer stops it. */
export function askPointer({ heard, ask, gone }: PointerAsk, every = EVERY): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined, over = false;
  const next = () => { timer = setTimeout(() => { if (over || heard()) return; void ask().then(is => { if (over || heard()) return; if (is === false) gone(); next(); }, () => {}); }, every); };
  next(); return () => { over = true; clearTimeout(timer); };
}
