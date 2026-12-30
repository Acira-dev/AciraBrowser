import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import type { BrowserAction, BrowserSnapshot, TabSession } from '../../runtime/types';
import { runtime } from '../../runtime/client';
import { tabCardHost } from '../../runtime/tabCard';
import { tabDisplayTitle } from '../../runtime/tabTitle';
import { t } from '../../i18n';
import { SiteIdentityIcon } from '../../components/SiteIdentityIcon';
import { SoundToggle } from '../../components/SoundToggle';
import { NowPlayingCard } from '../../components/sidebar/NowPlaying';
import { downloadMeta, downloadShare } from '../Downloads';
import { glowColors, soundLookOf, trackText } from '../../ui/nowPlaying';
import { paletteFromColor, samplePalette } from '../../ui/nowPlayingPalette';
import { askPeek, goToPreview, isPreviewRow, previewRowDispatch } from '../../ui/previewMedia';
import { isSiteRow, sidePanelRequest, siteRowDispatch } from '../../ui/sidePanelSites';
import { useAura } from '../../ui/useAura';
import { useMediaInfo } from '../../ui/useMediaInfo';
import { useWindowInactive } from '../../ui/windowActive';
import type { IslandItem } from './islandItems';
import { timerShare, timerText } from './islandItems';
import { dropCode, timerCommand } from './islandStore';
import { islandVeiled } from './islandVeil';

/** The island's two faces for each thing it shows (15.1). `data-isl` names the parts that travel between them: the lead (artwork, ring, icon), the name and the end (the dot matrix, the percent, the time); everything
 * else in a card is a row that comes once the shape has room for it. The pill's face is drawn by the bar as well, where the pill lives in it, so both are one piece of markup. */
export interface FaceProps { state: BrowserSnapshot; dispatch: (action: BrowserAction) => void; /** The card is wanted too (the island's own page). */ card: boolean; more: ReactNode; close: () => void }

const NEUTRAL = ['oklch(.74 .012 270)', 'oklch(.74 .01 250)', 'oklch(.74 .012 270)', 'oklch(.74 .01 250)'], GLOW = { crest: 1.25, gain: 1.06 };
const tinted = (tint: string | undefined): CSSProperties => tint ? { '--isl-tint': tint } as CSSProperties : {};

function Pill({ lead, name, end, more, label }: { lead: ReactNode; name: string; end?: ReactNode; more: ReactNode; label?: string }) {
  return <div className="isl-pill" data-end={end !== undefined || undefined} aria-label={label}>
    <span className="isl-lead" data-isl="lead">{lead}</span>
    <span className="isl-name" data-isl="name" dir="auto">{name}</span>
    {end !== undefined && <span className="isl-end" data-isl="end">{end}</span>}
    {more}
  </div>;
}
/** The ring of a download and of a timer: what is done, or what is still to run. In the card the same ring stands around its Pause. */
export function Ring({ share, held, done, glyph }: { share: number | null; held?: boolean; done?: boolean; glyph?: ReactNode }) {
  return <span className="isl-ring" data-held={held || undefined} data-done={done || undefined} data-open={share === null || undefined} style={{ '--isl-share': done ? 1 : share ?? .3 } as CSSProperties}>
    <svg className="isl-ring-face" viewBox="0 0 36 36" aria-hidden="true"><circle className="isl-ring-rail" cx="18" cy="18" r="15.5"/><circle className="isl-ring-line" cx="18" cy="18" r="15.5" pathLength="1"/><path className="isl-ring-check" d="M12 18.6l4.2 4.2L24.4 14" pathLength="1"/></svg>{glyph && <span className="isl-ring-glyph">{glyph}</span>}
  </span>;
}
const PauseGlyph = ({ held }: { held: boolean }) => <svg className="isl-pp" viewBox="0 0 16 16" aria-hidden="true">{held ? <path d="M5.4 3.9v8.2c0 .5.5.8.9.5l6.2-4.1c.4-.2.4-.8 0-1L6.3 3.4c-.4-.3-.9 0-.9.5Z"/> : <path d="M4.8 3.4h1.6c.3 0 .5.2.5.5v8.2c0 .3-.2.5-.5.5H4.8a.5.5 0 0 1-.5-.5V3.9c0-.3.2-.5.5-.5Zm4.8 0h1.6c.3 0 .5.2.5.5v8.2c0 .3-.2.5-.5.5H9.6a.5.5 0 0 1-.5-.5V3.9c0-.3.2-.5.5-.5Z"/>}</svg>;
const Cross = () => <svg className="isl-cross" viewBox="0 0 16 16" aria-hidden="true"><path d="M4.5 4.5l7 7m0-7l-7 7" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round"/></svg>;
/** `title` while Privacy mode is on: what it does, without the name it does it to. */
const RoundButton = ({ label, title = label, onClick, children }: { label: string; title?: string; onClick: () => void; children: ReactNode }) => <button type="button" className="isl-round" aria-label={label} title={title} onClick={onClick}>{children}</button>;
const TextButton = ({ onClick, strong, children }: { onClick: () => void; strong?: boolean; children: ReactNode }) => <button type="button" className="isl-btn" data-strong={strong || undefined} onClick={onClick}>{children}</button>;

