// SPDX-License-Identifier: AGPL-3.0-only
/* The Acira box (DI-3; UX-1 New Tab, UX-2 address bar; .scratch/council/80-agent-ux.md §2.2, 80-design-system.md §13).
 * One input decides LOCALLY (ui/inputIntent.ts) between Go, Search and Ask Acira. Round 101 (G3): there is ONE AI mode; whether the agent only answers or also acts is decided
 * by the engine and the model, never by the box. Tab / Shift+Tab toggle Search and Ask Acira, Ctrl+Enter asks at once, Esc leaves Ask Acira. Nothing typed
 * here goes to any model before Enter: Ask Acira goes through the one validated intent (window.aciraAgentic.openChat -> composer-intents.cjs). */
import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react';
import { EditorGlyph } from '../../components/EditorGlyph';
import { AgentGlyph } from '../../components/AgentGlyph';
import { classifyInput, cycleMode, availableModes, isAiMode, type BoxMode, type Intent } from '../../ui/inputIntent';
import { noteCorrection, questionWords } from '../../ui/inputIntentMemory';
import { useBehaviour } from '../settings/behaviour';
import { agentApi } from '../settings/agentSwitch';
import { runtime } from '../../runtime/client';
import { resolveNavigation, searchFor } from '../../runtime/navigation';
import { SiteIdentityIcon } from '../../components/SiteIdentityIcon';
import { effectiveProviders, resolveSearch, type SearchProviders } from '../../runtime/searchProviders';
import type { SearchEngine } from '../../runtime/types';
import { t, type MessageId } from '../../i18n';
import '../../styles/acira-box.css';
import type { BoxRows } from '../../ui/addressSuggestions';
export { withBoxRows, withBoxEngine, isBoxRow, boxRowPlace, type BoxRows } from '../../ui/addressSuggestions';

/** The search a tab's box uses (its window's engine: DuckDuckGo in Tor) and the engine's display name, for the label. */
export function boxSearch(settings: { searchEngine: SearchEngine; searchProviders?: SearchProviders | null }, privacy?: string): { name: string; providers: SearchProviders } {
  const [engine, saved] = searchFor(settings, privacy), providers = effectiveProviders(saved ?? undefined, engine);
  return { name: (providers.engines.find(item => item.id === providers.defaultId) ?? providers.engines[0])?.name ?? engine, providers };
}

/** R101 UI-14: what the New Tab box's controls row picked (features/agent-choice/choice.ts requestChoice); each part optional, main validates it again (composer-intents.cjs). Never sent from the address bar. */
export type BoxChoice = { posture?: string; provider_id?: string; model?: string; effort?: string; attach_tabs?: string[] };
/** R101 W-RULES A (card light): `force_card: true` asks for the plan card for THIS message (and Ask first for it, when the chat is in Act freely): more caution only, the literal true or nothing. */
type BoxRequest = { version: 1; request_id: string; tab_id: string; objective: string; mode: 'ask'; source?: 'omnibox'; place?: 'side'; force_card?: true } & BoxChoice;
type Bridge = { openChat?: (request: BoxRequest) => Promise<{ request_id: string; state: 'queued' | 'transferred' | 'dismissed' | 'expired' }> };
const bridge = (): Bridge | undefined => agentApi<Bridge>(); // R101 UI-1: undefined while the agent is switched off (settings/agentSwitch.ts)
export const boxBridgeAvailable = () => typeof bridge()?.openChat === 'function';

/* AI-free mode (a profile filter) and Acira's agent are two separate things that never touch each other (founder, 21 Nov): AI-free removes other people's AI from the web,
   the agent switch (settings/agentSwitch.ts) turns Acira's own agent on or off. Nothing here reads AI-free mode, and nothing about the agent may. */

const PASTE = /^insertFrom(?:Paste|Drop|Yank)/;
// (a getter: the agent's words are loaded when the agent is turned on, long after this module is read)
export const MODE_NAME: Record<BoxMode, string> = { go: 'Go', search: 'Search', get ask() { return t('nt.boxAsk'); } };
/** What Enter will do, in words (the input's description and the button's tooltip). */
export function enterAction(intent: Intent, engine: string): string {
  switch (intent.mode) {
    case 'go': return t('agentbox.enterOpens');
    case 'ask': return t('agentbox.enterAsks');
    default: return t('agentbox.enterSearches', { engine });
  }
}
const modeTitle = (mode: BoxMode | 'idle', engine: string) => mode === 'search' || mode === 'idle' ? t('agentbox.searchWith', { engine }) : mode === 'go' ? t('agentbox.goTo') : t('nt.boxAsk');

