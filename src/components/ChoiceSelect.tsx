import { createPortal } from 'react-dom';
import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react';
import { Check, ChevronDown } from './AppIcons';
import { endInARow, hostScale, selectListBox } from '../features/settings/selectPlacement';
import './choice-select.css';

/**
 * The browser's one choice menu, never a native <select>: Settings' own (it was in settings/controls.tsx, which still hands it on), and since 24 Dec every other box with a list (Routines,
 * a transfer's History, Connect your AI, the workspace cover). The same keys on Mac, Windows and Linux: arrows, Home and End, the first letters, Enter or Space takes, Escape and Tab close.
 * In Settings the list is drawn in the page's own layer. A box that brings a `className` (its closed look) gets the list in the browser's top layer, so no sheet or pop-up it sits in clips it,
 * while it stays inside that sheet for the keyboard and a screen reader. The list grows from its box and goes back into it (choice-select.css; settings/look/look.css in Settings).
 */
export interface SelectOption<T> {
  value: T;
  label: string;
  hint?: string;
}

export interface SelectProps<T> {
  value: T;
  options: readonly SelectOption<T>[];
  onChange: (value: T) => void;
  label: string;
  disabled?: boolean;
  id?: string;
  /** Outside Settings: the closed box's own look. */
  className?: string;
  /** The box is as wide as its place (a field in a form). */
  wide?: boolean;
  /** The box is as wide as its longest choice, so choosing moves nothing beside it. */
  steady?: boolean;
  /** The box is ringed: this is what to change. */
  ringed?: boolean;
}

const LIST_MAX = 288;

