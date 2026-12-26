import { createContext, useContext, useId, type MouseEvent, type ReactNode, type Ref } from 'react';
import { ChevronDown, ChevronRight } from '../../components/AppIcons';
import {SettingInfo} from '../../components/SettingInfo';
import { t, translateText, type MessageId } from '../../i18n';
import { macKeys } from '../../i18n/platform';
import { isMac } from '../../ui/platform';
import { PlaceContext, usePlace } from './look/Look';

/** Acira Settings controls. No native <select> or switch chrome. Styles live in settings.css. */

export function Switch({ checked, onChange, label, disabled, id }: { checked: boolean; onChange: (next: boolean) => void; label: string; disabled?: boolean; id?: string }) {
  return (
    <button id={id} type="button" role="switch" className="st-switch" aria-label={label} aria-checked={checked} disabled={disabled} onClick={() => onChange(!checked)}>
      <span className="st-switch__knob" aria-hidden="true" />
    </button>
  );
}

/** The choice menu lives in components/ChoiceSelect.tsx: every box with a list in the browser uses it now, not only Settings. */
export { Select, type SelectOption } from '../../components/ChoiceSelect';

/** One setting: title + detail on the left, control on the right. `id` is the registry anchor. On the front of a page (look/Look.tsx) its long explanation waits behind the small i; `say` is what must be read
 *  there anyway (why it is off, what it is doing now). Everywhere else every word is there, as always. */
/** 22 Dec, as drawn: inside a page's box a few rows go by a shorter name (Protection's switches); the full one is still read out and found by search. */
const SHORT: Record<string, MessageId> = { 'block-ads-trackers': 'settings.adsTrackersGroup', 'anti-cname': 'protection.short.hidden', 'anti-redirects': 'protection.short.redirects', 'anti-params': 'protection.short.params', 'anti-amp': 'protection.short.amp', 'page-warnings': 'protection.short.scam', 'phishing-lists': 'protection.short.phishing' };
/** The fold a row stands in: a row never repeats its fold's title (review, N17): that title is read out with the row, and its own line is what is shown. */
const FoldTitle = createContext<string | null>(null);
/** H20 / H38 (review): a row with one switch toggles from anywhere on it, its words too, not only from the 28 x 16 switch (the co-founder's size stays). ONE handler for every row of
 *  Settings (the page root delegates to it), so rows built by hand (the Sidebar page's rows with a Select or move keys beside the switch, Privacy's Clear-on-exit group) get it
 *  too. A press on anything else that can be pressed (a link in the words, a Select, a move key) is that thing's own; a row with two switches or none does nothing; the switch
 *  keeps its own keyboard focus, name and Space. */
export function pressRowSwitch(event: MouseEvent<HTMLElement>) {
  const target = event.target as Element, row = target.closest('.st-row');
  if (!row || !event.currentTarget.contains(row)) return;
  if (target.closest('button, a, input, select, textarea, label, summary, [role="switch"], [role="button"], [role="link"], [role="radio"], [contenteditable="true"]')) return;
  const switches = row.querySelectorAll(':scope > .st-control [role="switch"]');
  const only = switches.length === 1 ? switches[0] : null;
  if (only instanceof HTMLButtonElement && !only.disabled && !only.closest('fieldset:disabled') && !window.getSelection()?.toString()) only.click();
}
export function SettingRow({ id, title: full, detail, say, info, children, stacked }: { id?: string; title: string; detail?: string; say?: string; info?: string; children?: ReactNode; stacked?: boolean }) {
  const place = usePlace(), short = id && place === 'hero' ? SHORT[id] : undefined, title = short ? t(short) : full, fold = useContext(FoldTitle), same = fold !== null && fold.trim() === title.trim();
  const mac = isMac(), front = place === 'front' || place === 'hero', keys = (text: string) => (mac ? macKeys(text) : text), below = front ? say : say ? [detail, say].filter(Boolean).join(' ') : detail, aside = info ?? (front ? detail : undefined);
  return (
    /* 22 Dec, as drawn: no (i) on any row; in front the long words are read out with the row and shown while the pointer rests on it */
    <div className="st-row" data-setting={id} data-stacked={stacked || undefined} aria-description={aside ? keys(aside) : undefined} title={aside ? keys(aside) : undefined}>
      <div className="st-copy">
        {same && below ? <><span className="st-title st-title--said">{keys(title)}</span><span className="st-title st-title--line">{keys(below)}</span></> : <span className="st-title">{keys(title)}</span>}
        {below && !same && <p>{keys(below)}</p>}
      </div>
      {children && <div className="st-control">{children}</div>}
    </div>
  );
}

