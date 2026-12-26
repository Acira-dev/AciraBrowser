import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { loopKey, type TemplateLoop, type TemplateOverlay } from '../../templates/catalog';
import { coverBox, drawLoops, idleLimit, LOOP_GONE_MS, loopsLeaving, loopsSettled, noLoops, releaseWhen, RELEASE_AFTER_MS, THEME_LIVE_RETRY_MS, themeLivePlay, type DrawnLoops, type ThemeLiveReason } from '../../ui/liveWallpaper';
import { usePowerState } from '../../ui/ownVideo';
import { INPUT_REST_MS, useSignals } from './LiveVideo';
import './live-video.css';

/** Whether the engine decodes this file with the machine's own video hardware (mediaCapabilities powerEfficient), asked once per file and run. */
const efficient = new Map<string, Promise<boolean>>();
type VideoSpec = { src: string; type: string; width: number; height: number; fps: number };
/** A loop's own video, when it has one (a loop may be its overlay alone). */
const ownVideo = (loop: TemplateLoop): VideoSpec | null => (loop.src && loop.type && loop.width && loop.height && loop.fps ? { src: loop.src, type: loop.type, width: loop.width, height: loop.height, fps: loop.fps } : null);
function decodesEfficiently(loop: VideoSpec | TemplateOverlay): Promise<boolean> {
  let answer = efficient.get(loop.src);
  if (!answer) {
    answer = Promise.resolve().then(() => navigator.mediaCapabilities.decodingInfo({ type: 'file', video: { contentType: loop.type, width: loop.width, height: loop.height, bitrate: 6_000_000, framerate: loop.fps } }))
      .then(info => info.supported && info.powerEfficient, () => false);
    efficient.set(loop.src, answer);
  }
  return answer;
}
/** Resolves once the video can show its first frame (decoded, not seeking, at 0: sought there when it was elsewhere); rejects on an error. */
function atFirstFrame(el: HTMLVideoElement): Promise<void> {
  return new Promise((resolve, reject) => {
    const off = () => { el.removeEventListener('loadeddata', check); el.removeEventListener('seeked', check); el.removeEventListener('error', failed); };
    const check = () => { if (el.readyState >= 2 && !el.seeking && el.currentTime === 0) { off(); resolve(); } };
    const failed = () => { off(); reject(new Error('decode')); };
    el.addEventListener('loadeddata', check); el.addEventListener('seeked', check); el.addEventListener('error', failed);
    if (el.currentTime !== 0) el.currentTime = 0;
    check();
  });
}
/** The loops a page draws with its pictures (ui/liveWallpaper.ts drawLoops has the rules): `under` goes below the picture on screen, above the one it replaces; `leaving` and
 *  `now` above it. Each is a <ThemeLive key={d.key} loop={d.loop} active={d.active}>, all of them children of the same element, so one that changes place keeps its video. */