export interface BoxState {
  intent: Intent;
  /** What the box would decide on its own (no choice of the person). */
  auto: Intent;
  ai: boolean;
  /** A model (or a ready coding agent) is connected, as far as main knows. */
  model: boolean;
  /** `lock`: the person clicked a segment, so the mode is theirs even when it is the one Acira guessed (it stays until the box is emptied or Esc). */
  choose(mode: BoxMode, lock?: boolean): void;
  /** Sets the mode for text the page itself puts in the box (a starter task): the person's click, not a correction to learn from. */
  preset(mode: BoxMode): void;
  cycle(back?: boolean): void;
  reset(): void;
  /** Call from the input's change, BEFORE the text state updates: tracks pastes (a paste alone can never make an Agent task). */
  onInput(value: string, inputType?: string): void;
  /** The decision for a text that is about to be set (same flags), for callers that need it in the same event. */
  peek(value: string): Intent;
  composition(start: boolean): void;
  /** The polite live region's text: the mode, 700 ms after typing pauses, once per change. */
  announce: string;
}

export function useBoxIntent({ text, ai, model = true, profileId, privateMode }: { text: string; ai: boolean; model?: boolean; profileId?: string; privateMode: boolean }): BoxState {
  const [override, setOverride] = useState<BoxMode | null>(null);
  const paste = useRef({ pasted: false, typed: 0, length: 0 });
  const composing = useRef(false), frozen = useRef<Intent | null>(null);
  const [announce, setAnnounce] = useState('');
  // BOX-3: how eager the box is comes from Settings > Acira > Behaviour (the chrome's one reader, features/settings/behaviour.ts); no copy is kept here.
  const detect = useBehaviour('behaviour.detectIntent'), questionsTo = useBehaviour('behaviour.questionsGoTo'), unsure = useBehaviour('behaviour.unsureGoesTo');
  const flags = (value: string, withOverride: boolean) => ({ text: value, ai, model, override: withOverride && value.trim() ? override : null, pasted: paste.current.pasted, typedAfterPaste: paste.current.typed, questionWords: ai ? questionWords(profileId, privateMode) : 3 /* without the agent nothing is asked, and the box reads nothing */, preferAsk: unsure === 'ask', detect, questionsTo });
  const live = classifyInput(flags(text, true));
  const intent = composing.current && frozen.current ? frozen.current : live;
  const auto = override ? classifyInput(flags(text, false)) : live;
  if (!composing.current) frozen.current = live;
  // R0 holds until the box is emptied.
  useEffect(() => { if (!text.trim()) { setOverride(null); paste.current = { pasted: false, typed: 0, length: 0 }; } }, [text]);
  // An AI choice made before AI went away (AI-free switched on) is dropped.
  useEffect(() => { if (!ai && override && isAiMode(override)) setOverride(null); }, [ai, override]);
  const spoken = useRef<string>(''), spokenText = useRef<string>('');
  useEffect(() => {
    const said = !ai || intent.mode === 'idle' ? '' : `Mode: ${MODE_NAME[intent.mode]}${intent.manual ? ', chosen by you' : ''}`;
    const sameText = spokenText.current === text;
    spokenText.current = text;
    if (!said || said === spoken.current) return;
    // UX pass FD (U1-07/U1-25): the 700 ms pause is for typing. A Tab or a click changes the mode of the SAME text, so the live line follows in the same moment as the glyph.
    if (sameText) { spoken.current = said; setAnnounce(said); return; }
    const timer = window.setTimeout(() => { spoken.current = said; setAnnounce(said); }, 700);
    return () => window.clearTimeout(timer);
  }, [intent.mode, intent.manual, text]);
  const choose = (mode: BoxMode, lock = false) => {
    if (!text.trim() || !availableModes(text, ai).includes(mode)) return;
    noteCorrection(profileId, auto.rule, auto.mode, mode, privateMode);
    setOverride(mode === auto.mode && !lock ? null : mode);
  };
  return {
    intent, auto, ai, model, choose,
    preset: mode => { if (ai || !isAiMode(mode)) setOverride(mode); },
    cycle: (back = false) => { choose(cycleMode(intent.mode, text, ai, back)); },
    reset: () => setOverride(null),
    onInput: (value, inputType) => {
      const state = paste.current;
      if (!value.trim()) paste.current = { pasted: false, typed: 0, length: 0 };
      else if (inputType && PASTE.test(inputType)) paste.current = { pasted: true, typed: 0, length: value.length };
      else if (state.pasted && value.length > state.length) paste.current = { ...state, typed: state.typed + (value.length - state.length), length: value.length };
      else paste.current = { ...state, length: value.length };
    },
    peek: value => classifyInput(flags(value, true)),
    composition: start => { composing.current = start; },
    announce,
  };
}