export function Select<T extends string | number>({ value, options, onChange, label, disabled, id, className, wide = false, steady = false, ringed = false }: SelectProps<T>) {
  const own = className !== undefined;
  const [open, setOpen] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [active, setActive] = useState(0);
  const [box, setBox] = useState<CSSProperties>({});
  const [up, setUp] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const openedScroll = useRef(new Map<Element, {top: number; left: number}>());
  const typed = useRef({ text: '', at: 0 });
  const uid = useId();
  const selected = Math.max(0, options.findIndex((option) => option.value === value));
  const current = options[selected];

  const show = (index = selected) => {
    if (disabled) return;
    setActive(index);
    setLeaving(false);
    setOpen(true);
  };
  const close = (refocus = true) => {
    setOpen(false);
    setLeaving(true);
    if (refocus) trigger.current?.focus({ preventScroll: true });
  };
  const choose = (index: number) => {
    const option = options[index];
    if (option) onChange(option.value);
    close();
  };
  /** The choice the letters typed so far begin; the letters count together while they come within 0.7 s. */
  const byLetters = (key: string) => {
    const now = Date.now();
    typed.current = { text: (now - typed.current.at > 700 ? '' : typed.current.text) + key.toLowerCase(), at: now };
    return options.findIndex((option) => option.label.toLowerCase().startsWith(typed.current.text));
  };
  /** A space between letters typed one after the other belongs to the name ("last 30"); on its own it takes the choice. */
  const spaceInName = (event: KeyboardEvent) => event.key === ' ' && typed.current.text !== '' && Date.now() - typed.current.at <= 700;
  const letter = (event: KeyboardEvent) => event.key.length === 1 && event.key !== ' ' && !event.ctrlKey && !event.metaKey && !event.altKey && !event.nativeEvent.isComposing;

  useLayoutEffect(() => {
    if (!open || !trigger.current) return;
    if (own) try { list.current?.showPopover?.(); } catch { /* no top layer: it stays fixed in its place */ }
    const rect = trigger.current.getBoundingClientRect();
    // Settings panes are scroll/size containers. Keep the list outside that
    // scroller and express its position in the Settings root's coordinates.
    const host = own ? null : trigger.current.closest<HTMLElement>('.browser-settings');
    const origin = host?.getBoundingClientRect();
    // D195: the host can be zoomed (an internal page carries the tab's CSS zoom): what is measured is on screen, what is set is the host's own pixels (selectPlacement.ts).
    const scale = host && origin ? hostScale(origin.width, host.offsetWidth) : (trigger.current as HTMLElement & { currentCSSZoom?: number }).currentCSSZoom || 1;
    const placed = selectListBox({ rect, host: origin ?? null, window: { width: window.innerWidth, height: window.innerHeight }, height: Math.min(LIST_MAX, options.length * 34 + 14), listWidth: list.current?.getBoundingClientRect().width ?? 0, scale });
    const { up: above, ...style } = placed;
    setUp(above);
    setBox({ position: host ? 'absolute' : 'fixed', ...style, maxHeight: endInARow(style.maxHeight, options.length) });
    openedScroll.current.clear();
    for (let node: Element | null = trigger.current.parentElement; node; node = node.parentElement) openedScroll.current.set(node, {top: node.scrollTop, left: node.scrollLeft});
    list.current?.focus({ preventScroll: true });
  }, [open, options.length, own]);

  // It leaves the way it came: it is taken away when its closing motion has played, at once where there is none (motion off, no motion in the sheet).
  useLayoutEffect(() => {
    if (!leaving || open) return;
    let there = true;
    const gone = () => { if (there) setLeaving(false); };
    const playing = (list.current?.getAnimations?.() ?? []).filter((animation) => animation.playState === 'running');
    if (playing.length) void Promise.allSettled(playing.map((animation) => animation.finished)).then(gone); else gone();
    return () => { there = false; };
  }, [leaving, open]);

  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!list.current?.contains(target) && !trigger.current?.contains(target)) close(false);
    };
    const dismiss = () => setOpen(false);
    const dismissScroll = (event: Event) => {
      if (list.current?.contains(event.target as Node)) return;
      const node = event.target instanceof Element ? event.target : document.scrollingElement;
      const before = node && openedScroll.current.get(node);
      // Focusing/clicking an offscreen trigger can queue its scroll event before
      // the list opens. Only a NEW scroll movement should dismiss the list.
      if (before && node && node.scrollTop === before.top && node.scrollLeft === before.left) return;
      setOpen(false);
    };
    document.addEventListener('pointerdown', outside, true);
    window.addEventListener('resize', dismiss);
    window.addEventListener('blur', dismiss);
    document.addEventListener('scroll', dismissScroll, true);
    return () => {
      document.removeEventListener('pointerdown', outside, true);
      window.removeEventListener('resize', dismiss);
      window.removeEventListener('blur', dismiss);
      document.removeEventListener('scroll', dismissScroll, true);
    };
  }, [open]);

  useEffect(() => {
    const root = list.current, item = root?.querySelector<HTMLElement>('[data-active="true"]');
    if (!open || !root || !item) return;
    // scrollIntoView also scrolls ancestors, which dismisses this very list.
    if (item.offsetTop < root.scrollTop) root.scrollTop = item.offsetTop;
    else if (item.offsetTop + item.offsetHeight > root.scrollTop + root.clientHeight) root.scrollTop = item.offsetTop + item.offsetHeight - root.clientHeight;
  }, [open, active]);

  const onTriggerKey = (event: KeyboardEvent) => {
    if (['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(event.key)) {
      event.preventDefault();
      show();
    } else if (letter(event)) {
      const hit = byLetters(event.key);
      if (hit >= 0) { event.preventDefault(); event.stopPropagation(); show(hit); }
    }
  };
  const onListKey = (event: KeyboardEvent) => {
    const last = options.length - 1;
    if (event.key === 'ArrowDown') setActive((index) => Math.min(last, index + 1));
    else if (event.key === 'ArrowUp') setActive((index) => Math.max(0, index - 1));
    else if (event.key === 'Home') setActive(0);
    else if (event.key === 'End') setActive(last);
    else if (event.key === 'Enter' || (event.key === ' ' && !spaceInName(event))) choose(active);
    else if (event.key === 'Escape') close();
    else if (event.key === 'Tab') {
      // The list is portalled to the end of Settings. Resume normal traversal
      // from its trigger, rather than swallowing Tab or jumping from the portal.
      close();
      event.stopPropagation();
      return;
    }
    else if (letter(event) || event.key === ' ') {
      const hit = byLetters(event.key);
      if (hit >= 0) setActive(hit);
    } else return;
    event.preventDefault();
    event.stopPropagation();
  };

  const host = own ? null : trigger.current?.closest<HTMLElement>('.browser-settings');
  // Stay out of layout on the first commit, before the layout effect measures
  // the trigger. A static portal briefly becomes a third Settings flex column
  // and measures the trigger in that squeezed layout.
  const optionsList = (open || leaving) && <ul ref={list} id={`${uid}-list`} role="listbox" tabIndex={-1} aria-label={label} aria-activedescendant={`${uid}-o${active}`} className={own ? 'choice-list' : 'st-select-list'} popover={own ? 'manual' : undefined} data-up={up || undefined} data-closing={!open || undefined} style={{ position: host ? 'absolute' : 'fixed', ...box }} onKeyDown={onListKey} onClick={(event) => event.preventDefault() /* in a row that is a label, a press on a choice is not a press on the row's checkbox */}>
          {options.map((option, index) => (
            <li key={String(option.value)} id={`${uid}-o${index}`} role="option" className={own ? 'choice-item' : undefined} aria-selected={index === selected} data-active={index === active} onPointerMove={() => { if (index !== active) setActive(index); }} onClick={() => choose(index)}>
              <span>
                {option.label}
                {option.hint && <small>{option.hint}</small>}
              </span>
              {index === selected && <Check size={15} className={own ? 'choice-check' : undefined} />}
            </li>
          ))}
        </ul>;

  return (
    <div className={own ? 'choice' : 'st-select'} data-wide={own && wide ? '' : undefined}>
      <button
        ref={trigger}
        id={id}
        type="button"
        className={own ? `choice-trigger ${className}`.trim() : 'st-select-trigger'}
        aria-label={`${label}: ${current?.label ?? ''}`}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? `${uid}-list` : undefined}
        data-focus={ringed ? '' : undefined}
        disabled={disabled}
        onClick={() => (open ? close() : show())}
        onKeyDown={onTriggerKey}
      >
        {own ? <span className="choice-value"><span className="choice-now">{current?.label}</span>{steady && options.map((option) => <span key={String(option.value)} className="choice-room" aria-hidden="true">{option.label}</span>)}</span> : <span>{current?.label}</span>}
        <ChevronDown size={own ? 12 : 15} className={own ? 'choice-chev' : 'st-select-chevron'} />
      </button>
      {optionsList && (host ? createPortal(optionsList, host) : optionsList)}
    </div>
  );
}