function Card({ lead, name, sub, end, side, rows }: { lead: ReactNode; name: string; sub: ReactNode; end?: ReactNode; side?: ReactNode; rows?: ReactNode }) {
  return <div className="isl-card">
    <div className="isl-head">
      <span className="isl-lead" data-isl="lead">{lead}</span>
      <span className="isl-words"><span className="isl-name" data-isl="name" dir="auto">{name}</span><span className="isl-sub" data-isl="row" dir="auto">{sub}</span></span>
      {end !== undefined && <span className="isl-end" data-isl="end">{end}</span>}
      {side && <span className="isl-side" data-isl="row">{side}</span>}
    </div>
    {rows && <div className="isl-rows" data-isl="row">{rows}</div>}
  </div>;
}

/** The last artwork's colours: the card opens out of the pill in the pill's own light, not in a grey one that turns. */
let sampled: { art: string; palette: string[] } | { art: null; palette: null } = { art: null, palette: null };
/** Music and video from another tab: the sidebar's own card, its glow under the whole shape in both sizes. */
function MediaFaces({ tab, main, state, dispatch, card, more, close }: FaceProps & { tab: TabSession; main: boolean }) {
  const { info, art } = useMediaInfo(tab, false), wrap = useRef<HTMLDivElement>(null), inactive = useWindowInactive(), reduced = state.settings.reducedMotion, playing = tab.media === 'playing';
  const text = trackText(info, tabDisplayTitle(tab) || tab.url, tabCardHost(tab.url)), look = soundLookOf(tab, info, info?.volume ?? 1);
  const [palette, setPalette] = useState<string[] | null>(() => sampled.art && sampled.art === art ? sampled.palette : null);
  useEffect(() => { if (!art) return; let alive = true; void samplePalette(art).then(p => { if (alive) setPalette(p); if (p) sampled = { art, palette: p }; }); return () => { alive = false; }; }, [art]);
  const colors = useMemo(() => glowColors({ palette, pictureComing: !!art || !!info?.artSrc, siteTint: paletteFromColor(tab.siteColor), neutral: NEUTRAL }), [palette, art, info?.artSrc, tab.siteColor]);
  useAura(wrap, colors, true, playing, reduced || inactive, GLOW, false);
  const go = () => { if (isSiteRow(tab)) void sidePanelRequest({ type: 'sidepanel.open', id: tab.id }); else if (isPreviewRow(tab)) goToPreview(tab, dispatch); else dispatch({ type: 'tab.select', id: tab.id }); close(); };
  return <div ref={wrap} className="isl-body" data-kind="media" data-veiled={islandVeiled(state.settings) || undefined} data-glow-beat="" data-playing={playing || undefined} style={{ ...tinted((palette ?? paletteFromColor(tab.siteColor))?.[0]), '--isl-c1': colors[0], '--isl-c2': colors[1], '--isl-c3': colors[2], '--isl-c4': colors[3] } as CSSProperties}>
    <div className="isl-glow np-glow" aria-hidden="true"><div className="np-dim"><canvas className="np-aura"/><span className="np-aura-css"/><div className="np-edge"><canvas className="np-aura-edge"/></div></div></div>
    <Pill lead={art ? <img className="isl-art" src={art} alt="" draggable={false}/> : <SiteIdentityIcon url={tab.url} favicon={tab.favicon} size={16} error={false}/>} name={text.title} more={more}
      end={<span className="isl-bars" data-on={look || undefined} aria-hidden="true"><SoundToggle variant="card" sound={look ?? 'playing'} reducedMotion={reduced || inactive}/></span>}/>
    {card && <div className="isl-card isl-card-media np-panel" role="group" aria-label={t('sidebarmedia.region')}><NowPlayingCard tab={tab} main={main} full active={false} reduced={reduced} dispatch={isSiteRow(tab) ? siteRowDispatch(dispatch) : isPreviewRow(tab) ? previewRowDispatch(dispatch, askPeek) : dispatch} onOpen={() => {}} onFold={close} onGo={go}/></div>}
  </div>;
}