/** The key handling every Acira box shares. Returns true when the key was the box's (the caller prevents the default and stops propagation). */
export function boxKey(event: KeyboardEvent<HTMLInputElement>, box: BoxState, text: string, actions: { run: (mode: BoxMode) => void; arrowed: { current: boolean } }): boolean {
  if (event.nativeEvent.isComposing) return false;
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { actions.arrowed.current = true; return false; }
  if (event.key === 'Tab' && !event.ctrlKey && !event.metaKey && !event.altKey) {
    if (!text.trim() || !box.ai) return false; // empty: focus moves on (no keyboard trap); without AI the browser's own Tab completion stays
    box.cycle(event.shiftKey); return true;
  }
  if (event.key === 'Escape') {
    // Esc leaves Ask Acira (G3/G4: no keycap says so): back to Acira's own guess when the person chose it, else to Search.
    if (isAiMode(box.intent.mode)) { if (box.intent.manual) box.reset(); else box.choose('search'); return true; }
    if (box.intent.manual) { box.reset(); return true; }
    return false;
  }
  if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey) {
    if (!box.ai || !text.trim()) return false; // without AI: the browser's own Ctrl+Enter (www.….com)
    actions.run('ask'); return true;
  }
  if (event.key === 'Enter' && !event.ctrlKey && !event.metaKey && !event.shiftKey && isAiMode(box.intent.mode) && !actions.arrowed.current) {
    actions.run(box.intent.mode); return true;
  }
  return false;
}

