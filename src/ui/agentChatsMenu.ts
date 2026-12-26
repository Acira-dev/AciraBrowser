import type { ButtonHTMLAttributes, MouseEvent, PointerEvent } from 'react';

/** The Acira toolbar button's menu (audit 99 §26.3): right-click, or a long press on touch and pen, opens it; a left click keeps its job (the side panel). The menu is the one
 *  door to the chats that every layout shares, so the button's tooltip names it. Since 22 Dec 2026 (N2, blend research) resting a mouse pointer on the button opens the same menu
 *  too, so the list is no longer behind a hidden gesture; nothing else changes. These are only the button's extra attributes (App.tsx spreads them on the button). */
export const AGENT_BUTTON_MENU = Object.freeze({
  /** How long a touch or pen press must stay down to count as a long press. */
  longPressMs: 500,
  /** How long a mouse pointer must rest on the button before the menu opens by itself (passing over it opens nothing). */
  restMs: 450,
  /** How long a mouse pointer must rest on the button before the chat's view is made ready ahead of the press (25 Dec 2026: a first opening waited about 0.28 s for the view before anything moved, a later one 0.03 s). Long enough that a pointer passing over asks for nothing, short enough to be done before a press that follows a look. */
  warmMs: 120,
  /** The menu's node id in the browser's 'toolbar-context' popup (like the presence menu's `agent-presence`). */
  node: 'agent-chats',
});

export interface Anchor { x: number; y: number; width: number; height: number }
const anchorOf = (element: HTMLElement): Anchor => { const r = element.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; };

let holdTimer: ReturnType<typeof setTimeout> | undefined, restTimer: ReturnType<typeof setTimeout> | undefined, warmTimer: ReturnType<typeof setTimeout> | undefined;
let held = false;
const release = () => { clearTimeout(holdTimer); holdTimer = undefined; };
const unrest = () => { clearTimeout(restTimer); restTimer = undefined; };
const unwarm = () => { clearTimeout(warmTimer); warmTimer = undefined; };

/** `openMenu` opens the popup under the button (`how` is 'rest' when the pointer rested on it: it then only opens, never closes an open menu); `title` is the button's tooltip.
 *  `warm` (optional) is told once when a mouse pointer has rested on the button for `warmMs`: main may then make the chat's view ready ahead of the press (it decides; see panel.cjs warm).
 *  Only a resting mouse pointer does it: a pointer passing over, a press before the rest is over, the keyboard, touch and pen ask for nothing, and the chat opens as it always did. */
export function agentButtonMenuProps(openMenu: (anchor: Anchor, how?: 'rest') => void, title: string, warm?: () => void): ButtonHTMLAttributes<HTMLButtonElement> {
  return {
    title,
    'aria-haspopup': 'menu',
    onContextMenu: (event: MouseEvent<HTMLButtonElement>) => { event.preventDefault(); event.stopPropagation(); release(); unrest(); openMenu(anchorOf(event.currentTarget)); },
    onPointerEnter: (event: PointerEvent<HTMLButtonElement>) => {
      if (event.pointerType !== 'mouse' || event.buttons) return;
      const button = event.currentTarget; unrest(); unwarm();
      if (warm) warmTimer = setTimeout(() => { warmTimer = undefined; if (button.isConnected && button.matches(':hover')) { try { warm(); } catch { /* the press opens it as always */ } } }, AGENT_BUTTON_MENU.warmMs);
      restTimer = setTimeout(() => { restTimer = undefined; if (button.isConnected && button.matches(':hover')) openMenu(anchorOf(button), 'rest'); }, AGENT_BUTTON_MENU.restMs);
    },
    onPointerDown: (event: PointerEvent<HTMLButtonElement>) => {
      unrest(); unwarm(); // the press itself starts what is not there yet
      if (event.pointerType === 'mouse' || event.button !== 0) return; // a mouse has the right button
      const button = event.currentTarget;
      held = false; release();
      holdTimer = setTimeout(() => { held = true; holdTimer = undefined; openMenu(anchorOf(button)); }, AGENT_BUTTON_MENU.longPressMs);
    },
    onPointerUp: release, onPointerCancel: release, onPointerLeave: () => { release(); unrest(); unwarm(); },
    // the click that ends a long press must not also toggle the side panel
    onClickCapture: (event: MouseEvent<HTMLButtonElement>) => { if (held) { held = false; event.preventDefault(); event.stopPropagation(); } },
  };
}