export function useDrawnLoops(picture: string, loop: TemplateLoop | null): DrawnLoops<TemplateLoop> {
  const [drawn, setDrawn] = useState<DrawnLoops<TemplateLoop>>(() => drawLoops(noLoops(picture), picture, loop, loopKey));
  const next = drawLoops(drawn, picture, loop, loopKey); if (next !== drawn) setDrawn(next);
  useEffect(() => { if (!loopsLeaving(next)) return; const timer = window.setTimeout(() => setDrawn(now => now === next ? loopsSettled(now) : now), LOOP_GONE_MS); return () => window.clearTimeout(timer); }, [next]);
  return next;
}
/**
 * A theme's live picture (14.9; the research and measurements: the design notes): the moving part of the picture shown, a seamless loop rendered by
 * the picture's own renderer, laid on the still exactly where that part is (the picture's own cover box, at its own focal point; the loop's rect in it), so everything outside
 * the rect is the still itself. The loop's outer rows and columns are the still too (feathered inside the video), so nothing marks its edge. Used by the New Tab and by the
 * theme's details in the shop.
 * - `active`: the theme's Live switch is on and its loop is downloaded. Off, it fades back to the still (the picture's own 600 ms) and gives its decoder back.
 * - It plays only while ui/liveWallpaper.ts themeLivePlay says so (14.4's livePlay: the page on screen in the active window, input in the last 2 minutes, motion not reduced,
 *   Low Power Mode off; and never on battery, and only where the engine decodes the file with the machine's video hardware: Linux decodes in software by default, so there it
 *   stays still). `onReason` is told why it is not playing (the Live chip's tooltip).
 * - Never any sound: the file has none, and the element is muted.
 * - Its first frame is the still's own picture, and it fades in only once a frame has been presented, so it never flashes.
 * - A pause keeps the frame. Paused RELEASE_AFTER_MS while nobody can see the page, the decoder is given back and the still shows; it then starts again from its first frame.
 * - A decode error fades it back to the still and gives the decoder back; it tries once more THEME_LIVE_RETRY_MS later, then stays the still for this page.
 * - An overlay (loop.overlay, e.g. rain over the whole picture at half size) is a second video above the loop and the still, at its own rect, added to what is under it
 *   (mix-blend-mode plus-lighter: its black adds nothing, so its first frames and its fade never darken or cover the picture). It starts and stops with the loop, is released
 *   with it, fades in once its own first frame is presented, and loops on its own length. Either one failing to decode fades both back to the still. Nothing else changes:
 *   no layout, no text; with Live off neither is there.
 * - A dry plate (loop.plate: the picture without the rain the still has painted in) stands in for the still while the loop plays, under the loop and the overlay.
 * - A loop with a plate or an overlay is a STACK: every start of it (Live on, a page opened with Live on, after a pause, after the 30 s release, a New Tab come
 *   back to) is one crossfade from the still to the stack, the art lead's 0.8 s ease-in-out, with the videos already playing underneath (their rain is graded
 *   softer than the rain painted into the kept still, which is never recoloured, so a cut would show a step; under about 0.5 s a fade reads as a flash, over
 *   about 1.2 s as an effect). Never at the loop point: the videos loop by themselves. Every stop (a pause, Live off, failing) is the picture's own fade back
 *   to the plain still; a pause keeps the decoders until the release. A plain loop (no plate, no overlay: its first frame is the still) starts as before.
 */