/** A row that is one press as a whole: it opens something, or does the one thing it names. `value` is what it stands at now; `more` draws the arrow (it leads on). */
export function SettingAct({ id, title, value, detail, danger, more = true, disabled, label, onPress }: { id?: string; title: string; value?: ReactNode; detail?: string; danger?: boolean; more?: boolean; disabled?: boolean; /** The name read out, when the title alone does not say what it does. */ label?: string; onPress: () => void }) {
  return (
    <button type="button" className="st-row sx-press" data-setting={id} data-danger={danger || undefined} disabled={disabled} aria-label={label} aria-description={detail} title={detail} onClick={onPress}>
      <span className="st-copy"><span className="st-title">{title}</span></span>
      {value && <span className="sx-value">{value}</span>}
      {more && <span className="sx-more" aria-hidden="true"><ChevronRight size={15} className="sx-more__arrow" /></span>}
    </button>
  );
}

export function SettingGroup({ title, children, id, bodyRef, fold: folded, foldDetail, foldValue, about }: { title?: string; /** What a note under the card used to say: read out with the card, not shown (22 Dec, as drawn). */ about?: string; children: ReactNode; id?: string; /** The rows' container, for list motion (useFlip). */ bodyRef?: Ref<HTMLDivElement>; /** A rarely used group: its title is a row that opens it, closed until then (needs a title). Search and links still open it. */ fold?: boolean; /** One line under a folded group's title. */ foldDetail?: string; /** What it stands at now, at the end of its row. */ foldValue?: ReactNode }) {
  const heading = useId(), place = usePlace(), fold = folded ?? place === 'behind';
  if (fold && title) {
    return (
      <section className="st-group st-fold" data-group={id} data-setting={id} data-form-item>
        {/* Its ::details-content height transition already moves everything
            below it. The generic disclosure spring would move those rows a
            second time and sweep them through this section's text. */}
        <details className="st-fold-details" data-no-disclosure-motion aria-description={about}>
          <summary>
            <span className="st-fold-copy">
              <h2 id={heading} className="st-group__title">{title}</h2>
              {foldDetail && <p className="st-fold-detail">{foldDetail}</p>}
            </span>
            {foldValue && <span className="sx-value">{foldValue}</span>}
            <span className="st-fold-chevron" aria-hidden="true"><ChevronDown size={15} /></span>
          </summary>
          <div className="st-group-body" ref={bodyRef}><PlaceContext.Provider value={null}><FoldTitle.Provider value={title}>{children}</FoldTitle.Provider></PlaceContext.Provider></div>
        </details>
      </section>
    );
  }
  return (
    <section className="st-group" aria-labelledby={title ? heading : undefined} aria-description={about} data-group={id} data-setting={id} data-form-item>
      {title && <h2 id={heading} className="st-group__title">{title}</h2>}
      {/* a card standing among the folds (no title of its own) reads like the front: its rows' long words are read out, not shown (22 Dec, as drawn) */}
      <div className="st-group-body" ref={bodyRef}>{place === 'behind' ? <PlaceContext.Provider value="front">{children}</PlaceContext.Provider> : children}</div>
    </section>
  );
}

export function SettingNote({ children }: { children: ReactNode }) {
  return <p className="st-note" data-form-item>{children}</p>;
}

/** Opens a registry setting wherever it lives (BrowserSettings provides it: the same jump Settings search uses). */
export const SettingsNavContext = createContext<(settingId: string) => void>(() => {});
/** Beta 14.4: the page a registered setting lives on, from the registry (BrowserSettings provides it), so an "Also in" line always names the setting's own home. */
export const SettingsHomeContext = createContext<(settingId: string) => string | undefined>(() => undefined);

/** A setting people look for in two places (R3-74): its home is `section`; this row, in the other place, names it and opens it. */
export function SettingCrossLink({ to, section, title, detail, id, value }: { to: string; section: string; title: string; /** Why the setting is not available here (settings/layoutAvailability.ts), in place of "Also in {section}". */ detail?: string; /** The row's own anchor when the same link stands twice on a page. */ id?: string ; /** What it stands at, in place of the page it leads to (22 Dec, as drawn: Interface size 100%). */ value?: ReactNode}) {
  const go = useContext(SettingsNavContext), home = useContext(SettingsHomeContext)(to) ?? section, place = translateText(home);
  // On the way to somewhere else the whole row is the press, with the page it leads to at its end; a row that also says why something is off keeps its words and its button.
  if (!detail) return <SettingAct id={id ?? `also-${to}`} title={title} value={value ?? (place === title ? undefined : place)} label={`${t('app.open')}: ${title}`} detail={t('settings.alsoIn', { section: place })} onPress={() => go(to)} />;
  return (
    <SettingRow id={id ?? `also-${to}`} title={title} detail={detail}>
      <button type="button" className="st-button" aria-label={`${t('app.open')}: ${title}`} onClick={() => go(to)}>{t('app.open')}</button>
    </SettingRow>
  );
}