function DownloadFaces({ item, state, card, more, close }: FaceProps & { item: Extract<IslandItem, { kind: 'download' }>['item'] }) {
  const share = downloadShare(item), done = item.status === 'Ready', held = item.status === 'Paused', percent = share === null ? '' : `${Math.min(done ? 100 : 99, Math.round(share * 100))}%`;
  const act = (command: 'pause' | 'resume' | 'cancel' | 'open' | 'show') => { void runtime.service({ type: 'downloads.command', id: item.id, command }).catch(() => {}); };
  const can = held ? !!item.canResume : item.status === 'Downloading' && item.canPause !== false, word = held ? t('dl.resumeAria', { name: item.name }) : t('dl.pauseAria', { name: item.name }), veiled = islandVeiled(state.settings);
  return <div className="isl-body" data-kind="download" data-veiled={veiled || undefined}>
    <Pill lead={<Ring share={share} held={held} done={done}/>} name={item.name} end={done ? undefined : percent || undefined} more={more}/>
    {card && <Card name={item.name} sub={downloadMeta(item, false)} end={done ? undefined : percent || undefined}
      lead={done || !can ? <Ring share={share} held={held} done={done}/> : <button type="button" className="isl-ring-button" aria-label={word} title={veiled ? t(held ? 'dl.resume' : 'sidebarmedia.pause') : word} onClick={() => act(held ? 'resume' : 'pause')}><Ring share={share} held={held} glyph={<PauseGlyph held={held}/>}/></button>}
      side={!done && item.canCancel !== false ? <RoundButton label={t('dl.cancelAria', { name: item.name })} title={veiled ? t('island.cancel') : undefined} onClick={() => act('cancel')}><Cross/></RoundButton> : undefined}
      rows={done ? <>{item.canShow !== false && <TextButton onClick={() => { act('show'); close(); }}>{t('dl.showInFolder')}</TextButton>}{item.canOpen !== false && <TextButton strong onClick={() => { act('open'); close(); }}>{t('dl.open')}</TextButton>}</> : undefined}/>}
  </div>;
}

function TabFaces({ tab, state, dispatch, card, more, close }: FaceProps & { tab: TabSession }) {
  const name = tabDisplayTitle(tab) || tab.url, icon = (size: number) => <SiteIdentityIcon url={tab.url} favicon={tab.favicon} size={size} error={!!tab.error}/>;
  return <div className="isl-body" data-kind="tab" data-veiled={islandVeiled(state.settings) || undefined} style={tinted(tab.siteColor)}>
    <Pill lead={icon(16)} name={name} more={more} label={t('island.tabOpened', { name })}/>
    {card && <Card lead={icon(28)} name={name} sub={tabCardHost(tab.url)} rows={<><TextButton onClick={() => { dispatch({ type: 'tab.close', id: tab.id }); close(); }}>{t('island.closeTab')}</TextButton><TextButton strong onClick={() => { dispatch({ type: 'tab.select', id: tab.id }); close(); }}>{t('island.switch')}</TextButton></>}/>}
  </div>;
}

