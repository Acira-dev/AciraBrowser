// SPDX-License-Identifier: AGPL-3.0-only
/* The shared pieces of the agent's interface (parts.css has every value). Words come in ready from the caller: nothing here is translated, stored or decided.
 *   Key       an answer: `main` (one per moment, named by its act), `quiet` (the other way out, before it), `delete` (an act that cannot be undone; such a question has no main key). `busy` holds it down with the
 *             sign, keeps its width and takes no press.
 *   SendKey   Send or Stop, the one key of the message row (`talk` has its place and its glyph slot; nothing shows it yet).
 *   IconButton, TextButton: flat. Item: a row of a sheet. Head: a sheet's name with the way back. Slide: one of a few, a plate slides to the chosen one. Switch: drawn only, its row carries the state. */
import { forwardRef, useLayoutEffect, useRef, type ButtonHTMLAttributes, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react';
import { Icon, type IconName } from './icons';
import { pressedAt } from './motion';
import { Sign } from './Sign';
import './parts.css';

type Button = Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'type' | 'value'> & { type?: 'button' | 'submit' };
const cls = (...names: Array<string | false | undefined>): string => names.filter(Boolean).join(' ');

export type KeyKind = 'main' | 'quiet' | 'delete';
export const Key = forwardRef<HTMLButtonElement, Button & { kind?: KeyKind; busy?: boolean }>(function Key({ kind = 'quiet', busy, className, children, onClick, type = 'button', style, ...rest }, ref) {
  const own = useRef<HTMLButtonElement | null>(null), width = useRef(0);
  useLayoutEffect(() => { if (!busy) width.current = own.current?.offsetWidth ?? 0; });
  return <button {...rest} ref={el => { own.current = el; if (typeof ref === 'function') ref(el); else if (ref) ref.current = el; }} type={type} className={cls('au-key', className)} data-kind={kind} aria-busy={busy || undefined}
    style={busy && width.current ? { ...style, minWidth: width.current } : style} onClick={event => { if (busy) { event.preventDefault(); return; } pressedAt(event.currentTarget); onClick?.(event); }}>
    {busy && <Sign state="work" size={19} />}<span>{children}</span>
  </button>;
});

export type SendMode = 'send' | 'stop' | 'talk';
export const SendKey = forwardRef<HTMLButtonElement, Button & { mode: SendMode }>(function SendKey({ mode, className, type = 'button', ...rest }, ref) {
  return <button {...rest} ref={ref} type={type} className={cls('au-key au-send', className)} data-kind={mode === 'talk' ? 'quiet' : 'main'} data-mode={mode}>
    <span className="au-send__glyphs" aria-hidden="true"><span className="au-send__glyph" data-for="send"><Icon name="up" /></span><span className="au-send__glyph" data-for="stop"><Icon name="stop" /></span></span>
  </button>;
});

export const IconButton = forwardRef<HTMLButtonElement, Button & { icon?: IconName }>(function IconButton({ icon, className, children, type = 'button', ...rest }, ref) {
  return <button {...rest} ref={ref} type={type} className={cls('au-ib', className)}>{icon ? <Icon name={icon} /> : children}</button>;
});
export const TextButton = forwardRef<HTMLButtonElement, Button & { icon?: IconName }>(function TextButton({ icon, className, children, type = 'button', ...rest }, ref) {
  return <button {...rest} ref={ref} type={type} className={cls('au-tb', className)}>{icon && <Icon name={icon} />}<span className="au-tb__word">{children}</span></button>;
});

export interface ItemProps extends Button { icon?: IconName | ReactNode; note?: ReactNode; value?: ReactNode; /** drawn last: a switch */ trail?: ReactNode; /** it opens something: the arrow */ more?: boolean }
export const Item = forwardRef<HTMLButtonElement, ItemProps>(function Item({ icon, note, value, trail, more, className, children, type = 'button', ...rest }, ref) {
  return <button {...rest} ref={ref} type={type} className={cls('au-item', className)}>
    {icon !== undefined && <span className="au-item__icon" aria-hidden="true">{typeof icon === 'string' ? <Icon name={icon as IconName} /> : icon}</span>}
    <span className="au-item__words">{children}{note && <span className="au-item__note">{note}</span>}</span>
    {value && <span className="au-item__value"><span className="au-item__said">{value}</span></span>}
    {trail}
    {more && <Icon name="right" size={17} className="au-item__more" flip />}
  </button>;
});

export const Switch = ({ on }: { on: boolean }) => <span className="au-switch" data-on={on || undefined} aria-hidden="true" />;

export function Head({ title, note, back, onBack }: { title: ReactNode; note?: ReactNode; /** the name of the way back */ back: string; onBack: () => void }) {
  return <div className="au-head"><IconButton data-back="" aria-label={back} title={back} onClick={onBack}><Icon name="left" flip /></IconButton><b className="au-head__title">{title}</b>{note && <small className="au-head__note">{note}</small>}</div>;
}

/** One of a few, each with its line of words. The plate slides to the chosen one; the arrows move between them and never choose. */
export function Slide<T extends string>({ value, options, onPick, label }: { value: T; options: ReadonlyArray<{ id: T; icon?: IconName; title: ReactNode; note?: ReactNode }>; onPick: (id: T) => void; label: string }) {
  const root = useRef<HTMLDivElement>(null), stood = useRef(false);
  useLayoutEffect(() => {
    const el = root.current, on = el?.querySelector<HTMLElement>('[aria-checked="true"]'), plate = el?.querySelector<HTMLElement>('.au-slide__plate');
    if (!on || !plate) return;
    const place = () => { plate.style.setProperty('--y', `${on.offsetTop}px`); plate.style.setProperty('--h', `${on.offsetHeight}px`); };
    // it slides from one choice to the next; the first time it is simply there
    if (!stood.current) { plate.style.transition = 'none'; place(); void plate.offsetHeight; plate.style.transition = ''; stood.current = true; } else place();
    if (typeof ResizeObserver === 'undefined') return;
    const watch = new ResizeObserver(place); watch.observe(el!);
    return () => watch.disconnect();
  }, [value]);
  const step = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    const all = [...(root.current?.querySelectorAll<HTMLElement>('[role=menuitemradio]') ?? [])], at = all.indexOf(event.target as HTMLElement), to = at + (event.key === 'ArrowDown' ? 1 : -1);
    if (at < 0 || !all[to]) return; // past the ends the sheet's own rows go on
    event.preventDefault(); event.stopPropagation(); all[to]!.focus();
  };
  return <div ref={root} className="au-slide" role="menu" aria-label={label} onKeyDown={step}>
    <span className="au-slide__plate" aria-hidden="true" />
    {options.map(o => <button key={o.id} type="button" className="au-item" role="menuitemradio" aria-checked={o.id === value} data-id={o.id} onClick={() => onPick(o.id)}>
      {o.icon && <span className="au-item__icon" aria-hidden="true"><Icon name={o.icon} /></span>}
      <span className="au-item__words">{o.title}{o.note && <span className="au-item__note">{o.note}</span>}</span>
      <Icon name="check" className="au-item__check" />
    </button>)}
  </div>;
}