/** Sends the box's text to Acira (the tab becomes the chat page). Resolves to the notice to show. One AI mode: the engine decides what Acira does with it. */
export async function startFromBox({ tabId, objective, mode, source, place, choice, forceCard }: { tabId: string; objective: string; mode: 'ask'; source?: 'omnibox'; place?: 'side'; choice?: BoxChoice; forceCard?: true }): Promise<{ ok: boolean; notice: string }> {
  const text = objective.trim();
  if (!text) return { ok: false, notice: '' };
  if (text.length > 12000 || new TextEncoder().encode(text).length > 16384) return { ok: false, notice: t('agentbox.tooLong') };
  const api = bridge();
  if (!api?.openChat) return { ok: false, notice: t('agentbox.unavailable') };
  const request: BoxRequest = { version: 1, request_id: crypto.randomUUID(), tab_id: tabId, objective: text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ').trim(), mode, ...(source ? { source } : {}), ...(source === 'omnibox' && place === 'side' ? { place } : {}), ...(source !== 'omnibox' && choice ? choice : {}), ...(source !== 'omnibox' && forceCard === true ? { force_card: true as const } : {}) };
  try {
    const result = await api.openChat(request);
    if (result.request_id !== request.request_id) throw Error();
    if (result.state === 'queued' || result.state === 'transferred') return { ok: true, notice: t('agentbox.asked') };
    if (result.state === 'expired') return { ok: false, notice: t('agentbox.expired') };
    return { ok: false, notice: t('agentbox.cancelled') };
  } catch (error) {
    return { ok: false, notice: error instanceof Error && error.message.includes('COMPOSER_BUSY') ? t('agentbox.starting') : error instanceof Error && error.message.includes('COMPOSER_QUEUE_FULL') ? t('agentbox.busy') : error instanceof Error && error.message.includes('COMPOSER_SOURCE_REFUSED') ? t('agentbox.cantStart') : t('agentbox.failed') };
  }
}

/** The glyphs, one per mode, distinct (audit 99 BOX-2): a magnifier for Search, the Acira mark for Ask Acira, a globe for Go. The address bar's button
 *  itself leads with where Enter goes (96 §4.1): the target's favicon for Go and the site's icon for a site keyword search when they are known. */
function ModeGlyph({ mode, target, lead = false }: { mode: BoxMode | 'idle'; target?: string; lead?: boolean }) {
  if (mode === 'ask') return <AgentGlyph className="acira-box-brand" />;
  if (lead && target && (mode === 'go' || mode === 'search')) return <SiteIdentityIcon url={target} size={16} className="acira-box-site" />;
  return <EditorGlyph name={mode === 'go' ? 'Globe2' : 'search'} />;
}

/** The New Tab box's leading glyph (round 101, spec 105 §2.6): the browser's own search glyph at rest and while searching; in Ask Acira it cross-fades to the Acira mark
 *  (opacity and scale .9 to 1, 160 ms, the same property back out). An 18px box like the browser's glyph, not a button: Tab, Shift+Tab, Esc and the hint row switch the mode. */
export function BoxLead({ ai }: { ai: boolean }) {
  return <span className="nt-box-lead" data-ai={ai || undefined} aria-hidden="true">
    <span className="nt-box-lead-layer" data-glyph="search"><EditorGlyph name="search" className="nt-box-lead-svg" /></span>
    <span className="nt-box-lead-layer" data-glyph="ask"><AgentGlyph size={16} className="acira-box-brand" /></span>
  </span>;
}

/** The word that says where Enter goes in Ask Acira ("Ask Acira", or "Connect your AI" with no AI yet), the browser's `.nt-hint` look, before the submit square. It grows in
 *  (width and opacity, 160 ms) and goes out the same way (120 ms): mounted just long enough to play its exit. No keycap in the field (G4). */
export function BoxAiWord({ on, model, reduced = false }: { on: boolean; model: boolean; reduced?: boolean }) {
  const [shown, setShown] = useState(on), [word, setWord] = useState(model ? t('nt.boxAsk') : t('nt.boxConnect')), [width, setWidth] = useState(0), text = useRef<HTMLSpanElement>(null);
  useEffect(() => { if (on) { setWord(model ? t('nt.boxAsk') : t('nt.boxConnect')); setShown(true); return; } if (reduced) { setShown(false); return; } const timer = window.setTimeout(() => setShown(false), 140); return () => window.clearTimeout(timer); }, [on, model, reduced]);
  // The word's own width (its 12px of left padding included), measured once it is drawn, so the width can animate from nothing to exactly that.
  useLayoutEffect(() => { const node = text.current; if (node) setWidth(Math.ceil(node.scrollWidth)); }, [word, shown]);
  if (!shown) return null;
  return <span className="nt-hint nt-box-word" data-state={on ? 'in' : 'out'} data-mode={model ? 'ask' : 'connect'} aria-hidden="true" style={width ? { '--nt-word-w': `${width}px` } as CSSProperties : undefined}><span ref={text} key={word} className="nt-box-word-text">{word}</span></span>;
}

/** A site search keyword ("!yt cats", "!w lisbon"): the site's own name and address, when it is not the default engine. Local and synchronous. */
export function keywordSite(text: string, providers: SearchProviders | undefined): { name: string; url: string } | null {
  if (!providers || !/^!\S/.test(text.trim())) return null;
  const resolved = resolveSearch(text, providers);
  if (!resolved?.bangUsed || resolved.engineId === providers.defaultId) return null;
  const provider = providers.engines.find(item => item.id === resolved.engineId);
  if (!provider) return null;
  try { return { name: provider.name, url: new URL(provider.template.replace('%s', 'x')).origin + '/' }; } catch { return null; }
}
/** The address a Go would open (its icon comes from the bundled site list only: nothing is fetched for typed text). */
const goTarget = (text: string) => { const target = resolveNavigation(text); return target.contentKind === 'web' && !target.error && target.query === undefined ? target.url : undefined; };

/** The mode button inside the box: the glyph of the decision (crossfades on change), a mark when the person chose it, a menu of the modes. */
export function BoxModeButton({ box, text, engine, providers, className = 'acira-box-mode', onDone, manualDot = true, children }: { box: BoxState; text: string; engine: string; providers?: SearchProviders; className?: string; onDone?: () => void; /** The 4px "chosen by you" dot on the glyph. The New Tab box shows the choice on its segment (BoxSegments) and turns this one off, so the mark is drawn once (audit 99 D20). */ manualDot?: boolean; children?: ReactNode }) {
  const [open, setOpen] = useState(false), menuId = useId(), button = useRef<HTMLButtonElement>(null), menu = useRef<HTMLDivElement>(null);
  // Only the modes this text can take (Go only for an address, R4); the current one carries the trailing check.
  const { intent } = box, modes: BoxMode[] = (['search', 'ask', 'go'] as BoxMode[]).filter(mode => availableModes(text.trim() ? text : 'x', box.ai).includes(mode));
  const [active, setActive] = useState(-1);
  const shown = intent.mode === 'idle' ? 'search' : intent.mode;
  const name = t(intent.manual ? 'agentbox.modeManual' : 'agentbox.modeAuto', { mode: modeTitle(intent.mode, engine) });
  const tip = intent.manual ? t('agentbox.tipManual') : intent.mode === 'ask' ? t('agentbox.tipAsk') : box.ai ? t('agentbox.tipTab', { mode: modeTitle(intent.mode, engine) }) : modeTitle(intent.mode, engine);
  useEffect(() => { if (!open) return; const index = Math.max(0, modes.indexOf(intent.mode === 'idle' ? 'search' : intent.mode)); setActive(index); menu.current?.querySelectorAll<HTMLElement>('[role=menuitemradio]')[index]?.focus(); }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (!open) return; const close = (event: PointerEvent) => { if (!menu.current?.contains(event.target as Node) && !button.current?.contains(event.target as Node)) setOpen(false); }; document.addEventListener('pointerdown', close, true); return () => document.removeEventListener('pointerdown', close, true); }, [open]);
  const pick = (mode: BoxMode) => { box.choose(mode); setOpen(false); onDone?.(); };
  const items = () => [...(menu.current?.querySelectorAll<HTMLElement>('[role=menuitemradio]') ?? [])];
  const kbd = (mode: BoxMode) => mode === 'ask' && shown === 'search' ? 'Tab' : '';
  return <span className="acira-box-mode-wrap">
    <button ref={button} type="button" className={className} data-mode={shown} data-connect={isAiMode(shown) && !box.model || undefined} data-manual={(manualDot && intent.manual) || undefined} data-sensitive={intent.sensitive || undefined} aria-label={name} title={tip} aria-haspopup="menu" aria-expanded={open} aria-controls={open ? menuId : undefined}
      onPointerDown={event => event.preventDefault()} onClick={() => setOpen(value => !value)}
      onKeyDown={event => { if ((event.altKey && event.key === 'ArrowDown') || event.key === 'ArrowDown') { event.preventDefault(); setOpen(true); } else if (event.key === 'Escape' && open) { event.preventDefault(); event.stopPropagation(); setOpen(false); } }}>
      <span key={shown} className="acira-box-glyph" aria-hidden="true"><ModeGlyph mode={shown} lead target={shown === 'go' ? goTarget(text) : shown === 'search' ? keywordSite(text, providers)?.url : undefined} /></span>
      {children}
    </button>
    {open && <div ref={menu} id={menuId} className="acira-panel acira-box-menu" role="menu" aria-label={t('nt.boxModes')}
      onKeyDown={event => {
        const list = items(), index = list.indexOf(document.activeElement as HTMLElement);
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); const next = (index + (event.key === 'ArrowDown' ? 1 : list.length - 1)) % list.length; setActive(next); list[next]?.focus(); }
        else if (event.key === 'Escape' || event.key === 'Tab') { event.preventDefault(); event.stopPropagation(); setOpen(false); onDone?.(); }
      }}>
      {modes.map((mode, index) => {
        const key = kbd(mode);
        return <div key={mode} role="menuitemradio" tabIndex={-1} aria-checked={shown === mode} aria-keyshortcuts={mode === 'ask' ? 'Control+Enter' : undefined} className="acira-menu-row acira-box-menu-row" data-active={index === active || undefined}
          onPointerDown={event => event.preventDefault()} onPointerMove={() => { if (active !== index) { setActive(index); items()[index]?.focus({ preventScroll: true }); } }} onClick={() => pick(mode)} onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); event.stopPropagation(); pick(mode); } }}>
          <span className="acira-menu-icon" aria-hidden="true"><ModeGlyph mode={mode} /></span>
          <span className="acira-menu-title">{mode === 'search' ? t('addresssuggestions.searchEngine', { engine }) : mode === 'go' ? t('agentbox.goTo') : t('nt.boxAsk')}</span>
          <span className="acira-box-keycol">{key && <kbd className="nt-key acira-box-kbd">{key}</kbd>}</span>
          <span className="acira-menu-check acira-box-check" aria-hidden="true">{shown === mode && <EditorGlyph name="Check" />}</span>
        </div>;
      })}
    </div>}
  </span>;
}

