// SPDX-License-Identifier: AGPL-3.0-only
/* R101 UI-14 (founder, 22 Nov), in the design of 21 Dec 2026: the second row of the New Tab box: [+] [the AI's logo] [how much to ask] ... and Send at the end (NewTabPage keeps that one). There is no pop-up: THE BOX ITSELF becomes the menu, as in
 * the side panel. The words and this row stay exactly where they are, the box grows downwards, and the rows come out of the pressed button under the row, inside the same glass (features/agent-ui: Item, Slide, AiPicker, and motion.ts
 * for the way in and out: the mode's pill travels to the chosen row, the logo flies to the middle of the ring). The same words, choices and rules as the panel's; what is picked here is the choice the chat starts with
 * (useAgentChoice -> startFromBox). The box's own height, the page's: `onRoom` says how much more it needs. The row and the open menu sit in a drawer cut by the box's edge, so nothing is ever drawn outside the glass.
 * No AI connected: the row says so with "Connect your AI" and opens the connect card with the words kept as a draft (what Enter does), never dead buttons. */
import { useEffect, useId, useImperativeHandle, useLayoutEffect, useRef, useState, type KeyboardEvent, type Ref } from 'react';
import { SiteIdentityIcon } from '../../components/SiteIdentityIcon';
import { BrandMark, markIdFor } from '../connect-ai/marks';
import { AiPicker } from '../agent-ui/AiPicker';
import { Icon, type IconName } from '../agent-ui/icons';
import { before, closed, DUR, moves, opened, pace, rectOf, type Before, type Rect } from '../agent-ui/motion';
import { Head, IconButton, Item, Slide, Switch, TextButton } from '../agent-ui/Parts';
import { menuOf, pickAiIn, pickModelIn } from '../agent-choice/choice';
import { joinPick, splitChipName, splitLevel, splitPick } from '../agent-choice/menu';
import { POSTURE_LINE_ID, POSTURE_NAME_ID, connectionTitle, sameModel, type PostureId } from '../agent-choice/names';
import { refreshChoices, shortAiName, type AgentChoice } from '../agent-choice/useAgentChoice';
import { CARD_LIGHT_TIP, useCardLight, useClearWhenEmptied } from '../agent-choice/cardLight';
import { t } from '../../i18n';
import { useUsageFeed } from '../usage/usage';

/** The three modes in the order of the panel's sheet: the one that asks comes first. */
const MODES: ReadonlyArray<{ id: PostureId; icon: IconName }> = [{ id: 'ask_first', icon: 'shield' }, { id: 'read_only', icon: 'eye' }, { id: 'skip_confirmations', icon: 'bolt' }];
/** After a press the plate is seen sliding to the choice before the menu leaves (the panel's MODE_STAYS_MS); a keyboard choice closes at once. */
const MODE_STAYS_MS = 260;
type MenuKind = 'plus' | 'model' | 'posture';
export interface ComposerControlsHandle { /** Opens a menu with the keyboard (Alt+M, Alt+P): it takes the keyboard until it closes. */ open(kind: MenuKind): void; close(): void; isOpen(): boolean }
/** A page the person may attach: another ordinary tab of this window. */
export interface AttachableTab { id: string; title: string; url: string; favicon?: string; /** 15.1: the person's own icon, for the row's picture only */ ownIcon?: string }

