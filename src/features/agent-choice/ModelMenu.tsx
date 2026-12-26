// SPDX-License-Identifier: AGPL-3.0-only
/* MODEL-MENU (founder, 22 Nov: "when I want to choose a model, for the model that I am on currently, it just opens the menu for me to choose which one from it exactly and the intensity, etc. All in one menu.
 * But then I have an arrow button saying choose another model inside of this menu"): ONE menu, two levels, for the composer in the side panel, the New Tab box and the chat page.
 *   Level 1  the AI in use: its models (a short radio list that scrolls), "Thinking" (ONE row with the level in use: THINKING-ROW below), "Choose another AI >". PICK (23 Nov): a pick here is for the chat AND the default of every new chat of this AI (the hosts save it at once), so there is no "Use for new chats" row.
 *   Level 2  the connections: one row each (mark, name, the model it would use, a quiet state), "Add an AI...", "Manage models...". Picking one makes it current and returns to level 1 for it.
 * THINKING-ROW (founder, 10 Dec: the 2 x 3 grid of levels "is kind of weird ... should be more like a drop down ... more professional"): "Thinking" is one row that shows the level in use and opens the menu's
 * own second level, as "Choose another AI" does: a back row, then one row per level the checked model REALLY takes (menu.ts effortView, unchanged), its words and a one-line hint, the accent check on the
 * level in use and a quiet "Default" on the model's own. A pick goes back to level 1 with the keyboard on the Thinking row.
 * The browser's own rows (`acira-menu-row`: icon column, words, trailing slot), label (`acira-menu-label`), divider, switch (`shields-switch menu-switch`) and scroller (ScrollRegion). Stateless but for the level
 * on show: the hosts (menu.ts builds nothing; they map their own store to `current` / `others`) keep the picks. */
import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { ArrowLeft, Check, ChevronRight, Plus, Search, Sparkles, Zap } from '../../components/AppIcons';
import { LineIcon } from '../../components/LineIcon';
import { ScrollRegion } from '../../components/ScrollRegion';
import { useT, type MessageId } from '../../i18n';
import { BrandMark } from '../connect-ai/marks';
import { UsageLines } from '../usage/UsageLines';
import { UsageRing } from '../usage/UsageRing';
import { effortView, fastView, levelHintId, levelMessageId, modelOf, rawLevelName, type MenuCurrent, type MenuOther } from './menu';
import './modelMenu.css';

export interface ModelMenuProps {
  current: MenuCurrent | null;
  others: MenuOther[];
  onModel(id: string): void;
  onEffort(level: string): void;
  /** EFFORT-FIX: the Fast switch of a model that has a faster tier. */
  onFast?(on: boolean): void;
  /** Another AI was picked (the menu returns to level 1, which is then that AI's). */
  onAi(key: string): void;
  onPlan?(): void;
  onAdd(): void;
  /** Opens Settings > Model (the side panel); absent where the host has no such page. */
  onManage?(): void;
  /** `aria-label` of the menu. */
  label?: string;
  /** The checked row takes the keyboard when the menu opens (a menu opened with the keyboard). */
  focusChecked?: boolean;
  sameModel?: (a?: string, b?: string) => boolean;
}

const FOCUSABLE = '[role^=menuitem], .mm-search input';
/** Above this many models the list gets a search field (audit 99 MDL-1). */
export const SEARCH_FROM = 8;
type View = 'ai' | 'others' | 'thinking';
/** Levels outside the ladder: the AI's own choice ("Auto", an agent's "Default"). */
const OWN_CHOICE = new Set(['provider-default', 'default']);

/** THINKING-ROW: a level in the icon column, as rising bars (one per level of the checked model's own ladder) lit up to the level's place: Off lights none, the top level all of them,
 *  the AI's own choice shows them all half lit. Ink only (the menu's icon ink); the accent stays the check's. Bars, not a ring: a ring with a gap reads as "loading". */