/** The timer's text changes on the second it changes and at no other time, and only while it is on screen in a window that is in front of somebody. */
function useSecond(running: boolean, until: () => number) {
  const [, tick] = useState(0), next = useRef(until); next.current = until;
  useEffect(() => {
    if (!running) return; let timer = 0;
    const plan = () => { window.clearTimeout(timer); if (document.hidden) return; timer = window.setTimeout(() => { tick(n => n + 1); plan(); }, Math.max(40, next.current())); };
    const seen = () => { if (!document.hidden) { tick(n => n + 1); plan(); } };
    plan(); document.addEventListener('visibilitychange', seen);
    return () => { window.clearTimeout(timer); document.removeEventListener('visibilitychange', seen); };
  }, [running]);
}
function TimerFaces({ timer, state, card, more, close }: FaceProps & { timer: Extract<IslandItem, { kind: 'timer' }>['timer'] }) {
  const running = timer.held === null && !timer.over, counts = timer.length > 0;
  useSecond(running, () => { const now = Date.now(); return counts ? ((timer.endsAt ?? now) - now) % 1000 + 25 : 1000 - (now - (timer.since ?? now)) % 1000 + 5; });
  const now = Date.now(), text = timerText(timer, now), name = timer.name || t(counts ? 'island.timer' : 'island.stopwatch'), word = running ? t('sidebarmedia.pause') : t('dl.resume');
  const ends = timer.over ? t('island.timerOver') : !running ? t('dl.status.Paused') : counts ? t('island.endsAt', { time: new Intl.DateTimeFormat(document.documentElement.lang || undefined, { hour: 'numeric', minute: '2-digit' }).format(timer.endsAt ?? now) }) : t('island.running');
  return <div className="isl-body" data-kind="timer" data-veiled={!!timer.name && islandVeiled(state.settings) || undefined} data-over={timer.over || undefined}>
    <Pill lead={<Ring share={timerShare(timer, now)} held={!running && !timer.over} done={timer.over}/>} name={name} end={<span className="isl-time">{text}</span>} more={more}/>
    {card && <Card name={name} sub={ends} end={<span className="isl-time">{text}</span>}
      lead={timer.over ? <Ring share={1} done/> : <button type="button" className="isl-ring-button" aria-label={word} title={word} onClick={() => timerCommand(running ? 'hold' : 'go', { id: timer.id })}><Ring share={timerShare(timer, now)} held={!running} glyph={<PauseGlyph held={!running}/>}/></button>}
      rows={<>{counts && <TextButton onClick={() => timerCommand('more', { id: timer.id, seconds: 60 })}>{t('island.oneMore')}</TextButton>}<TextButton strong={timer.over} onClick={() => { timerCommand('cancel', { id: timer.id }); close(); }}>{timer.over ? t('island.done') : t('island.cancel')}</TextButton></>}/>}
  </div>;
}

function CodeFaces({ code, state, card, more, close }: FaceProps & { code: Extract<IslandItem, { kind: 'code' }>['code'] }) {
  const veiled = islandVeiled(state.settings), [copied, setCopied] = useState(false);
  const copy = () => { void runtime.browserCommand({ type: 'island', tabId: 'interface', action: 'copy', text: code.code }).then(() => { setCopied(true); window.setTimeout(() => { dropCode(code.id); close(); }, 900); }, () => {}); };
  const icon = (size: number) => <SiteIdentityIcon url={`https://${code.host}/`} size={size} error={false}/>, spaced = code.code.length > 5 && /^\d+$/.test(code.code) ? `${code.code.slice(0, Math.ceil(code.code.length / 2))} ${code.code.slice(Math.ceil(code.code.length / 2))}` : code.code;
  return <div className="isl-body" data-kind="code" data-veiled={veiled || undefined}>
    <Pill lead={icon(16)} name={spaced} more={more}/>
    {card && <Card lead={icon(28)} name={spaced} sub={code.from ? t('island.codeFrom', { name: code.from }) : t('island.code')} side={<TextButton strong onClick={copy}>{copied ? t('island.copied') : t('island.copy')}</TextButton>}/>}
  </div>;
}

export function IslandFaces({ item, ...rest }: FaceProps & { item: IslandItem }) {
  switch (item.kind) {
    case 'media': return <MediaFaces tab={item.tab} main={item.main} {...rest}/>;
    case 'download': return <DownloadFaces item={item.item} {...rest}/>;
    case 'tab': return <TabFaces tab={item.tab} {...rest}/>;
    case 'timer': return <TimerFaces timer={item.timer} {...rest}/>;
    case 'code': return <CodeFaces code={item.code} {...rest}/>;
  }
}