export function ComposerControls({ choice, hasModel, tabs, draft, forced, onForce, onConnect, onManage, onRules, tasks, onTask, onDone, onOpen, onRoom, handle }: {
  choice: AgentChoice;
  /** A model (or a ready coding agent) is connected, as far as main knows. */
  hasModel: boolean;
  tabs: AttachableTab[];
  /** R101 W-RULES A (card light): the words in the box (the light reads them, debounced), the person's per-message "show me the plan first" flag and how it is set. The flag is the page's (it rides with the send). */
  draft: string;
  forced: boolean;
  onForce: (on: boolean) => void;
  /** No AI yet: open the connect card with the words kept (what Enter does). */
  onConnect: () => void;
  /** The models, the connections and the plan in Settings. */
  onManage: () => void;
  /** The rules, in Settings. */
  onRules: () => void;
  /** Ready-made tasks: a press puts the words in the box, Enter starts them. */
  tasks: ReadonlyArray<{ label: string; prompt: string }>;
  onTask: (prompt: string) => void;
  /** How much higher the box is while a menu is open in it (0: none). The box itself becomes the menu; the page under it stays where it is. */
  onRoom: (px: number) => void;
  /** A menu closed: the words get the keyboard back. */
  onDone: () => void;
  /** A menu opened: the window's suggestion list (a layer above the page, hanging from the same box) gives way to it, as every other popup of the window closes the one open before it. */
  onOpen?: () => void;
  handle?: Ref<ComposerControlsHandle>;
}) {
  const [open, setOpenNow] = useState<MenuKind | null>(null), openNow = useRef<MenuKind | null>(null), byKey = useRef(false), id = useId();
  /** One step into the + menu: the pages to attach, or the ready-made tasks. */
  const [step, setStepNow] = useState<'tabs' | 'tasks' | null>(null), stepFrom = useRef<{ was: 'tabs' | 'tasks' | null; row: Rect | null } | null>(null);
  const host = useRef<HTMLDivElement>(null), menu = useRef<HTMLDivElement>(null), held = useRef<Before | null>(null), shownMenu = useRef<MenuKind | null>(null), leave = useRef<number | undefined>(undefined);
  const openedRef = useRef(onOpen); openedRef.current = onOpen;
  const roomRef = useRef(onRoom); roomRef.current = onRoom;
  /** Every change of the menu goes through here: what goes is copied before the change (motion.ts). */
  const setOpen = (next: MenuKind | null) => {
    if (next === openNow.current) return;
    window.clearTimeout(leave.current);
    held.current = host.current && moves() ? before(host.current, [menu.current]) : null;
    openNow.current = next; setOpenNow(next); setStepNow(null); stepFrom.current = null;
  };
  const setStep = (next: 'tabs' | 'tasks' | null, row?: Element) => { held.current = host.current && moves() ? before(host.current, [menu.current]) : null; stepFrom.current = { was: step, row: row ? rectOf(row) : null }; setStepNow(next); };
  const setRef = useRef(setOpen); setRef.current = setOpen;
  const opener = (kind: MenuKind | null) => kind && host.current?.querySelector<HTMLElement>(`[data-opens="${kind}"]`);
  useEffect(() => { if (open) openedRef.current?.(); }, [open]);
  // the box takes the room the menu needs, in the same frame; a list or a step inside that changes the menu's height changes the box's
  useLayoutEffect(() => {
    const at = menu.current;
    if (!open || !at) { roomRef.current(0); return; }
    const page = at.closest('.nt-page')?.getBoundingClientRect(), top = at.getBoundingClientRect().top;
    if (page) host.current?.style.setProperty('--au-room', `${Math.max(160, Math.round(page.bottom - top - 28))}px`);
    const say = () => roomRef.current(at.offsetHeight);
    say();
    if (typeof ResizeObserver === 'undefined') return;
    const watch = new ResizeObserver(say); watch.observe(at);
    return () => watch.disconnect();
  }, [open, step]);
  useEffect(() => () => { window.clearTimeout(leave.current); roomRef.current(0); }, []);
  // what opens comes out of its button, what closes goes back into it
  useLayoutEffect(() => {
    const was = shownMenu.current, kept = held.current, glass = host.current, stepped = stepFrom.current; shownMenu.current = open; held.current = null; stepFrom.current = null;
    if (!kept || !glass) return;
    if (was === open) { // a step inside +: it opens out of its row, the way back closes into it
      if (!stepped) return;
      if (step) opened(glass, kept, stepped.row, [menu.current]); else closed(glass, kept, menu.current?.querySelector<HTMLElement>(`[data-step="${stepped.was}"]`), [menu.current]);
      return;
    }
    if (open) opened(glass, kept, opener(open), [menu.current]); else closed(glass, kept, opener(was), []);
    // the mode's sign and words travel with its pill: the button's own are away while the pill is over them, so the same words are never drawn twice
    if (open === 'posture' || was === 'posture') for (const part of opener('posture')?.children ?? []) part.animate(open === 'posture' ? [{ opacity: 0 }, { opacity: 0, offset: .3 }, { opacity: 1, offset: .55 }, { opacity: 1 }] : open ? [{ opacity: 1 }, { opacity: 1 }] : [{ opacity: 1 }, { opacity: 0, offset: .12 }, { opacity: 0, offset: .5 }, { opacity: 1, offset: .85 }, { opacity: 1 }], { duration: DUR * pace() });
  }, [open, step]);
  const close = (restore = true) => { setOpen(null); if (restore) onDone(); };
  useImperativeHandle(handle, () => ({ open: kind => { byKey.current = true; if (kind === 'model') choice.opened(); setRef.current(kind); }, close: () => setRef.current(null), isOpen: () => openNow.current !== null }), [choice]);
  // a press outside the box closes the menu; the words and the row are the box
  useEffect(() => {
    if (!open) return;
    const away = (event: PointerEvent) => { const target = event.target as Element | null; if (!host.current?.closest('.nt-search')?.contains(target)) setRef.current(null); };
    document.addEventListener('pointerdown', away, true);
    return () => document.removeEventListener('pointerdown', away, true);
  }, [open]);
  // a menu opened with the keyboard takes it (the chosen row first); one opened with the pointer leaves the words where they are
  useEffect(() => { if (open && byKey.current) requestAnimationFrame(() => (menu.current?.querySelector<HTMLElement>('[aria-checked="true"]') ?? menu.current?.querySelector<HTMLElement>('[role^=menuitem], button'))?.focus({ preventScroll: true })); }, [open, step]);
  const menuKey = (event: KeyboardEvent<HTMLDivElement>) => {
    const list = [...(menu.current?.querySelectorAll<HTMLElement>('[role^=menuitem]') ?? [])], at = list.indexOf(document.activeElement as HTMLElement);
    if (event.key === 'Escape' || (event.key === 'Tab' && open !== 'model')) { event.preventDefault(); event.stopPropagation(); if (event.key === 'Escape' && step) setStep(null); else close(); }
    else if (open === 'model' || !list.length) return; // the AI picker walks its own rows
    else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); list[(at + (event.key === 'ArrowDown' ? 1 : list.length - 1)) % list.length]?.focus(); }
    else if (event.key === 'Home' || event.key === 'End') { event.preventDefault(); list[event.key === 'Home' ? 0 : list.length - 1]?.focus(); }
  };
  // a button never takes the keyboard from the words (the pointer press is kept off it; the click still lands); a search field in a menu does
  const keepWords = { onPointerDown: (event: React.PointerEvent) => { if (!(event.target as Element).closest('input')) event.preventDefault(); } };
  const toggle = (kind: MenuKind) => () => { byKey.current = false; if (kind === 'model' && open !== 'model') choice.opened(); setOpen(openNow.current === kind ? null : kind); };
  useUsageFeed(); // USAGE: what the AI picker shows about the plan (reads the runtime's memory every 30 s; no request to a provider)
  const shown = choice.shown, provider = choice.snapshot?.providers.find(p => p.id === shown.providerId), aiName = shortAiName(shown, choice.snapshot);
  const mark = shown.kind === 'agent' ? markIdFor({ agent: shown.label }) : provider ? markIdFor({ kind: provider.kind, local: provider.local, subscription: provider.subscriptionName }) : undefined;
  const model = open === 'model' ? menuOf(choice.snapshot, choice.lists, shown, { agentOwn: name => t('nt.cb.agentOwn', { name }) }, markIdFor) : null;
  const modeName = (posture: PostureId) => t(POSTURE_NAME_ID[posture]), modeLine = (posture: PostureId) => t(POSTURE_LINE_ID[posture]);
  // the models of a coding agent that was just connected are still being read: the menu says so quietly and follows until they are there
  const loadingModels = open === 'model' && choice.snapshot?.codingAgent?.loading === true;
  useEffect(() => {
    if (!loadingModels) return;
    const timer = setInterval(() => { void refreshChoices(true); }, 1500);
    return () => clearInterval(timer);
  }, [loadingModels]);
  const chip = splitLevel((id, params) => t(id as never, params as never), shown.name, shown.effort);
  const chipName = splitChipName(chip.name);
  // the logo's tooltip names the connection in full ("ChatGPT (your plan) · GPT-6.1 Sol · High")
  const fullName = [provider ? connectionTitle({ kind: provider.kind, label: provider.label, local: provider.local, subscriptionName: provider.subscriptionName, presetName: provider.presetName }) : chipName.ai, chipName.model, chip.level].filter(Boolean).join(' · ');
  const light = useCardLight(draft, choice.posture, forced);
  useClearWhenEmptied(draft, forced, () => onForce(false));
  const pickMode = (posture: PostureId) => { const now = byKey.current || !moves(); choice.setPosture(posture); window.clearTimeout(leave.current); if (now) close(); else leave.current = window.setTimeout(() => close(), MODE_STAYS_MS); };
  const glyph = MODES.find(m => m.id === choice.posture)!.icon;

  return <div className="nt-cb-drawer"><div ref={host} className="au-box nt-cb-host"><div className="au-box__in nt-cb-in">
    <div className="nt-cb-row" role="group" aria-label={t('nt.cb.group')} {...keepWords}>
      <IconButton icon="plus" className="ap-plus__btn" data-opens="plus" data-count={choice.tabs.length || undefined} aria-label={t('nt.cb.plus')} title={t('nt.cb.plus')} aria-haspopup="menu" aria-expanded={open === 'plus'} aria-controls={open === 'plus' ? id : undefined} onClick={toggle('plus')} />
      {!hasModel
        ? <TextButton className="nt-cb-connect" onClick={onConnect}>{t('nt.boxConnect')}</TextButton>
        : choice.ready && <>
          {/* the AI's key is the chat box's (ModelChip AiButton): its logo and its short name, as the mode key shows "Ask first"; what a screen reader says and the tooltip are unchanged */}
          <button type="button" className="au-tb ap-aibtn" data-opens="model" data-model-chip="" aria-label={t('nt.cb.model', { name: shown.label })} title={t('nt.cb.modelHint', { name: fullName })} aria-haspopup="menu" aria-expanded={open === 'model'} aria-controls={open === 'model' ? id : undefined} aria-keyshortcuts="Alt+M" onClick={toggle('model')}><BrandMark id={mark ?? 'custom'} size={16} />{aiName ? <span className="au-tb__word" aria-hidden="true">{aiName}</span> : null}</button>
          <TextButton icon={glyph} className="ap-mode" data-opens="posture" data-posture={choice.posture} aria-label={t('nt.cb.posture', { mode: modeName(choice.posture) })} title={t('nt.cb.postureHint', { mode: modeName(choice.posture), line: modeLine(choice.posture) })} aria-haspopup="menu" aria-expanded={open === 'posture'} aria-controls={open === 'posture' ? id : undefined} aria-keyshortcuts="Alt+P" onClick={toggle('posture')}>{modeName(choice.posture)}</TextButton>
          {choice.tabs.length > 0 && <TextButton icon="tab" data-pages="" title={t('nt.cb.pagesHint', { count: choice.tabs.length })} aria-expanded={open === 'plus'} onClick={toggle('plus')}>{choice.tabs.length}</TextButton>}
        </>}
    </div>
    {open === 'plus' && <div key={step ?? 'plus'} ref={menu} id={id} className="au-sheet nt-cb-sheet" data-kind="plus" role="menu" aria-label={t('nt.cb.plusMenu')} onKeyDown={event => { byKey.current = true; menuKey(event); }} onPointerDownCapture={() => { byKey.current = false; }} {...keepWords}>
      {step === null && <>
        <Item icon="tab" role="menuitem" data-step="tabs" value={choice.tabs.length ? `${choice.tabs.length}` : '@'} more onClick={event => setStep('tabs', event.currentTarget)}>{t('pn.keys.addTab')}</Item>
        {hasModel && tasks.length > 0 && <Item icon="receipt" role="menuitem" data-step="tasks" more onClick={event => setStep('tasks', event.currentTarget)}>{t('pn.skills.SkillsGallery.readyMadeTasks')}</Item>}
        <Item icon="shield" role="menuitem" more onClick={() => { close(false); onRules(); }}>{t('aciraSettings.rules')}</Item>
      </>}
      {step === 'tabs' && <>
        <Head title={t('pn.keys.addTab')} back={t('mm.back')} onBack={() => setStep(null)} />
        {tabs.length === 0 && <p className="nt-cb-none">{t('nt.cb.plusNone')}</p>}
        {tabs.map(tab => <Item key={tab.id} role="menuitemcheckbox" aria-checked={choice.tabs.includes(tab.id)} title={tab.url} icon={<SiteIdentityIcon tab={tab} url={tab.url} favicon={tab.favicon} size={20} />} trail={choice.tabs.includes(tab.id) ? <Icon name="check" /> : undefined} onClick={() => choice.toggleTab(tab.id)}><bdi>{tab.title || tab.url}</bdi></Item>)}
      </>}
      {step === 'tasks' && <>
        <Head title={t('pn.skills.SkillsGallery.readyMadeTasks')} back={t('mm.back')} onBack={() => setStep(null)} />
        {tasks.map(task => <Item key={task.label} role="menuitem" title={task.prompt} onClick={() => { onTask(task.prompt); close(); }}>{task.label}</Item>)}
      </>}
    </div>}
    {open === 'posture' && <div ref={menu} id={id} className="au-sheet nt-cb-sheet" data-kind="posture" onKeyDown={event => { byKey.current = true; menuKey(event); }} {...keepWords}>
      <div className="ap-modes" onPointerDown={() => { byKey.current = false; }}>
        <Slide label={t('nt.cb.postureMenu')} value={choice.posture} onPick={pickMode} options={MODES.map(m => ({ id: m.id, icon: m.icon, title: modeName(m.id), note: modeLine(m.id) }))} />
        {/* R101 W-RULES A (the card light), as in the panel: under the modes, and only where there is something to choose for the words in the box */}
        {light.clickable && !(light.state === 'dim' && !draft.trim()) && <Item className="nt-cb-light" role="menuitemcheckbox" aria-checked={light.card} data-state={light.state} title={t(CARD_LIGHT_TIP[light.tip])} icon="list" note={t('pn.keys.thisMessage')} trail={<Switch on={light.card} />} onClick={() => onForce(!forced)}>{t('pn.keys.planFirst')}</Item>}
      </div>
    </div>}
    {open === 'model' && model && <div ref={menu} id={id} className="nt-cb-sheet" data-kind="model" onKeyDown={menuKey} {...keepWords}>
      <AiPicker current={model.current} others={model.others} sameModel={sameModel}
        onModel={modelId => model.current && choice.setModel(pickModelIn(model.current, shown, choice.snapshot, modelId))}
        onEffort={level => choice.setEffort(joinPick(level === model.current?.models.find(m => sameModel(m.id, model.current?.modelId))?.defaultEffort ? undefined : level, splitPick(shown.effort).fast))}
        onFast={on => choice.setEffort(joinPick(splitPick(shown.effort).level, on))}
        onAi={key => choice.setModel(pickAiIn(choice.snapshot, key))}
        onAdd={() => { close(false); onConnect(); }} onManage={() => { close(false); onManage(); }} onPlan={() => { close(false); onManage(); }} onBack={() => close()} />
    </div>}
  </div></div></div>;
}
