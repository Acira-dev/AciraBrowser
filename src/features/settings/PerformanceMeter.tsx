import { useEffect, useState, type CSSProperties } from 'react';
import type { SettingsPanelProps } from './panels';
import { t } from '../../i18n';
import { nearestStep, PERFORMANCE_STEPS, performancePatch, performanceStep, type PerformanceStep } from '../../runtime/performanceMeter';
import './performance-meter.css';

const word = (step: PerformanceStep) => t(`performance.${step}` as const);

/** One meter with three stops (runtime/performanceMeter.ts says what each one sets). A real slider: the arrows, Home and End move it, a press on a word goes there. */
export function PerformanceMeter({ state, dispatch }: SettingsPanelProps) {
  // The handle follows the hand at once: the setting comes back a moment later, and until then a handle read from it jumped back, and a second quick press of an arrow started from the old stop.
  const settings = state.settings, kept = performanceStep(settings), [picked, setPicked] = useState<PerformanceStep | null>(null), step = picked ?? kept, at = PERFORMANCE_STEPS.indexOf(step ?? nearestStep(settings));
  useEffect(() => { if (!picked) return; if (picked === kept) { setPicked(null); return; } const timer = window.setTimeout(() => setPicked(null), 1500); return () => window.clearTimeout(timer); }, [picked, kept]);
  // Every line lies in the same place and only the one that counts is seen: a longer one never moves the page while the handle is dragged.
  const lines = [...PERFORMANCE_STEPS.map(one => ({ one: one as PerformanceStep | null, text: t(`performance.${one}Line` as const) })), { one: null, text: t('performance.ownLine') }], line = lines.find(item => item.one === step)!.text;
  const pick = (index: number) => { const next = PERFORMANCE_STEPS[index]; if (!next || next === step) return; setPicked(next); dispatch({ type: 'settings.update', patch: performancePatch(next, settings) }); };
  return (
    <section className="st-group" aria-label={t('performance.title')} data-group="performance" data-setting="performance" data-form-item>
      <div className="st-group-body">
        <div className="st-row pm" data-stacked="" data-own={step ? undefined : ''}>
          <div className="st-copy"><span className="st-title">{t('performance.title')}</span><p className="pm-lines">{lines.map(item => <span className="pm-line" key={item.one ?? 'own'} data-on={item.one === step || undefined} aria-hidden={item.one !== step || undefined}>{item.text}</span>)}</p></div>
          <div className="pm-meter" style={{ '--pm-at': at } as CSSProperties}>
            <input className="pm-input" type="range" min={0} max={2} step={1} value={at} aria-label={t('performance.title')} aria-valuetext={step ? word(step) : t('performance.own')} aria-description={line} onChange={event => pick(Number(event.target.value))} />
            <span className="pm-track" aria-hidden="true"><i className="pm-way" /><b className="pm-knob" /></span>
            <span className="pm-words" aria-hidden="true">
              {PERFORMANCE_STEPS.map((one, index) => <button key={one} className="pm-word" type="button" tabIndex={-1} data-on={one === step || undefined} onClick={() => pick(index)}>{word(one)}</button>)}
            </span>
          </div>
        </div>
      </div>
    </section>
  );
}