export function ThemeLive({ loop, reduced, active = true, position = [0.5, 0.5], onReason }: { loop: TemplateLoop; reduced: boolean; active?: boolean; position?: readonly [number, number]; onReason?: (reason: ThemeLiveReason | 'playing' | 'off') => void }) {
  const element = useRef<HTMLVideoElement>(null), over = useRef<HTMLVideoElement>(null), plateRef = useRef<HTMLImageElement>(null), box = useRef<HTMLDivElement>(null);
  const overlay = loop.overlay, plate = loop.plate, stack = !!(plate || overlay);
  const signals = useSignals(), power = usePowerState(true);
  const [ok, setOk] = useState<boolean | null>(null), [shown, setShown] = useState(false), [overShown, setOverShown] = useState(false), [together, setTogether] = useState(false), [failures, setFailures] = useState(0), [retry, setRetry] = useState(0);
  const [quietSince, setQuietSince] = useState<number | null>(null), [, tick] = useState(0);
  // both in the machine's video hardware, or neither plays
  useEffect(() => { let alive = true; const own = ownVideo(loop); void Promise.all([own ? decodesEfficiently(own) : true, overlay ? decodesEfficiently(overlay) : true]).then(([a, b]) => { if (alive) setOk(a && b); }); return () => { alive = false; }; }, [loop, overlay]);
  useEffect(() => { setQuietSince(signals.idle ? Date.now() - INPUT_REST_MS : null); }, [signals.idle]);
  const limit = idleLimit(power.onBattery);
  useEffect(() => { if (quietSince === null) return; const timer = window.setTimeout(() => tick(value => value + 1), Math.max(0, quietSince + limit - Date.now()) + 20); return () => window.clearTimeout(timer); }, [quietSince, limit]);
  const decision = themeLivePlay({ visible: signals.visible, windowActive: signals.windowActive, quietMs: quietSince === null ? 0 : Math.max(0, Date.now() - quietSince), reducedMotion: reduced || signals.systemReduced, lowPower: power.lowPower, onBattery: power.onBattery, efficient: ok, failures });
  const play = active && decision.play, reason: ThemeLiveReason | 'playing' = decision.play ? 'playing' : decision.reason;
  const release = releaseWhen(reason);
  useEffect(() => { onReason?.(active ? reason : 'off'); }, [active, reason, onReason]);

  // the box follows the parent's size (a resize, the sidebar, the details' width): read on a resize only, never per frame
  useLayoutEffect(() => {
    const el = box.current, parent = el?.parentElement; if (!el || !parent) return;
    const place = () => { const r = coverBox(parent.clientWidth, parent.clientHeight, position); el.style.left = `${r.left}px`; el.style.top = `${r.top}px`; el.style.width = `${r.width}px`; el.style.height = `${r.height}px`; };
    place();
    const observer = new ResizeObserver(place); observer.observe(parent);
    return () => observer.disconnect();
  }, [position[0], position[1]]);

  /** The loop and its overlay, each with its file and its own "shown" (it fades in once its own first frame is presented). */
  type Layer = [HTMLVideoElement, string, (v: boolean) => void];
  const layers = (): Layer[] => ([[element.current, loop.src, setShown], [over.current, overlay?.src, setOverShown]] as [HTMLVideoElement | null, string | undefined, (v: boolean) => void][])
    .filter((l): l is Layer => !!l[0] && !!l[1]);

  useEffect(() => {
    const undo = layers().map(([el]) => {
      el.muted = true; el.defaultMuted = true; el.volume = 0; el.disablePictureInPicture = true; el.disableRemotePlayback = true;
      const hush = () => { if (!el.muted || el.volume !== 0) { el.muted = true; el.volume = 0; } };
      el.addEventListener('volumechange', hush);
      return () => el.removeEventListener('volumechange', hush);
    });
    return () => { for (const u of undo) u(); };
  }, []);

  // a plain loop (no plate, no overlay): it fades in once its first frame is presented; a pause keeps the frame
  useEffect(() => {
    const all = layers(); if (stack || !all.length) return;
    let alive = true, timer = 0;
    if (play) {
      const undo = all.map(([el, src, show]) => {
        if (!el.getAttribute('src')) el.src = src;
        const presented = () => { const rvfc = (el as HTMLVideoElement & { requestVideoFrameCallback?: (cb: () => void) => number }).requestVideoFrameCallback; if (rvfc) rvfc.call(el, () => { if (alive) show(true); }); else el.addEventListener('timeupdate', () => { if (alive) show(true); }, { once: true }); };
        el.addEventListener('playing', presented, { once: true });
        return () => el.removeEventListener('playing', presented);
      });
      // they start together (each then loops on its own length)
      for (const [el] of all) void el.play().catch(() => undefined);
      return () => { alive = false; for (const u of undo) u(); };
    }
    if (all.some(([el]) => el.getAttribute('src'))) {
      for (const [el] of all) el.pause();
      // switched off: back to the still with the picture's own fade, then the decoders go
      if (!active) { for (const [, , show] of all) show(false); timer = window.setTimeout(() => { if (alive) for (const [el] of all) { el.removeAttribute('src'); el.load(); } }, 700); }
      // nobody can see the page: the decoders go back and the still shows (the next start is the loop's first frame, the still's own picture)
      else if (release) timer = window.setTimeout(() => {
        if (!alive) return;
        for (const [el, , show] of all) { el.dataset.instant = ''; show(false); el.removeAttribute('src'); el.load(); }
        requestAnimationFrame(() => { for (const [el] of all) delete el.dataset.instant; });
      }, RELEASE_AFTER_MS);
    }
    return () => { alive = false; window.clearTimeout(timer); };
  }, [play, release, active, loop.src, overlay?.src, plate?.src, retry]);

  // a stack (a plate or an overlay): every start a crossfade from the still with the videos already playing underneath; every stop the picture's fade
  useEffect(() => {
    const all = layers(), img = plateRef.current; if (!stack || !all.length) return;
    let alive = true, timer = 0;
    if (play) {
      void (async () => {
        if (img && plate && !img.getAttribute('src')) img.src = plate.src;
        for (const [el, src] of all) { el.pause(); if (!el.getAttribute('src')) { el.preload = 'auto'; el.src = src; } }
        try { await Promise.all([img ? img.decode() : null, ...all.map(([el]) => atFirstFrame(el))]); } catch { return; /* a failure takes its own path */ }
        if (!alive) return;
        for (const [el] of all) void el.play().catch(() => undefined);   // moving already as the crossfade begins
        setTogether(true);
      })();
      return () => { alive = false; };
    }
    for (const [el] of all) el.pause();
    setTogether(false);
    const drop = () => { for (const [el] of all) { el.removeAttribute('src'); el.load(); } img?.removeAttribute('src'); };
    if (!active) timer = window.setTimeout(() => { if (alive) drop(); }, 700);
    else if (release) timer = window.setTimeout(() => { if (alive) drop(); }, RELEASE_AFTER_MS);
    return () => { alive = false; window.clearTimeout(timer); };
  }, [play, release, active, loop.src, overlay?.src, plate?.src, retry]);

  useEffect(() => {
    const all = layers(); if (!all.length) return;
    let timer = 0, gone = 0;
    // either one failing takes both back to the still (one failure, however many of them fire)
    const failed = () => {
      if (timer) return;
      for (const [, , show] of all) show(false);
      setTogether(false);
      setFailures(n => n + 1);
      gone = window.setTimeout(() => { for (const [el] of all) { el.removeAttribute('src'); el.load(); } }, 700);
      timer = window.setTimeout(() => { timer = 0; setRetry(n => n + 1); }, THEME_LIVE_RETRY_MS);
    };
    for (const [el] of all) el.addEventListener('error', failed);
    return () => { for (const [el] of all) el.removeEventListener('error', failed); window.clearTimeout(timer); window.clearTimeout(gone); };
  }, []);

  // the page goes: the sources go with it
  // (a moment after the page is gone, not in the same frame: the page's last frame may still draw them; given back under it, the GPU process logs a missing image)
  useEffect(() => { const all = layers(), img = plateRef.current; return () => { for (const [el] of all) el.pause(); window.setTimeout(() => { for (const [el] of all) { el.removeAttribute('src'); el.load(); } img?.removeAttribute('src'); }, 250); }; }, []);

  if (ok === false) return null;
  const at = ([x0, y0, x1, y1]: readonly [number, number, number, number]) => ({ left: `${x0 * 100}%`, top: `${y0 * 100}%`, width: `${(x1 - x0) * 100}%`, height: `${(y1 - y0) * 100}%` } as CSSProperties);
  const seen = (own: boolean) => (stack ? together : own) || undefined;
  return <div className="theme-live" ref={box} aria-hidden="true" data-stack={stack || undefined}>
    {plate && <img ref={plateRef} className="theme-live-plate" alt="" draggable={false} decoding="async" data-shown={together || undefined} />}
    {loop.src && loop.rect && <video ref={element} className="theme-live-video" data-shown={seen(shown)} data-live={active ? reason : 'off'} muted loop playsInline preload="none" tabIndex={-1} disablePictureInPicture disableRemotePlayback controls={false}
      style={at(loop.rect)} />}
    {overlay && <video ref={over} className="theme-live-video theme-live-overlay" data-shown={seen(overShown)} data-live={active ? reason : 'off'} data-blend={overlay.blend} muted loop playsInline preload="none" tabIndex={-1} disablePictureInPicture disableRemotePlayback controls={false}
      style={at(overlay.rect)} />}
  </div>;
}
