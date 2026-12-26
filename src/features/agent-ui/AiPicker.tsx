// SPDX-License-Identifier: AGPL-3.0-only
/* "Your AI", inside the box: swipe or press to another AI (the picked one swells into the middle), its three strengths, how long it may think, and the way to add one. The same facts and the same choices as the
 * model menu it replaces (features/agent-choice/menu.ts reads them): every model with its search, every thinking level, the faster tier, credits, usage, a sign-in that ran out, the organisation's rule. A pick is
 * for this chat and the default of new ones at once, as before (the host saves it). */
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent, type WheelEvent } from 'react';
import { useT, type MessageId } from '../../i18n';
import { BrandMark } from '../connect-ai/marks';
import { UsageLines } from '../usage/UsageLines';
import { effortView, fastView, levelHintId, levelMessageId, modelOf, rawLevelName, type MenuCurrent, type MenuOther } from '../agent-choice/menu';
import { Head, Item, Slide, Switch } from './Parts';
import { Icon } from './icons';
import { before, boxOf, closed, moves, opened, rectOf, type Before, type Rect } from './motion';
import { strengthsOf } from './strengths';

export interface AiPickerProps {
  current: MenuCurrent | null; others: MenuOther[];
  onModel(id: string): void; onEffort(level: string): void; onFast(on: boolean): void; onAi(key: string): void;
  onAdd(): void; onManage(): void; onPlan(): void; onBack(): void;
  /** the AI in use needs a new sign-in: its words, and where that is done */
  signIn?: { words: string; action: string; onSignIn(): void };
  sameModel?: (a?: string, b?: string) => boolean;
}
/** Above this many models the list gets a search field. */
const SEARCH_FROM = 8;
type View = 'ai' | 'models' | 'thinking' | 'list';
/** "Claude (your plan)" -> the name in the middle and the words under it. Only the last bracket is ours; one before it belongs to the name ("Any OpenAI-compatible address (with headers) (API key)"). */
export const nameAndNote = (title: string): [string, string] => { const m = /^(.+?)\s*\(([^()]+)\)\s*$/.exec(title); return m ? [m[1]!, m[2]!] : [title, '']; };
/** A name that is cut says its whole self in the tooltip; one that is there in full says nothing twice. */
const wholeName = (e: PointerEvent<HTMLElement>) => { const w = e.currentTarget.querySelector<HTMLElement>('.au-item__words'); e.currentTarget.title = w && w.scrollWidth > w.clientWidth ? w.textContent ?? '' : ''; };
const HOW = ['pn.au.how.quick', 'pn.au.how.everyday', 'pn.au.how.strong'] as const;