function LevelBars({ level, levels }: { level: string; levels: readonly string[] }) {
  const ladder = levels.filter(l => !OWN_CHOICE.has(l) && l !== 'none');
  const own = OWN_CHOICE.has(level), at = level === 'none' ? 0 : ladder.indexOf(level) + 1, n = Math.max(1, ladder.length);
  const w = n >= 6 ? 1.6 : 2, gap = n > 1 ? Math.min(2, (14 - n * w) / (n - 1)) : 0, left = (16 - (n * w + (n - 1) * gap)) / 2;
  return <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" className="acira-menu-icon mm-bars" data-lit={own ? 'own' : at}>
    {Array.from({ length: n }, (_, i) => { const h = n > 1 ? 4 + (9 * i) / (n - 1) : 10; return <rect key={i} x={left + i * (w + gap)} y={14 - h} width={w} height={h} rx={w / 2} fill="currentColor" opacity={own ? .55 : i < at ? 1 : .22} />; })}
  </svg>;
}

export function ModelMenu({ current, others, onModel, onEffort, onFast, onAi, onPlan, onAdd, onManage, label, focusChecked, sameModel }: ModelMenuProps) {
  const t = useT();
  const uid = useId();
  const [view, setView] = useState<View>('ai');
  const [q, setQ] = useState('');
  const root = useRef<HTMLDivElement>(null), content = useRef<HTMLDivElement>(null), moved = useRef(false), from = useRef<View>('ai');
  const items = () => [...(root.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])].filter(el => !el.hasAttribute('disabled'));
  // a menu opened with the keyboard takes it (the checked row); one opened with the pointer keeps it on the menu itself (no ring on a row nobody pointed at)
  useEffect(() => { if (focusChecked) requestAnimationFrame(() => (root.current?.querySelector<HTMLElement>('[aria-checked="true"]') ?? items()[0])?.focus({ preventScroll: true })); else root.current?.focus({ preventScroll: true }); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  // a level changed: the keyboard goes to the new level's first row (the list of AIs: its back row; the levels: the level in use); back on level 1 from the levels it is on the Thinking row again
  useEffect(() => {
    if (!moved.current) return;
    moved.current = false;
    const at = root.current;
    requestAnimationFrame(() => (view === 'others' ? at?.querySelector<HTMLElement>('[data-mm-back]')
      : view === 'thinking' ? at?.querySelector<HTMLElement>('[data-view="thinking"] [aria-checked="true"]') ?? at?.querySelector<HTMLElement>('[data-mm-back]')
      : (from.current === 'thinking' ? at?.querySelector<HTMLElement>('[data-mm-thinking]') : null) ?? at?.querySelector<HTMLElement>('[aria-checked="true"]') ?? items()[0])?.focus({ preventScroll: true }));
  }, [view]); // eslint-disable-line react-hooks/exhaustive-deps
  const go = (next: View) => { moved.current = true; from.current = view; setView(next); };

  const move = (event: KeyboardEvent<HTMLElement>) => {
    const list = items(), at = list.indexOf((event.target as HTMLElement).closest<HTMLElement>(FOCUSABLE) ?? (document.activeElement as HTMLElement));
    event.preventDefault();
    event.stopPropagation();
    list[event.key === 'Home' ? 0 : event.key === 'End' ? list.length - 1 : event.key === 'ArrowDown' ? (at + 1) % list.length : (at <= 0 ? list.length - 1 : at - 1)]?.focus();
  };
  const keys = (event: KeyboardEvent<HTMLDivElement>) => {
    const on = event.target as HTMLElement;
    if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) move(event);
    else if (event.key === 'ArrowRight' && view === 'ai' && on.closest('[data-mm-another]')) { event.preventDefault(); event.stopPropagation(); go('others'); }
    else if (event.key === 'ArrowRight' && view === 'ai' && on.closest('[data-mm-thinking]')) { event.preventDefault(); event.stopPropagation(); go('thinking'); }
    else if ((event.key === 'ArrowLeft' || event.key === 'Escape') && (view === 'others' || view === 'thinking')) { event.preventDefault(); event.stopPropagation(); go('ai'); }
  };

  const checked = current ? modelOf(current.models, current.modelId, sameModel) : undefined;
  const effort = effortView(checked, current?.effort);
  const fast = fastView(checked, current?.effort);
  const needle = q.trim().toLowerCase();
  const shownModels = current ? (needle ? current.models.filter(model => `${model.name} ${model.id}`.toLowerCase().includes(needle)) : current.models) : [];
  // LEVELS: the vendor's own words ('Extra high'), always: a row has the room a segment did not
  const levelName = (level: string): string => { const id = levelMessageId(level); return id ? t(id as MessageId) : rawLevelName(level); };
  const levelHint = (level: string): string => { const id = levelHintId(level); return id ? t(id as MessageId) : ''; };
  const stateName = (state: MenuOther['state']): string => t(`mm.state.${state}` as MessageId);
  // the levels' own level shows only while the checked model has levels (another pick elsewhere may take them away): else level 1
  const shown: View = view === 'thinking' && !effort ? 'ai' : view;
  const pickLevel = (level: string) => { onEffort(level); go('ai'); };
  /** One level: its words, a one-line hint, the accent check when it is in use and a quiet "Default" on the model's own (an agent's own "Default" level needs no second word). */
  const levelRow = (level: string) => {
    const on = level === effort?.value, own = level === checked?.defaultEffort && level !== 'default', hint = levelHint(level), hintId = `${uid}-${level}-hint`, ownId = `${uid}-${level}-own`;
    // a screen reader hears the level's name, then its hint and "Default" (aria-describedby), and whether it is checked
    const described = [hint ? hintId : '', own ? ownId : ''].filter(Boolean).join(' ');
    return <button key={level} type="button" className={`acira-menu-row ${hint ? 'acira-menu-row-identity ' : ''}mm-row mm-level`} role="menuitemradio" aria-checked={on} aria-label={levelName(level)} {...(described ? { 'aria-describedby': described } : {})} data-level={level} onClick={() => pickLevel(level)}>
      <LevelBars level={level} levels={effort?.levels ?? []} />
      <span className="mm-text"><span className="acira-menu-title">{levelName(level)}</span>{hint && <span className="acira-menu-sub" id={hintId}>{hint}</span>}</span>
      <span className="mm-trail">{own && <span className="acira-menu-meta" id={ownId}>{t('mm.defaultTag' as MessageId)}</span>}{on && <Check size={16} className="acira-menu-check" />}</span>
    </button>;
  };

  return <div ref={root} className="mm" role="menu" aria-label={label ?? t('mm.menu')} tabIndex={-1} onKeyDown={keys}>
    {shown === 'ai' && current && <div className="mm-view" data-view="ai">
      {/* premium pass: the AI in use as an identity, not a caption: its mark on a small plate, its name, its usage; then its models under their own label */}
      <div className="mm-head"><span className="mm-head-mark" aria-hidden="true"><BrandMark id={current.mark} size={20} /></span><span className="mm-head-text"><span className="mm-head-name mm-label">{current.title}</span></span></div>
      <UsageLines connection={current.key} />
      {current.models.length > 1 && <p className="mm-section" aria-hidden="true">{t('mm.models')}</p>}
      {current.models.length > SEARCH_FROM && <label className="mm-search"><Search size={16} /><input className="mm-search-input" value={q} onChange={event => setQ(event.target.value)} placeholder={t('mm.search')} aria-label={t('mm.search')} autoComplete="off" spellCheck={false} /></label>}
      <div className="mm-list" role="group" aria-label={t('mm.models')}>
        <ScrollRegion contentRef={content}><div ref={content}>
          {current.models.length === 0 && !current.loading && current.ownSetting && <button type="button" className="acira-menu-row mm-row" role="menuitemradio" aria-checked="true" data-model-id="" onClick={() => onModel('')}>
            <BrandMark id={current.mark} size={16} className="mm-mark" /><span className="acira-menu-title">{current.ownSetting}</span><Check size={16} className="acira-menu-check" />
          </button>}
          {current.models.length === 0 && current.loading && <p className="mm-empty" role="status" data-loading="">{t('mm.loading')}</p>}
          {shownModels.map(model => {
            const on = model === checked;
            return <button key={model.id} type="button" className="acira-menu-row mm-row" role="menuitemradio" aria-checked={on} data-model-id={model.id} onClick={() => onModel(model.id)}>
              <BrandMark id={current.mark} size={16} className="mm-mark" /><span className="acira-menu-title">{model.name}</span>{on ? <Check size={16} className="acira-menu-check" /> : <span />}
            </button>;
          })}
        </div></ScrollRegion>
      </div>
      {effort && <button type="button" className="acira-menu-row mm-row" role="menuitem" data-mm-thinking="" aria-label={t('mm.thinking')} aria-describedby={`${uid}-in-use`} aria-haspopup="menu" onClick={() => go('thinking')}>
        <LevelBars level={effort.value} levels={effort.levels} /><span className="acira-menu-title">{t('mm.thinking')}</span>
        <span className="mm-value"><span className="acira-menu-value" id={`${uid}-in-use`}>{levelName(effort.value)}</span><ChevronRight size={12} className="acira-menu-chevron" /></span>
      </button>}

      {fast && onFast && <button type="button" className="acira-menu-row acira-menu-row-identity mm-row" role="menuitemcheckbox" aria-checked={fast.on} data-fast="" onClick={() => onFast(!fast.on)}>
        <Zap size={16} className="acira-menu-icon" /><span className="mm-text"><span className="acira-menu-title">{t('mm.fast')}</span><span className="acira-menu-sub">{fast.note || t('mm.fastNote')}</span></span><span className="shields-switch menu-switch" aria-checked={fast.on} aria-hidden="true"><span /></span>
      </button>}
      <div className="acira-menu-sep" role="separator" />
      {current.plan && <button type="button" className="acira-menu-row mm-row" role="menuitem" data-testid="credits-link" onClick={onPlan}><Zap size={16} className="acira-menu-icon" /><span className="acira-menu-title">{t('mm.credits')}</span><span /></button>}
      <button type="button" className="acira-menu-row mm-row" role="menuitem" data-mm-another="" aria-haspopup="menu" onClick={() => go('others')}>
        <Sparkles size={16} className="acira-menu-icon" /><span className="acira-menu-title">{t('mm.another')}</span><ChevronRight size={12} className="acira-menu-chevron" />
      </button>
    </div>}
    {shown === 'thinking' && current && effort && <div className="mm-view" data-view="thinking" data-escape-back="">
      <button type="button" className="acira-menu-row mm-row" role="menuitem" data-mm-back="" aria-label={t('mm.back')} onClick={() => go('ai')}><ArrowLeft size={16} className="acira-menu-icon" /><span className="acira-menu-title">{t('mm.thinking')}</span><span /></button>
      <div className="acira-menu-sep" role="separator" />
      <div className="mm-list mm-levels" role="group" aria-label={t('mm.thinking')}>
        <ScrollRegion contentRef={content}><div ref={content}>{effort.levels.map(level => levelRow(level))}</div></ScrollRegion>
      </div>
    </div>}
    {(shown === 'others' || !current) && <div className="mm-view" data-view="others" {...(current ? { 'data-escape-back': '' } : {})}>
      {!current && others.length === 0 && <p className="mm-empty">{t('mm.empty')}</p>}
      {current && <button type="button" className="acira-menu-row mm-row" role="menuitem" data-mm-back="" aria-label={t('mm.back')} onClick={() => go('ai')}><ArrowLeft size={16} className="acira-menu-icon" /><span className="acira-menu-title">{t('mm.pick')}</span><span /></button>}
      {current && others.length > 0 && <div className="acira-menu-sep" role="separator" />}
      {others.length > 0 && <div className="mm-list" role="group" aria-label={t('mm.pick')}>
        <ScrollRegion contentRef={content}><div ref={content}>
          {others.map(ai => <button key={ai.key} type="button" className="acira-menu-row acira-menu-row-identity mm-row" role="menuitemradio" aria-checked={ai.current} data-ai={ai.key} {...(ai.forbidden ? { 'aria-disabled': true, 'data-forbidden': '' } : {})} onClick={() => { if (ai.forbidden) return; onAi(ai.key); setView('ai'); }}>
            <BrandMark id={ai.mark} size={16} className="mm-mark" />
            <span className="mm-text"><span className="acira-menu-title">{ai.title}</span><span className="acira-menu-sub">{ai.model}<UsageRing connection={ai.key} size={12} inline /></span></span>
            {ai.current ? <Check size={16} className="acira-menu-check" /> : <span className="acira-menu-meta" data-state={ai.state}>{ai.forbidden ? t('ent.model.forbidden' as MessageId) : stateName(ai.state)}</span>}
          </button>)}
        </div></ScrollRegion>
      </div>}
      <div className="acira-menu-sep" role="separator" />
      <button type="button" className="acira-menu-row mm-row" role="menuitem" onClick={onAdd}><Plus size={16} className="acira-menu-icon" /><span className="acira-menu-title">{t('mm.add')}</span><span /></button>
      {onManage && <button type="button" className="acira-menu-row mm-row" role="menuitem" onClick={onManage}><LineIcon name="settings" size={16} className="acira-menu-icon" /><span className="acira-menu-title">{t('mm.manage')}</span><span /></button>}
    </div>}
  </div>;
}
