import { t } from '../i18n';

/** A timer typed into the address field or the search ("timer 10m tea", "timer 25", "stopwatch"): what it means, or null. Strict: the word comes first and the rest has to read as a length, so "timer app"
 * and "stopwatch online" search as they always did. The words are matched in English and in the interface's language (`words`, from the catalog). */
export interface TypedTimer { kind: 'timer' | 'stopwatch'; /** Seconds; 0 for a stopwatch. */ seconds: number; name: string; /** An order nobody types to find something: Enter starts it. Anything else is one row to choose, and Enter searches. */ clear: boolean }
export interface TimerWords { timer: readonly string[]; stopwatch: readonly string[]; hour: readonly string[]; minute: readonly string[]; second: readonly string[] }
export const ENGLISH_TIMER: TimerWords = { timer: ['timer', 'countdown'], stopwatch: ['stopwatch'], hour: ['h', 'hr', 'hrs', 'hour', 'hours'], minute: ['m', 'min', 'mins', 'minute', 'minutes'], second: ['s', 'sec', 'secs', 'second', 'seconds'] };
const LONGEST = 24 * 3600, NAME = 40, BARE = 180;
const fold = (text: string) => text.normalize('NFKC').toLocaleLowerCase();
/** ١٠ and १० are 10: the digits of every script, of which each has its ten in a row. */
const plainDigits = (text: string) => text.replace(/\p{Nd}/gu, digit => { const at = digit.codePointAt(0)!; let value = 0; while (value < 9 && /\p{Nd}/u.test(String.fromCodePoint(at - value - 1))) value++; return String(value); });
/** Chinese, Japanese and Korean are written without the space: "タイマー10分". */
const apart = (text: string, first: readonly string[]) => { const word = first.find(item => /[\p{Script=Han}\p{Script=Katakana}\p{Script=Hangul}ー]$/u.test(item) && text.startsWith(item) && /\d/.test(text[item.length] ?? '')); return word ? `${word} ${text.slice(word.length)}` : text; };
const has = (lists: readonly (readonly string[] | undefined)[], word: string) => lists.some(list => list?.some(item => fold(item) === word));

export function typedTimer(text: string, words?: TimerWords): TypedTimer | null {
  const whole = apart(plainDigits(text.normalize('NFKC').trim()), words?.timer ?? []), parts = whole.split(/\s+/); if (!parts[0] || text.length > 120) return null;
  const first = fold(parts[0]), name = (from: number) => [...parts.slice(from).join(' ')].slice(0, NAME).join('');
  if (has([ENGLISH_TIMER.stopwatch, words?.stopwatch], fold(parts.join(' ')))) return { kind: 'stopwatch', seconds: 0, name: '', clear: false };
  if (!has([ENGLISH_TIMER.timer, words?.timer], first)) return null;
  let at = 1, seconds = 0, read = false, bare = false;
  const clock = /^(\d{1,2}):([0-5]\d)(?::([0-5]\d))?$/.exec(parts[1] ?? '');
  if (clock) { seconds = clock[3] === undefined ? +clock[1] * 60 + +clock[2] : +clock[1] * 3600 + +clock[2] * 60 + +clock[3]; read = true; at = 2; }
  else while (at < parts.length) {
    // "1h30m", "10m", "10 min", "90s", "1h30"; a bare number is minutes, and only the first
    const run = [...parts[at].matchAll(/(\d+(?:[.,]\d+)?)([\p{L}\p{M}]*)/gu)]; if (!run.length || run.map(m => m[0]).join('') !== parts[at]) break;
    let sum = 0, ok = true, next = at + 1, before = 0;
    for (const [, digits, letters] of run) {
      let unit = fold(letters); const amount = Number(digits.replace(',', '.'));
      if (!unit && run.length === 1 && parts[next] && unitOf(fold(parts[next]), words)) unit = fold(parts[next++]);
      const size = unit ? unitOf(unit, words) : !read && run.length === 1 || before === 3600 ? 60 : 0;
      if (!size) { ok = false; break; } sum += amount * size; bare = !unit && !before; before = size;
    }
    if (!ok) break;
    seconds += sum; read = true; at = next;
  }
  seconds = Math.round(seconds);
  // "timer 25" is one; "timer 555" (a chip) and "timer 2 player game" may be a search, so a bare number is clear only by itself and only for a time somebody waits
  return read && seconds >= 1 && seconds <= LONGEST ? { kind: 'timer', seconds, name: name(at), clear: !bare || at === parts.length && seconds <= BARE * 60 } : null;
}
function unitOf(word: string, words?: TimerWords): number { return has([ENGLISH_TIMER.hour, words?.hour], word) ? 3600 : has([ENGLISH_TIMER.minute, words?.minute], word) ? 60 : has([ENGLISH_TIMER.second, words?.second], word) ? 1 : 0; }

/** The words of the interface's language for it, from the catalog ("Timer, countdown"). */
const said = (id: 'island.sayTimer' | 'island.sayStopwatch' | 'island.sayHour' | 'island.sayMinute' | 'island.saySecond') => t(id).split(',').map(word => word.trim()).filter(Boolean);
export const timerWords = (): TimerWords => ({ timer: said('island.sayTimer'), stopwatch: said('island.sayStopwatch'), hour: said('island.sayHour'), minute: said('island.sayMinute'), second: said('island.saySecond') });
/** 5400 → "1 h 30 min", in the interface's language. */
export function lengthText(seconds: number): string {
  const parts = ([['hour', Math.floor(seconds / 3600)], ['minute', Math.floor(seconds / 60) % 60], ['second', seconds % 60]] as const).filter(([, value]) => value > 0), one = parts.length === 1;
  return parts.map(([unit, value]) => new Intl.NumberFormat(typeof document === 'undefined' ? 'en' : document.documentElement.lang || 'en', { style: 'unit', unit, unitDisplay: one ? 'long' : 'short' }).format(value)).join(' ');
}
/** The row for what was typed, or null. */
export function timerRow(query: string): { title: string; timer: TypedTimer } | null {
  const timer = typedTimer(query, timerWords()); if (!timer) return null;
  return { timer, title: timer.kind === 'stopwatch' ? t('island.startStopwatch') : timer.name ? t('island.startNamed', { time: lengthText(timer.seconds), name: timer.name }) : t('island.startTimer', { time: lengthText(timer.seconds) }) };
}
