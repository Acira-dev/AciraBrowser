// SPDX-License-Identifier: AGPL-3.0-only
/* LEVELS (23 Nov, founder: "it should be an actual progress bar"): ONE bar for a usage window, in the model menu (compact: label, bar and number on one line) and in Settings > Models (the label on the left,
 * the number on the right, the full-width bar under it, and the muted "Resets in 2 h 10 min" line). The bar ALWAYS fills as use grows (fuller = closer to the limit) for every connection; the number is worded
 * the way the provider's own app words it (ChatGPT counts what is left, Claude what is used): `amountText` follows the window's `show`. Nothing animates (the performance rules: only transform and opacity move). */
import { amountText, arcToneOf, labelText, resetLine, toneOf, type UsageWindowView } from './usage';
import './usage.css';

type Say = (id: never, params?: Record<string, string | number>) => string;

/** `arcTones` (LIMUI1, the limits card): the colours come at the ring's own points (caution from about 75 %, warning from 90 %, limit when reached), so a bar and the arc beside it agree. */
export function UsageBar({ w, t, compact = false, now, arcTones = false }: { w: UsageWindowView & { usedFraction: number }; t: Say; compact?: boolean; now?: number; arcTones?: boolean }) {
  const label = labelText(t, w);
  const amount = amountText(t, w);
  const reset = resetLine(t, w, now);
  const tone = arcTones ? arcToneOf(w.usedFraction) : w.usedFraction >= 1 ? 'limit' : toneOf(w.usedFraction);
  const percent = Math.round(w.usedFraction * 100);
  const text = [label, amount, reset].filter(Boolean).join(' · ');
  const track = <span className="us-bar__track" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} aria-valuetext={text} aria-label={label}><span className="us-bar__fill" style={{ inlineSize: `${percent}%` }} /></span>;
  if (compact) {
    return <div className="us-bar us-bar--compact" data-tone={tone} title={reset || undefined}>
      <span className="us-bar__label">{label}</span>{track}<span className="us-bar__num">{amount}</span>
    </div>;
  }
  return <div className="us-bar" data-tone={tone}>
    <div className="us-bar__head"><span className="us-bar__label">{label}</span><span className="us-bar__num">{amount}</span></div>
    {track}
    {reset && <p className="us-bar__reset">{reset}</p>}
  </div>;
}
