import { useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import type { Settings } from '../../../runtime/types';
import { studyFinish } from '../../../ui/theme';
import { frameAngleOf, frameColours, frameGlowOn, frameMaterialOf } from '../../../runtime/ownColours';
import { wallOf } from './wall';
import { fixedGlowSample } from '../../../ui/frameField';
import { ambientStops, type AmbientStops } from '../../../ui/ambientColours';
import { glowPieces, paintGlow, type GlowPage } from './glowPieces';
import { normalizeActiveBorder } from '../../../ui/activeBorder';
import type { MiniLayout } from '../ChoiceCards';
import { isMac } from '../../../ui/platform';
import { ToolbarIcon } from '../../../components/ToolbarIcon';
import { t } from '../../../i18n';
import './look-preview.css';

/**
 * The colour editor's live preview: Acira itself, small, on a desktop. It is painted by the app's OWN colour rules, not a picture of them:
 * - every colour is a token of ui/theme.ts `studyFinish` for that mode (the call the Light / Dark cards make);
 * - the frame is the window's own field (ui/frameField.ts): one tone, the corner-to-corner gradient, Glossy's shine; Glass lets the desktop through at the
 *   window's own veil (the Window opacity setting);
 * - the still glow is Ambient's own light (ui/ambientColours.ts): the same sample of your colours (`fixedGlowSample`), the same strength and readability gate
 *   (`ambientStops`), drawn into the sidebar and the toolbar from the page's edges with the same fall-off (styles/ambient.css), and the thin margins round
 *   the page as its field rows;
 * - the open tab, the open Favorite and the address field wear the REAL active-border ring (styles/active-border.css draws it from `data-ab-demo`).
 * Nothing moves; nothing here is a control. `focus` names the part the editor's pointer or keyboard is on, so the preview shows what that control changes.
 */
export type LookPart = 'frame' | 'glow' | 'border' | 'pages' | 'sidebar' | 'toolbar' | 'tabs' | null;
/** The window, in its own pixels; the editor zooms it to its width. Sidebar 154 (the page starts there), toolbar 40 (the page starts under it). */
const W = 600, H = 246, BAND = 56, STAGE_W = W + 40, SIDE = 154, BAR = 40, MARGIN = 8;
/** Ambient's fall-off (styles/ambient.css: 100 % at the page's edge, 70 % at 48 px, 34 % at 112, 10 % at 176, nothing from 232), at this sidebar's scale (154 of 240). */
const FALL = [48, 112, 176, 232].map(px => Math.round(px * SIDE / 240));
/** The tabs and the open page: sites' own names, shown as they are in every language (the test sites the rigs use). */
const SITES: readonly (readonly [string, string])[] = [['Harbor Docs', '#3b6ff5'], ['Atlas', '#0f9d7a'], ['Field Notes', '#d9822b'], ['Tiny Type', '#7a4bd1']]; // i18n-ignore: site names
const ADDRESS = 'harbor.dev/docs'; // i18n-ignore: an address
/** The page card's corner radius: its cut-outs (inside its box, outside its curve) show the frame, and the light, as the window's do (ambientColours cornerLight). */
const R = 9;
/** The page's rectangle in the window, per layout. */
const PAGES: Record<'top' | 'left' | 'right', GlowPage> = {
  top: { left: MARGIN, top: 70, width: W - 2 * MARGIN, height: H - 70 - MARGIN },
  left: { left: SIDE, top: BAR, width: W - SIDE - MARGIN, height: H - BAR - MARGIN },
  right: { left: MARGIN, top: BAR, width: W - SIDE - MARGIN, height: H - BAR - MARGIN },
};
const hexOf = (triple: string | undefined) => '#' + String(triple ?? '0 0 0').trim().split(/\s+/).map(v => Math.max(0, Math.min(255, Math.round(+v))).toString(16).padStart(2, '0')).join('');
const hex6 = (v: string | undefined) => (v && /^#[\da-f]{6}$/i.test(v) ? v : undefined);

/** The still glow as the window draws it: Ambient's stops for your colours over this mode's frame. Null when the glow is off. */
function glowOf(settings: Settings, tokens: Record<string, string>, dark: boolean, side: 'left' | 'right'): AmbientStops | null {
  if (!frameGlowOn(settings)) return null;
  const base = { dark: tokens['--sidebar-tone'] ? tokens['--sidebar-tone'] === 'dark' : dark, frame: hexOf(tokens['--sidebar-rgb']), ink: tokens['--sidebar-ink'] || '#16181c', muted: tokens['--sidebar-muted'] || '#60636c', accent: hex6(tokens['--chrome-accent']), marker: hex6(tokens['--sidebar-selection-marker']) };
  return ambientStops(fixedGlowSample(frameColours(settings), side, frameAngleOf(settings)), base, settings.siteColor === 'rich' ? 'rich' : 'soft');
}

/** The still glow, one canvas over the frame (glowPieces.ts): drawn again only when the light, the layout or the zoom changes. */
function GlowCanvas({ light, page, top, side, frame, zoom }: { light: AmbientStops; page: GlowPage; top: boolean; side: 'left' | 'right'; frame: string; zoom: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const scale = zoom * (typeof devicePixelRatio === 'number' ? devicePixelRatio : 1);
  const pieces = useMemo(() => glowPieces(light, page, { w: W, h: H, top, side, r: R, margin: MARGIN, frame }), [light, page, top, side, frame]);
  useLayoutEffect(() => { if (ref.current) paintGlow(ref.current, pieces, { w: W, h: H, scale, fall: FALL }); }, [pieces, scale]);
  return <canvas ref={ref} className="lp-glow" />;
}

function Stage({ settings, dark, layout, focus, zoom }: { settings: Settings; dark: boolean; layout: MiniLayout; focus: LookPart; zoom: number }) {
  const tokens = studyFinish(settings, dark, false, Boolean(settings.reducedTransparency)) as Record<string, string>;
  const material = frameMaterialOf(settings), glass = material === 'glass' && !settings.reducedTransparency;
  const gradient = frameColours(settings).length > 1 && !settings.sidebarColor;
  const look = normalizeActiveBorder(settings.activeBorder);
  const top = layout === 'toolbar', side = settings.sidebarSide === 'right' ? 'right' : 'left';
  const light = useMemo(() => glowOf(settings, tokens, dark, side), [JSON.stringify([frameColours(settings), frameAngleOf(settings), settings.frameGlow, settings.colorPreset, settings.siteColor, tokens['--sidebar-rgb'], tokens['--sidebar-ink'], tokens['--sidebar-muted'], tokens['--chrome-accent'], tokens['--sidebar-selection-marker'], dark, side])]);   // eslint-disable-line react-hooks/exhaustive-deps
  // the page's rectangle in the window, and the margins round it
  const page = PAGES[top ? 'top' : side];
  const frameColour = hexOf(tokens['--sidebar-rgb']);
  const style = {
    ...tokens,
    // the frame: its field when it has one, else its one tone; named here, never left to inherit (the page round the editor has the window's own field)
    '--lp-frame': glass
      ? (gradient && tokens['--frame-veil'] ? tokens['--frame-veil'] : 'rgb(var(--sidebar-rgb) / calc((var(--chrome-veil-top) + var(--chrome-veil-bottom)) / 2))')
      : (tokens['--frame-solid'] ?? 'rgb(var(--sidebar-rgb))'),
    // the open tab: the Tabs colour when there is one (semanticColors' selected tab), else the sidebar's own card (sidebar.css), named here for this stage's mode
    '--lp-open-bg': settings.tabColor ? tokens['--tab-selection-bg'] : dark ? 'rgb(255 255 255 / .1)' : '#fff',
    '--lp-open-fg': settings.tabColor ? tokens['--tab-selection-fg'] : dark ? 'rgb(var(--sidebar-ink-rgb))' : '#1c1d21',
    '--lp-open-rim': dark ? 'inset 0 0 0 1px rgb(255 255 255 / .1), inset 0 1px 0 rgb(255 255 255 / .06), 0 1px 2px rgb(0 0 0 / .28)' : '0 0 0 1px rgb(0 0 0 / .08), 0 1px 2px rgb(0 0 0 / .06)',
    // the ring's tone, as styles/active-border.css gives it for a light or a dark chrome
    '--ab-hi-amount': dark ? '58%' : '88%', '--ab-hi-toward': dark ? '#fff' : '#000',
    '--ab-seat': dark ? '0 1px 2px rgb(0 0 0 / .26)' : '0 1px 2px rgb(0 0 0 / .06)',
    '--ab-top': look === 'plain' ? '0 0 transparent' : dark ? 'inset 0 1px 0 rgb(255 255 255 / .06)' : 'inset 0 1px 0 rgb(255 255 255 / .7)',
    '--frame-dir': side === 'right' ? 'to bottom left' : 'to bottom right', '--frame-flip': side === 'right' ? -1 : 1,
  } as CSSProperties;
  const ico = (c: string) => ({ '--ico': c } as CSSProperties);
  return <div className="lp-stage" data-dark={dark || undefined} data-glass={glass || undefined} data-glow={light ? '' : undefined} data-focus={focus ?? undefined} data-layout={top ? 'top' : 'side'} data-side={side === 'right' ? 'right' : undefined} style={style}>
    <div className="lp-wall" style={dark ? undefined : { background: wallOf(settings) }} />
    <div className="lp-win">
      <div className="lp-frame" />
      {settings.toolbarColor && <div className="lp-toolbar-fill" />}
      {light && <GlowCanvas light={light} page={page} top={top} side={side} frame={frameColour} zoom={zoom} />}
      <div className="lp-part lp-part-sidebar" />
      <div className="lp-part lp-part-toolbar" />
      {isMac() && <span className="lp-lights"><i className="lp-light" /><i className="lp-light" /><i className="lp-light" /></span>}
      {top ? <div className="lp-strip">
        <span className="lp-tab ab-demo-row" data-ab-demo={look} data-ab-active=""><i className="lp-ico" style={ico(SITES[0][1])} /><span className="lp-label">{SITES[0][0]}</span></span>
        <span className="lp-tab"><i className="lp-ico" style={ico(SITES[1][1])} /><span className="lp-label">{SITES[1][0]}</span></span>
        <span className="lp-tab"><i className="lp-ico" style={ico(SITES[2][1])} /><span className="lp-label">{SITES[2][0]}</span></span>
        <span className="lp-plus" />
      </div> : <div className="lp-side">
        <div className="lp-favs">
          {['#e35d6a', '#3b6ff5', '#0f9d7a', '#d9822b', '#7a4bd1', '#2a8fbd'].map((c, i) => <span key={c} className={i === 1 ? 'lp-fav ab-demo-tile' : 'lp-fav'} data-ab-demo={i === 1 ? look : undefined} data-ab-active={i === 1 ? '' : undefined}><i className="lp-fav-ico" style={ico(c)} /></span>)}
        </div>
        <div className="lp-rows">
          {SITES.map(([name, colour], i) => <span key={name} className={i === 0 ? 'lp-row lp-row-open ab-demo-row' : 'lp-row'} data-ab-demo={i === 0 ? look : undefined} data-ab-active={i === 0 ? '' : undefined}><i className="lp-ico" style={ico(colour)} /><span className="lp-label">{name}</span></span>)}
        </div>
        <span className="lp-new"><i className="lp-plus" /><span className="lp-label">{t('browsermenu.newTab')}</span></span>
      </div>}
      <div className="lp-bar">
        <span className="lp-nav"><ToolbarIcon name="back" size={12} /><ToolbarIcon name="forward" size={12} /><ToolbarIcon name="reload" size={12} /></span>
        <span className="lp-field"><i className="lp-lock" /><span className="lp-label">{ADDRESS}</span></span>
        <span className="lp-tools"><ToolbarIcon name="star" size={12} /><ToolbarIcon name="menu" size={12} /></span>
      </div>
      <div className="lp-page">
        <div className="lp-page-head"><i className="lp-ico" style={ico(SITES[0][1])} /><span>{SITES[0][0]}</span><span className="lp-page-links"><b className="lp-line" /><b className="lp-line" /><b className="lp-line" /></span></div>
        <div className="lp-page-body">
          <div className="lp-copy"><b className="lp-h lp-line" /><b className="lp-line" /><b className="lp-line" /><b className="lp-line" style={{ width: '74%' }} /><span className="lp-btn" /></div>
          <div className="lp-pic" />
        </div>
      </div>
      <div className="lp-rim" />
    </div>
  </div>;
}

export function LookPreview({ settings, mode = settings.appearance, layout, focus = null, children }: { settings: Settings; /** the mode shown: the editor's own preview switch (previewMode.ts), Acira's appearance when not given */ mode?: Settings['appearance']; layout: MiniLayout; focus?: LookPart; /** laid over the desktop's top band, above the window, at the editor's own size */ children?: ReactNode }) {
  const box = useRef<HTMLDivElement>(null), [{ zoom, width }, setFit] = useState({ zoom: 1, width: STAGE_W });
  // H35 (review): what the band holds may wrap onto a second row (150 %, German) rather than be cut: the band grows to its words and the window moves down with it
  const bandBox = useRef<HTMLDivElement>(null), [need, setNeed] = useState(0);
  useLayoutEffect(() => {
    const el = bandBox.current; if (!el) return;
    const measure = () => { const kids = [...el.children] as HTMLElement[]; if (!kids.length) return; let top = Infinity, bottom = -Infinity;
      for (const kid of kids) { const r = kid.getBoundingClientRect(); if (!r.height) continue; top = Math.min(top, r.top); bottom = Math.max(bottom, r.bottom); }
      const want = bottom > top ? Math.ceil(bottom - top + 12) : 0; setNeed(prev => (Math.abs(prev - want) < 1 ? prev : want)); };
    measure(); const ro = new ResizeObserver(measure); ro.observe(el); for (const kid of el.children) ro.observe(kid); return () => ro.disconnect();
  });
  useLayoutEffect(() => {
    const el = box.current; if (!el) return;
    // past full size the window stays at full size, centred, and the desktop runs on to the edges
    const fit = () => { const w = el.clientWidth; if (!w) return; const z = Math.min(1.04, w / STAGE_W); setFit(prev => (Math.abs(prev.zoom - z) < .001 && Math.abs(prev.width - w / z) < .5 ? prev : { zoom: z, width: w / z })); };
    fit();
    const ro = new ResizeObserver(fit); ro.observe(el);
    return () => ro.disconnect();
  }, []);
  // the desktop's band above the window never gets shorter than 44 px on screen: the name and Light / Dark / Auto sit there
  const band = Math.max(BAND, Math.round(Math.max(44, need) / zoom)), stageH = band + H + 20;
  return <div ref={box} className="lp" style={{ height: Math.round(stageH * zoom) }}>
    <div className="lp-scale" aria-hidden="true" data-mode={mode} style={{ zoom, width, height: stageH, '--lp-band': `${band}px` } as CSSProperties}>
      {mode === 'system'
        ? <><div className="lp-half" data-half="light"><Stage settings={settings} dark={false} layout={layout} focus={focus} zoom={zoom} /></div><div className="lp-half" data-half="dark"><Stage settings={settings} dark layout={layout} focus={focus} zoom={zoom} /></div></>
        : <Stage settings={settings} dark={mode === 'dark'} layout={layout} focus={focus} zoom={zoom} />}
    </div>
    {children && <div ref={bandBox} className="lp-band" style={{ height: Math.round(band * zoom) }}>{children}</div>}
  </div>;
}

/** A piece of Acira for the colour picker (b149): the window's top-left corner (the frame, the Favorites, the open tab, the page's edge) in a look, as the
 *  editor's preview draws it, cropped and zoomed to `width` x `height`. `dark` is the mode in use. */
const PIECE = { x: 0, y: 26, w: 380, h: 126 };
export function LookPiece({ settings, dark, layout = 'sidebar', width = 292, height = 96 }: { settings: Settings; dark: boolean; layout?: MiniLayout; width?: number; height?: number }) {
  const zoom = Math.max(width / PIECE.w, height / PIECE.h);
  return <div className="lp lp-piece" style={{ width, height }}>
    <div className="lp-scale" style={{ zoom, width: STAGE_W, height: BAND + H + 20, position: 'absolute', left: -(20 + PIECE.x), top: -(BAND + PIECE.y), '--lp-band': `${BAND}px` } as CSSProperties}>
      <Stage settings={settings} dark={dark} layout={layout} focus={null} zoom={zoom} />
    </div>
  </div>;
}
