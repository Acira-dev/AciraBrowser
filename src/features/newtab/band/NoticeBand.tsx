import { AnimatePresence, motion } from 'motion/react';
import { useEffect, useId, useRef } from 'react';
import { X } from '../../../components/AppIcons';
import { PreviewIcon } from '../../../components/PreviewIcon';
import { Segmented } from '../../../components/Segmented';
import { scaled } from '../../../ui/sharedMotion';
import { useT } from '../../../i18n';
import { BAND_SOURCES } from './sources';
import type { BandAction, BandCard, BandContext } from './types';
import './band.css';

const ease = [0.16, 1, 0.3, 1] as const;
/** The same curve run backwards (the cubic-bezier with its control points mirrored through the middle), so the exit is the entrance played in reverse: slow to leave, quick at the end (brief rule 12). */
const easeBack = [1 - ease[2], 1 - ease[3], 1 - ease[0], 1 - ease[1]] as const;
const DURATION = 0.32;

function ActionButton({ action }: { action: BandAction }) {
  return <button type="button" className="nt-band-action" data-tone={action.tone ?? 'link'} disabled={action.disabled || undefined} onClick={action.onClick}>{action.label}</button>;
}

/** The choice and the actions of a card with a `row` (types.ts), in one row: the leaving row fades out, then the new one fades in with a 3 px lift (never both words at once: an
 *  overlap drew one row's words over the other's, 11 Dec frames), both in the same cell, so the
 *  card keeps its height (both rows are 32 px, band.css) and nothing under it moves. The app's own popover timing and curves (transient.css: 180 ms in, 120 ms out, times the
 *  Animation speed); Animation set to None: a clean cut. The choice is Settings' own segmented control (its thumb slides between the options). */
const ENTER = [0.23, 1, 0.32, 1] as const, EXIT = [0.4, 0, 1, 1] as const;
function Row({ card }: { card: BandCard }) {
  const choice = card.choice;
  return <>
    {choice && <div className="nt-band-seg"><Segmented label={choice.label} value={choice.value} options={choice.options.map(o => [o.id, o.label] as const)} onChange={choice.onChange} fit /></div>}
    {card.actions.slice(0, 2).map((action) => <ActionButton key={action.id} action={action} />)}
  </>;
}
function RowSwap({ card, reduced }: { card: BandCard; reduced: boolean }) {
  if (reduced) return <div className="nt-band-swap"><div key={card.row} className="nt-band-row" data-row={card.row}><Row card={card} /></div></div>;
  const out = scaled(120) / 1000, into = scaled(180) / 1000;
  return <div className="nt-band-swap"><AnimatePresence initial={false}>
    <motion.div key={card.row} className="nt-band-row" data-row={card.row} initial={{ opacity: 0, y: 3 }} animate={{ opacity: 1, y: 0, transition: { duration: into, delay: out, ease: ENTER } }} exit={{ opacity: 0, pointerEvents: 'none', transition: { duration: out, ease: EXIT } }}><Row card={card} /></motion.div>
  </AnimatePresence></div>;
}