const goHost = (text: string) => { const target = resolveNavigation(text); try { return target.contentKind === 'web' ? new URL(target.url).host.replace(/^www\./, '') : target.url.replace(/^acira:\/\//, 'acira://'); } catch { return ''; } };
/** The host a site's question or task is about (`github.com`), from the tab's address; empty for anything that is not a web page. */
export function boxSite(url: string | undefined): string {
  if (!url || !/^https?:\/\//i.test(url)) return '';
  try { return new URL(url).host.replace(/^www\./, ''); } catch { return ''; }
}

const MARK = '';
/** A catalog message whose one parameter is the destination: the words in the quiet ink, the destination in the text ink, in the language's own order. */
function Destination({ id, param, value, chip }: { id: MessageId; param: string; value: string; chip?: string }) {
  const [before = '', after = ''] = t(id, { [param]: MARK }).split(MARK);
  // A site keyword's destination is a chip with the site's own icon and name (Aside's scope chip, drawn in Acira's shapes).
  const dest = <bdi className="nt-box-dest" data-long={value.length > 24 ? '' : undefined}>{value}</bdi>;
  return <span className="nt-box-words">{before}{chip ? <span className="nt-box-chip"><SiteIdentityIcon url={chip} size={14} className="nt-box-favicon" />{dest}</span> : dest}{after}</span>;
}

/** The trailing label (96 §4.1, "say what a site says"): where Enter goes, in words. "Go to github.com", "Search Google" (the only place the engine is
 *  named), a site keyword's own name ("Search YouTube"), "Ask Acira" / "Ask about github.com", "Connect your AI". Words only: no Enter or Esc keycap (round 101 G4).
 *  No accent: the accent is for "needs you".
 *  Hidden from assistive technology: the input's description and the mode button say the same. Local: nothing typed is sent anywhere to draw it. */
export function BoxTrailing({ intent, engine, text, model = true, site = '', providers }: { intent: Intent; engine: string; text: string; model?: boolean; site?: string; providers?: SearchProviders }) {
  const mode = intent.mode === 'idle' ? 'search' : intent.mode, host = mode === 'go' ? goHost(text) : '';
  // Not connected (90-target-design §12): the AI modes say "Connect your AI"; Enter opens the connect card with the text kept as a draft.
  if (!model && isAiMode(mode)) return <span className="nt-hint nt-box-label" data-mode="connect" aria-hidden="true"><span className="nt-box-dest">{t('nt.boxConnect')}</span></span>;
  const keyword = mode === 'search' ? keywordSite(text, providers) : null;
  let words: ReactNode;
  if (mode === 'go') words = host ? <Destination id="nt.boxGoTo" param="site" value={host} /> : <span className="nt-box-dest">{t('nt.boxGo')}</span>;
  else if (keyword) words = <Destination id="addresssuggestions.searchEngine" param="engine" value={keyword.name} chip={keyword.url} />;
  else if (mode === 'search') words = <Destination id="addresssuggestions.searchEngine" param="engine" value={engine} />;
  else words = site ? <Destination id="nt.boxAskAbout" param="site" value={site} /> : <span className="nt-box-dest">{t('nt.boxAsk')}</span>;
  return <span key={mode + (keyword ? ':' + keyword.name : '')} className="nt-hint nt-box-label" data-mode={mode} data-keyword={keyword ? '' : undefined} aria-hidden="true">{words}</span>;
}

/** The list's Acira rows (90-target-design §12, round 101): in Ask Acira, row 1 is what Enter does ("Ask Acira: …", Enter); in Search, the LAST row is the hint ("Ask Acira to do this", Tab). Both the window's list and the native overlay build them from the same {mode, attach} so their rows never differ.
 *  Choosing one hands the typed text to the panel exactly as Enter in that mode would. Nothing for Go, an empty box, a sensitive text or without AI. */
export function boxRowsFor(intent: Intent, ai: boolean, text: string, attach: boolean, field: 'newtab' | 'address', sideRow = true): BoxRows | undefined {
  if (!ai) return undefined;
  return { mode: !text.trim() || intent.sensitive || intent.mode === 'idle' || intent.mode === 'go' ? 'none' : intent.mode, attach, field, ...(sideRow ? {} : { side: false }) };
}

/** The box's polite live region (mode changes, after a 700 ms pause) and the hidden description of what Enter does. */
export function BoxSpeech({ box, engine, describedBy }: { box: BoxState; engine: string; describedBy: string }) {
  return <>
    <span id={describedBy} className="acira-sr-only">{enterAction(box.intent, engine)}{box.ai ? '. Tab switches between searching and asking Acira. Ctrl+Enter asks Acira.' : ''}</span>
    <span className="acira-sr-only" role="status" aria-live="polite">{box.announce}</span>
  </>;
}