/** One of a few in one row, the plate slides to the chosen one (Allow / Ask / Block). An option that may not be chosen keeps its place as a lock; a press on it says why (`onLocked`). The arrows move and choose, as in every radio group. */
export function Seg<T extends string>({ value, options, onPick, onLocked, label }: { value: T; options: ReadonlyArray<{ id: T; name: string; locked?: boolean }>; onPick: (id: T) => void; onLocked?: () => void; label: string }) {
  const at = options.findIndex(o => o.id === value);
  const arrows = (event: KeyboardEvent<HTMLDivElement>) => {
    const by = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 0; if (!by) return;
    event.preventDefault(); event.stopPropagation();
    const flip = getComputedStyle(event.currentTarget).direction === 'rtl' && event.key.length > 9 && !/Down|Up/.test(event.key) ? -1 : 1;
    for (let i = at + by * flip; i >= 0 && i < options.length; i += by * flip) if (!options[i]!.locked) { onPick(options[i]!.id); (event.currentTarget.querySelectorAll<HTMLElement>('.au-seg__one')[i])?.focus(); return; }
  };
  return <div className="au-seg" role="radiogroup" aria-label={label} style={{ '--n': options.length, '--v': Math.max(0, at) } as CSSProperties} onKeyDown={arrows}>
    <span className="au-seg__thumb" aria-hidden="true" hidden={at < 0} />
    {options.map(o => <button key={o.id} type="button" className="au-seg__one" role="radio" aria-checked={o.id === value} aria-disabled={o.locked || undefined} aria-label={o.name} data-value={o.id} tabIndex={o.id === value || (at < 0 && o === options[0]) ? 0 : -1} onClick={() => { if (o.locked) onLocked?.(); else if (o.id !== value) onPick(o.id); }}>{o.locked ? <Icon name="lock" size={15} /> : o.name}</button>)}
  </div>;
}
