// SPDX-License-Identifier: AGPL-3.0-only
/* LIMUI1: the card that opens from the limits ring (UsageRing): ONE frosted, opaque floating card with two labelled rows, "Acira credits" (used of the total, what is left, the reset day) and "<AI> limit" (every
 * window we can read, each with its own reset time; or "Not reported by <AI>"), and one link to the full view. It is the browser's own menu material (`acira-panel`, painted by the host's float tokens), drawn in
 * the top layer (a portal) and placed from the chip, so no card or sheet can clip it. A model on this computer has no AI row at all. Nothing here is invented: no reading, no number. */
import { forwardRef, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { useT } from '../../i18n';
import { creditsLines, getFullViewOpener, staleText, type CreditsArc, type LimitsModel } from './usage';
import { UsageBar } from './UsageBar';
import './usage.css';

type Say = (id: never, params?: Record<string, string | number>) => string;

function CreditsRow({ credits, t, id }: { credits: CreditsArc; t: Say; id: string }) {
  const lines = creditsLines(t, credits.data);
  const percent = Math.round(credits.fraction * 100);
  return (
    <section className="us-card__sec" data-kind="credits" data-tone={credits.tone} aria-labelledby={`${id}-credits`}>
      <h3 className="us-card__title" id={`${id}-credits`}>{t('ulim.card.credits' as never)}</h3>
      <div className="us-bar" data-tone={credits.tone}>
        <div className="us-bar__head"><span className="us-bar__label">{lines.used}</span></div>
        <span className="us-bar__track" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} aria-valuetext={`${lines.used} · ${lines.left}`} aria-label={t('ulim.card.credits' as never)}><span className="us-bar__fill" style={{ inlineSize: `${percent}%` }} /></span>
        <p className="us-bar__reset">{lines.left}</p>
        {lines.held && <p className="us-bar__reset" data-held="">{lines.held}</p>}
        {credits.reached && <p className="us-card__reached">{t('ulim.limitReached' as never)}</p>}
      </div>
    </section>
  );
}

export interface LimitsCardProps {
  model: LimitsModel;
  /** The AI as the person knows it ("Claude", "ChatGPT"); without one the row says "AI limit". */
  aiName?: string;
  id: string;
  style?: CSSProperties;
  onPointerEnter?: () => void;
  onPointerLeave?: () => void;
  onKeyDown?: (e: ReactKeyboardEvent) => void;
  /** Called after the link was used (the card closes). */
  onLink?: () => void;
  now?: number;
}

export const LimitsCard = forwardRef<HTMLDivElement, LimitsCardProps>(function LimitsCard({ model, aiName, id, style, onPointerEnter, onPointerLeave, onKeyDown, onLink, now }, ref) {
  const t = useT() as unknown as Say;
  const open = getFullViewOpener();
  const ai = model.ai;
  const aiId = `${id}-ai`;
  return (
    <div ref={ref} id={id} className="acira-panel ap-frost us-card" role="dialog" aria-label={t('ulim.card.label' as never)} tabIndex={-1} style={style} data-testid="limits-card" onPointerEnter={onPointerEnter} onPointerLeave={onPointerLeave} onKeyDown={onKeyDown}>
      {model.credits && <CreditsRow credits={model.credits} t={t} id={id} />}
      {model.credits && ai.state !== 'none' && <div className="acira-menu-sep" role="separator" />}
      {ai.state !== 'none' && (
        <section className="us-card__sec" data-kind="ai" data-tone={ai.tone ?? 'quiet'} data-state={ai.state} aria-labelledby={aiId}>
          <h3 className="us-card__title" id={aiId}>{aiName ? t('ulim.card.ai' as never, { name: aiName }) : t('ulim.card.aiGeneric' as never)}</h3>
          {ai.state === 'reported' && ai.view ? (
            <div className="us-card__windows" data-stale={ai.stale ? '' : undefined}>
              {ai.windows.slice(0, 3).map(w => <UsageBar key={w.id} w={w} t={t} now={now} arcTones />)}
              {ai.reached && <p className="us-card__reached">{t('ulim.limitReached' as never)}</p>}
              {staleText(t, ai.view, now) && <p className="us-bar__reset">{staleText(t, ai.view, now)}</p>}
            </div>
          ) : (
            <p className="us-card__none">{ai.near ? t('ulim.card.aiNear' as never) : aiName ? t('ulim.card.aiNone' as never, { name: aiName }) : t('ulim.card.aiNoneGeneric' as never)}</p>
          )}
        </section>
      )}
      {open && <><div className="acira-menu-sep" role="separator" /><button type="button" className="us-card__link" data-us-link="" onClick={() => { onLink?.(); open(); }}>{t('ulim.card.full' as never)}</button></>}
    </div>
  );
});
