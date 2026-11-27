import { useEffect, useRef, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from 'react';
import type { Rectangle, TabSession } from '../../runtime/types';

/** How long a press on Back or Forward is held before the timeline opens (Chromium's ToolbarButton menu delay). */
export const TIMELINE_HOLD_MS = 500;

/** Is there anything to list: a page behind or ahead of the one on screen? */
export const hasTimeline = (tab: Pick<TabSession, 'history' | 'canGoBack' | 'canGoForward'> | undefined) => Boolean(tab && (tab.history.length > 1 || tab.canGoBack || tab.canGoForward));

/** The Back or Forward button under an event, even a disabled one (which may not be the event's target): the one whose box holds the pointer. */
export function navButtonAt(container: Element, target: EventTarget | null, x: number, y: number): HTMLElement | null {
  const own = target instanceof Element ? target.closest<HTMLElement>('.nav-history') : null;
  if (own && container.contains(own)) return own;
  return [...container.querySelectorAll<HTMLElement>('.nav-history')].find(button => { const box = button.getBoundingClientRect(); return box.width > 0 && x >= box.left && x < box.right && y >= box.top && y < box.bottom; }) ?? null;
}

const rectOf = (node: Element): Rectangle => { const box = node.getBoundingClientRect(); return { x: box.left, y: box.top, width: box.width, height: box.height }; };

/**
 * The handlers of the element that holds Back and Forward. Right-click (or the Menu key) opens the timeline under the button; so does holding the button for TIMELINE_HOLD_MS, and the click
 * that ends the hold is not a step back. While the timeline is open a press on either button only closes it. With nothing to list nothing is touched: the click and the right-click are as they were.
 */
export function useTimelineTrigger({ available, isOpen, open, close }: { available: boolean; isOpen: () => boolean; open: (anchor: Rectangle) => void; close: () => void }) {
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined), held = useRef(false);
  const stop = () => { clearTimeout(timer.current); timer.current = undefined; };
  useEffect(() => stop, []);
  return {
    onContextMenu(event: ReactMouseEvent<HTMLElement>) {
      const button = navButtonAt(event.currentTarget, event.target, event.clientX, event.clientY);
      if (!button) return;
      const long = held.current;
      stop();
      if (!available && !isOpen()) return;
      event.preventDefault();
      event.stopPropagation();
      if (long) return;   // a long press on a touch screen is also a context menu: it has opened already
      if (isOpen()) close(); else open(rectOf(button));
    },
    onPointerDown(event: ReactPointerEvent<HTMLElement>) {
      held.current = false;
      stop();
      if (event.button !== 0 || !available || isOpen()) return;
      const button = navButtonAt(event.currentTarget, event.target, event.clientX, event.clientY);
      if (!button) return;
      timer.current = setTimeout(() => { timer.current = undefined; held.current = true; open(rectOf(button)); }, TIMELINE_HOLD_MS);
    },
    onPointerUp: stop,
    onPointerLeave: stop,
    onPointerCancel: stop,
    onClickCapture(event: ReactMouseEvent<HTMLElement>) {
      stop();
      if (!navButtonAt(event.currentTarget, event.target, event.clientX, event.clientY) && !held.current) return;
      if (held.current) { held.current = false; event.preventDefault(); event.stopPropagation(); return; }
      if (isOpen()) { event.preventDefault(); event.stopPropagation(); close(); }
    },
  };
}