export function AiPicker({ current, others, onModel, onEffort, onFast, onAi, onAdd, onManage, onPlan, onBack, signIn, sameModel }: AiPickerProps) {
  const t = useT();
  const [view, setView] = useState<View>('ai'), [q, setQ] = useState('');
  const root = useRef<HTMLDivElement>(null), from = useRef<View>('ai'), first = useRef(true), pressed = useRef<Rect | null>(null);
  const held = useRef<Before | null>(null);
  const go = (next: View) => { const glass = boxOf(root.current); held.current = glass && moves() ? before(glass, [root.current?.querySelector<HTMLElement>('.au-ai__view')]) : null; from.current = view; setView(next); };
  // a step in opens out of its row, the way back closes into it (motion.ts)
  useLayoutEffect(() => {
    const kept = held.current, glass = boxOf(root.current), now = root.current?.querySelector<HTMLElement>('.au-ai__view'); held.current = null;
    if (!kept || !glass) return;
    if (view === 'ai') closed(glass, kept, root.current?.querySelector<HTMLElement>(from.current === 'list' ? '.au-ring__ai[aria-checked="true"]' : from.current === 'models' ? '[data-all-models]' : '[data-thinking]'), [now]); else opened(glass, kept, pressed.current, [now]);
  }, [view]);
  // the model in use is in sight, also where only a part of the list is
  const ai = current?.key;
  useLayoutEffect(() => {
    const list = view === 'ai' ? root.current?.querySelector<HTMLElement>('.au-models__list') : null, one = list?.querySelector<HTMLElement>('[aria-checked="true"]');
    if (list && one && list.scrollHeight > list.clientHeight + 1) list.scrollTop += rectOf(one).t - rectOf(list).t - (list.clientHeight - one.offsetHeight) / 2;
  }, [view, ai]);
  // a step in or out keeps the keyboard on what it was about
  useEffect(() => {
    if (first.current) { first.current = false; return; }
    const at = root.current, sel = view !== 'ai' ? '[aria-checked="true"], [data-back]' : from.current === 'list' ? '.au-ring__ai[aria-checked="true"]' : from.current === 'models' ? '[data-all-models]' : '[data-thinking]';
    const id = requestAnimationFrame(() => at?.querySelector<HTMLElement>(sel)?.focus({ preventScroll: true }));
    return () => cancelAnimationFrame(id);
  }, [view]);

  const on = Math.max(0, others.findIndex(o => o.current)), here = others[on];
  const checked = current ? modelOf(current.models, current.modelId, sameModel) : undefined;
  const effort = effortView(checked, current?.effort), fast = fastView(checked, current?.effort);
  const levelName = (level: string): string => { const id = levelMessageId(level); return id ? t(id as MessageId) : rawLevelName(level); };
  const strengths = current ? strengthsOf(current.models, checked, current.mark) : [], at = strengths.findIndex(s => s.model === checked);
  const pick = (i: number) => { const o = others[i]; if (o && !o.forbidden && i !== on) onAi(o.key); };

  // the ring: a drag or a sideways scroll goes one AI further
  const drag = useRef<number | null>(null), wheel = useRef({ sum: 0, at: 0 });
  const side = () => (root.current && getComputedStyle(root.current).direction === 'rtl' ? -1 : 1);
  const onUp = (e: PointerEvent) => { const x = drag.current; drag.current = null; if (x !== null && Math.abs(e.clientX - x) > 36) pick(on + (e.clientX < x ? 1 : -1) * side()); };
  const onWheel = (e: WheelEvent) => { if (Math.abs(e.deltaX) <= Math.abs(e.deltaY)) return; const w = wheel.current; if (e.timeStamp - w.at > 260) w.sum = 0; if (e.timeStamp < w.at) return; w.at = e.timeStamp; w.sum += e.deltaX; if (Math.abs(w.sum) > 60) { pick(on + (w.sum > 0 ? 1 : -1) * side()); w.sum = 0; w.at = e.timeStamp + 420; } };
  const arrows = (e: KeyboardEvent<HTMLElement>) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    const all = [...e.currentTarget.querySelectorAll<HTMLElement>('[role=radio]:not([data-away])')], i = all.indexOf(e.target as HTMLElement); if (i < 0) return;
    e.preventDefault(); e.stopPropagation(); all[Math.min(all.length - 1, Math.max(0, i + (e.key === 'ArrowRight' ? 1 : -1) * side()))]!.focus();
  };
  /** the co-founder's notes (22 Dec 2026): in a list the arrows move, Enter chooses (a row is a button) */
  const listKeys = (e: KeyboardEvent<HTMLElement>) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp' && e.key !== 'Home' && e.key !== 'End') return;
    const all = [...e.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled)')], i = all.indexOf(document.activeElement as HTMLElement);
    const next = e.key === 'Home' ? 0 : e.key === 'End' ? all.length - 1 : Math.min(all.length - 1, Math.max(0, i + (e.key === 'ArrowDown' ? 1 : -1)));
    if (!all[next]) return; e.preventDefault(); e.stopPropagation(); all[next]!.focus();
  };
  const keys = (e: KeyboardEvent<HTMLDivElement>) => { if (e.key !== 'Escape') return; e.preventDefault(); e.stopPropagation(); if (view === 'ai') onBack(); else go('ai'); };

  const needle = q.trim().toLowerCase(), shown = current ? (needle ? current.models.filter(m => `${m.name} ${m.id}`.toLowerCase().includes(needle)) : current.models) : [];
  const note = here ? nameAndNote(here.title)[1] : '';
  // under "Claude" a model is "Sonnet 5.5", not "Claude Sonnet 5.5"; its whole name is what is read out
  const brand = here ? nameAndNote(here.title)[0] : '', short = (name: string): string => (brand && name.toLowerCase().startsWith(`${brand.toLowerCase()} `) ? name.slice(brand.length + 1) : name);
  return <div ref={root} className="au-ai" data-view={view} data-escape-back="" onKeyDown={keys}>
    {view === 'ai' && <div key="ai" className="au-ai__view">
      <Head title={t('pn.au.yourAi')} back={t('mm.back')} onBack={onBack} />
      {/* 25 Dec 2026 (audit A1-01): in a low window the list of models becomes shorter first, then all of this scrolls; the way back always stands over it */}
      <div className="au-ai__body">
      {signIn && <Item icon="key" note={signIn.action} data-signin="" onClick={signIn.onSignIn}>{signIn.words}</Item>}
      {others.length > 0 && <div className="au-ring" data-one={others.length === 1 || undefined} role="radiogroup" aria-label={t('mm.pick')} onKeyDown={arrows} onPointerDown={e => { drag.current = e.clientX; }} onPointerUp={onUp} onPointerCancel={() => { drag.current = null; }} onWheel={onWheel}>
        {others.map((o, i) => { const d = i - on, e = Math.abs(d); return <button key={o.key} type="button" className="au-ring__ai" role="radio" aria-checked={i === on} data-ai={o.key} aria-label={o.title} title={o.title} tabIndex={i === on ? 0 : -1} data-away={e > 2 || undefined} aria-disabled={o.forbidden || undefined} style={{ '--d': d * side(), '--e': e } as CSSProperties} aria-haspopup={i === on && others.length > 1 ? 'listbox' : undefined} onClick={e => { if (i === on && others.length > 1) { pressed.current = rectOf(e.currentTarget); go('list'); } else pick(i); }}><BrandMark id={o.mark} size={56} className="au-ring__mark" /><b className="au-ring__name"><span className="au-ring__word">{nameAndNote(o.title)[0]}</span>{i === on && others.length > 1 && <Icon name="down" size={12} className="au-ring__more" />}</b></button>; })}
      </div>}
      {here && <p className="au-ring__caption">{here.forbidden ? t('ent.model.forbidden' as MessageId) : here.state !== 'ready' ? t(`mm.state.${here.state}` as MessageId) : note || here.model}</p>}
      {current && <UsageLines connection={current.key} />}
      {strengths.length > 0 && <div className="au-three">
        <div className="au-three__track" role="radiogroup" aria-label={t('mm.models')} onKeyDown={arrows}>
          {at >= 0 && <span className="au-three__thumb" aria-hidden="true" style={{ '--n': strengths.length, '--v': at } as CSSProperties} />}
          {strengths.map((s, i) => <button key={s.model.id} type="button" className="au-three__pick" role="radio" aria-checked={i === at} aria-label={s.model.name} title={s.model.name} data-model-id={s.model.id} onClick={() => onModel(s.model.id)}>{s.rank === undefined ? <span className="au-three__word">{short(s.model.name)}</span> : Array.from({ length: s.rank + 1 }, (_, n) => <i key={n} className="au-three__dot" />)}</button>)}
        </div>
        {strengths[at]?.rank !== undefined && <div className="au-three__name"><b className="au-three__model">{short(strengths[at]!.model.name)}</b><small className="au-three__how">{t(HOW[strengths[at]!.rank!])}</small></div>}
      </div>}
      {current && strengths.length === 0 && current.models.length === 0 && <p className="au-ring__caption" role="status">{current.loading ? t('mm.loading') : current.ownSetting}</p>}
      {/* the co-founder's notes (22 Dec 2026): every model of this AI in the same view, under the three strengths, the one in use checked; a search above eight, the list scrolls inside the box */}
      {current && current.models.length > strengths.length && <div className="au-models" data-all-models="" style={{ '--least': `${Math.min(3, Math.max(1, shown.length)) * 33 + 9 + (current.models.length > SEARCH_FROM ? 42 : 0)}px` } as CSSProperties}>
        {current.models.length > SEARCH_FROM && <input className="au-find" value={q} onChange={e => setQ(e.target.value)} placeholder={t('mm.search')} aria-label={t('mm.search')} autoComplete="off" spellCheck={false} />}
        <div className="au-sheet au-sheet--list au-models__list" role="menu" aria-label={t('mm.models')} onKeyDown={listKeys}>{shown.map(m => <Item key={m.id} role="menuitemradio" aria-checked={m === checked} data-model-id={m.id} icon={m === checked ? 'check' : null} onPointerEnter={wholeName} onClick={() => onModel(m.id)}>{m.name}</Item>)}</div>
      </div>}
      <div className="au-sheet">
        {effort && <Item icon="brain" data-thinking="" value={levelName(effort.value)} more onClick={e => { pressed.current = rectOf(e.currentTarget); go('thinking'); }}>{t('pn.au.thinkLonger')}</Item>}
        {fast && <Item icon="bolt" role="menuitemcheckbox" aria-checked={fast.on} data-fast="" note={fast.note || t('mm.fastNote')} trail={<Switch on={fast.on} />} onClick={() => onFast(!fast.on)}>{t('mm.fast')}</Item>}
        {current?.plan && <Item icon="card" data-testid="credits-link" more onClick={onPlan}>{t('mm.credits')}</Item>}
        <Item icon="plus" more onClick={onAdd}>{t('mm.add')}</Item>
        <Item icon="gear" more onClick={onManage}>{t('mm.manage')}</Item>
      </div>
      </div>
    </div>}
    {view === 'models' && current && <div key="models" className="au-ai__view">
      <Head title={t('mm.models')} note={nameAndNote(current.title)[0]} back={t('mm.back')} onBack={() => go('ai')} />
      {current.models.length > SEARCH_FROM && <input className="au-find" value={q} onChange={e => setQ(e.target.value)} placeholder={t('mm.search')} aria-label={t('mm.search')} autoComplete="off" spellCheck={false} />}
      <div className="au-sheet au-sheet--list" role="menu" aria-label={t('mm.models')}>{shown.map(m => <Item key={m.id} role="menuitemradio" aria-checked={m === checked} data-model-id={m.id} icon={m === checked ? 'check' : null} onClick={() => { onModel(m.id); go('ai'); }}>{m.name}</Item>)}</div>
    </div>}
    {view === 'list' && <div key="list" className="au-ai__view">
      <Head title={t('pn.au.yourAi')} back={t('mm.back')} onBack={() => go('ai')} />
      <div className="au-sheet au-sheet--list" role="menu" aria-label={t('mm.pick')} onKeyDown={listKeys}>
        {others.map((o, i) => <Item key={o.key} role="menuitemradio" aria-checked={i === on} disabled={o.forbidden} data-ai={o.key} icon={<BrandMark id={o.mark} size={16} />} note={o.state !== 'ready' ? t(`mm.state.${o.state}` as MessageId) : o.model} trail={i === on ? <Icon name="check" size={16} /> : undefined} onClick={() => { if (i !== on) onAi(o.key); go('ai'); }}>{nameAndNote(o.title)[0]}</Item>)}
        <Item icon="plus" onClick={onAdd}>{t('mm.add')}</Item>
      </div>
    </div>}
    {view === 'thinking' && effort && <div key="thinking" className="au-ai__view">
      <Head title={t('mm.thinking')} back={t('mm.back')} onBack={() => go('ai')} />
      <div className="au-sheet au-sheet--list"><Slide label={t('mm.thinking')} value={effort.value} onPick={level => { onEffort(level); go('ai'); }} options={effort.levels.map(level => { const hint = levelHintId(level); return { id: level, title: levelName(level), note: [hint ? t(hint as MessageId) : '', level === checked?.defaultEffort && level !== 'default' ? t('mm.defaultTag' as MessageId) : ''].filter(Boolean).join(' · ') || undefined }; })} /></div>
    </div>}
  </div>;
}
