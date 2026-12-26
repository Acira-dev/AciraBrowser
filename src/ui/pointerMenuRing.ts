/**
 * 14.10: a sidebar row's menu opened by the pointer (a right-click) and closed with Esc left the row in the keyboard focus ring. The right-click gives the row the
 * focus, and Chromium turns :focus-visible on for a focused element as soon as a key is pressed on its page, Esc included. The ring is for someone moving by
 * keyboard, and Esc moves nothing: from a right-click menu until the next real key, an Esc that reaches the interface gives the same row its focus back quietly
 * (focusVisible: false) once the key has been handled. Any other key (Tab, an arrow, a letter) means the person is on the keyboard: the ring is theirs, as before.
 */
const MODIFIERS = new Set(['Shift', 'Control', 'Alt', 'Meta', 'CapsLock', 'Fn']);
let held: Element | null = null, hooked = false;

/** The row a pointer menu was opened from: called when the menu is asked for. */
export function notePointerMenu(row: Element | null): void {
  held = row;
  if (hooked || typeof window === 'undefined') return;
  hooked = true;
  window.addEventListener('keydown', event => { const row = pointerMenuKey(event.key); if (row) requestAnimationFrame(() => { quietRing(row); }); }, true);
  window.addEventListener('pointerdown', () => { held = null; }, true);   // another press: that menu's moment is over
}
/** One key on the interface: the row to quiet after it (Esc right after a pointer menu), or null. Every key but a modifier ends the moment. */
export function pointerMenuKey(key: string): Element | null {
  if (!held || MODIFIERS.has(key)) return null;
  const row = held; held = null;
  return key === 'Escape' ? row : null;
}
/** The focus inside `row`, if it wears the keyboard ring, put back without it. True when it did. */
export function quietRing(row: Element, doc: Document = document): boolean {
  const focused = doc.activeElement as HTMLElement | null;
  if (!focused || !row.contains(focused) || !focused.matches(':focus-visible')) return false;
  focused.blur();
  focused.focus({ preventScroll: true, focusVisible: false } as FocusOptions);
  return true;
}