function CardBody({ card, reduced = false }: { card: BandCard; reduced?: boolean }) {
  const titleId = useId(), fieldId = useId();
  return <section className="nt-band-card" data-style={card.style} data-kind={card.kind} aria-labelledby={titleId}>
    {card.kind === 'noel' && <i className="nt-band-mark" aria-hidden="true" />}
    <div className="nt-band-text">
      {card.confirmation
        ? <p className="nt-band-confirm" id={titleId} role="status">{card.confirmation.text}{card.confirmation.action && <> <ActionButton action={card.confirmation.action} /></>}</p>
        : <>
          {card.eyebrow && <span className="nt-band-eyebrow" aria-hidden="true">{card.eyebrow}</span>}
          <span className="nt-band-head"><strong className="nt-band-title" id={titleId}>{card.title}</strong>{card.badge && <span className="nt-band-badge">{card.badge}</span>}</span>
          {card.body && <p className="nt-band-body" dir="auto">{card.body}</p>}
          {card.detail && <p className="nt-band-body nt-band-detail">{card.detail}</p>}
          {card.field && <div className="nt-band-field"><label className="nt-band-field-label" htmlFor={fieldId}>{card.field.label}</label><input id={fieldId} className="nt-band-input" value={card.field.value} maxLength={card.field.maxLength} placeholder={card.field.placeholder} disabled={card.field.disabled} onChange={(event) => card.field!.onChange(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); card.field!.onSubmit(); } }} /></div>}
          {card.row ? <RowSwap card={card} reduced={reduced} /> : <>
          {card.choice && <div className="nt-band-choice" role="radiogroup" aria-label={card.choice.label}>{card.choice.options.map((option) => <button key={option.id} type="button" className="nt-band-option" role="radio" aria-checked={card.choice!.value === option.id} data-on={card.choice!.value === option.id ? '' : undefined} onClick={() => card.choice!.onChange(option.id)}>{option.label}</button>)}</div>}
          {card.actions.length > 0 && <div className="nt-band-actions">{card.actions.slice(0, 2).map((action) => <ActionButton key={action.id} action={action} />)}</div>}
          </>}
          {card.problem && <p className="nt-band-body nt-band-problem" role="alert">{card.problem}</p>}
        </>}
    </div>
    <button type="button" className="nt-band-close" aria-label={card.closeLabel} title={card.closeLabel} onClick={card.onClose}><PreviewIcon icon={X} size={14} /></button>
  </section>;
}

/** The band: one card at the TOP of the new-tab page (founder's notes 17 Nov, A1), drawn by NewTabPage.tsx in `.nt-band-top`, a layer over the page that takes no room in the page's own layout, so the page below
 *  never moves when the card comes or goes. It comes in with the page's own blur-and-fade and leaves by the same road backwards, so nothing ever cuts (brief rule 12). With motion reduced it is a plain
 *  quick fade. `quiet`: the page was resumed (a tab the person comes back to), so the card is simply there. `onRoom` is told the card's height (0 when there is none), so a short page can make room for it. */
export function NoticeBand({ quiet = false, onRoom, ...context }: BandContext & { quiet?: boolean; onRoom?: (height: number) => void }) {
  useT();
  // Every source is called on every render, in the same order (they are hooks); the first one with a card is shown.
  const cards = BAND_SOURCES.map((source) => source(context));
  const card = cards.find((item): item is BandCard => Boolean(item)) ?? null;
  const { reduced } = context;
  const motionFor = reduced
    ? { initial: { opacity: 0 }, animate: { opacity: 1 }, exit: { opacity: 0 }, transition: { duration: 0.09, ease: 'linear' as const } }
    : { initial: { gridTemplateRows: '0fr', opacity: 0, filter: 'blur(4px)' }, animate: { gridTemplateRows: '1fr', opacity: 1, filter: 'blur(0px)' }, exit: { gridTemplateRows: '0fr', opacity: 0, filter: 'blur(4px)', transition: { duration: DURATION, ease: easeBack } }, transition: { duration: DURATION, ease } };
  const slot = useRef<HTMLDivElement>(null), shown = card?.id ?? '';
  // The card's own height (its box, whatever the slot's animation is doing), reported while a card is shown and as 0 the moment there is none, so the page glides its room in and out (NewTabPage.tsx).
  useEffect(() => {
    if (!onRoom) return;
    const node = shown ? slot.current?.querySelector<HTMLElement>('.nt-band-card') : null;
    if (!node) { onRoom(0); return; }
    const report = () => onRoom(Math.ceil(node.offsetHeight));
    report();
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(report) : null;
    observer?.observe(node);
    return () => observer?.disconnect();
  }, [shown, onRoom]);
  return <AnimatePresence initial={!quiet}>
    {card && <motion.div key={card.id} ref={slot} className="nt-band-slot" data-band={card.kind} {...motionFor}>
      <div className="nt-band-clip"><CardBody card={card} reduced={reduced} /></div>
    </motion.div>}
  </AnimatePresence>;
}
