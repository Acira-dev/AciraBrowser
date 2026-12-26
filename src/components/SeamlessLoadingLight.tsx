/*
 * Seamless has no bar, so its loading line had nowhere to be: while a page loaded nothing on screen said so. Here the few points of frame along the window's
 * top edge say it: one soft lamp, in the loading line's own colour (the theme's light, or the accent without a theme), standing where the load is. It comes in
 * only once a load has taken a moment, glides as the load goes on, and is gone, element and all, when the page is in: at rest there is nothing to draw.
 *
 * The state is the loading line's own rule (ui/navigationLine.ts lineStep), so it belongs to the main frame's navigation and to nothing else. Only transform and
 * opacity move, and only when the progress does: a load that has stopped moving costs nothing. With Reduce motion (or Animation speed Off) the lamp stands in the
 * middle, comes and goes in a cut, and never travels.
 */
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import type { TabSession } from '../runtime/types';
import { MIN_PROGRESS, lineStep } from '../ui/navigationLine';
import { LAMP_FADE_MS, LAMP_RUN_MS, lampAfter, type LampPhase } from '../ui/seamlessLamp';
import '../styles/seamless-loading.css';

export function SeamlessLoadingLight({ tab, reduced }: { tab: TabSession; reduced: boolean }) {
  const web = tab.contentKind === 'web' && /^https?:/i.test(tab.url), loading = web && !!tab.loading && !tab.error, progress = tab.progress;
  const [lamp, setLamp] = useState<{ phase: LampPhase; at: number; run: number }>({ phase: 'off', at: 0, run: 0 });
  const last = useRef<{ loading: boolean; progress?: number }>({ loading: false }), phase = useRef<LampPhase>('off');
  useLayoutEffect(() => {
    const step = lineStep({ loading, progress, web, error: !!tab.error }, last.current, { active: phase.current === 'on' });
    last.current = { loading, progress };
    const next = lampAfter(phase.current, step); if (step === 'none' && next === phase.current) return;
    phase.current = next;
    setLamp(was => step === 'begin' ? { phase: next, at: progress ?? MIN_PROGRESS, run: was.run + 1 } : { ...was, phase: next, at: next === 'done' ? 1 : Math.max(was.at, progress ?? 0) });
  }, [loading, progress, tab.error, web]);
  useEffect(() => {
    if (lamp.phase !== 'done' && lamp.phase !== 'gone') return;
    const timer = window.setTimeout(() => { phase.current = 'off'; setLamp(was => ({ ...was, phase: 'off' })); }, reduced ? 0 : LAMP_FADE_MS + (lamp.phase === 'done' ? LAMP_RUN_MS : 0));
    return () => window.clearTimeout(timer);
  }, [lamp.phase, lamp.run, reduced]);
  if (lamp.phase === 'off' || (reduced && lamp.phase !== 'on')) return null;
  return <i key={lamp.run} className="seam-load" data-phase={lamp.phase} data-still={reduced || undefined} aria-hidden="true"><b className="seam-lamp" style={{ '--at': lamp.at } as CSSProperties}/></i>;
}
