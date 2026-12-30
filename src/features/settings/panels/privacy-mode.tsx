import { useEffect, useId, useRef, useState } from 'react';
import type { SettingsPanel, SettingsPanelProps } from '../panels';
import type { PrivacyKind, Settings } from '../../../runtime/types';
import { wordsOf } from '../../../runtime/privacyMode';
import { SettingGroup, SettingNote, SettingRow, Switch } from '../controls';
import { SiteListEditor } from '../SiteListEditor';
import '../native-core.css';
import '../privacy-mode.css';

import { t, type MessageId } from '../../../i18n';

/** Privacy mode (15.1, desktop/privacy-mode.cjs): personal details in web pages are blurred. The switch belongs to the profile (or to the private window it is used in); which details, the
 *  person's own words and the sites left out are the same for every profile and stay on this computer. */
const KINDS: readonly (readonly [PrivacyKind, MessageId])[] = [['email', 'privacyMode.kind.email'], ['ip', 'privacyMode.kind.ip'], ['phone', 'privacyMode.kind.phone'], ['card', 'privacyMode.kind.card'], ['code', 'privacyMode.kind.code']];
/** On the front of Privacy: the switch and "Turn on while I share my screen". */
export function PrivacyModeSwitch({ state, dispatch }: SettingsPanelProps) {
  const s = state.settings, sharing = Boolean(s.privacyMode && s.privacyState?.sharing);
  return (
    <SettingGroup title={t('privacyMode.name')} id="privacy-mode-group">
      <SettingRow id="privacy-mode" title={t('privacyMode.name')} say={sharing ? t('privacyMode.sharingNow') : t('privacyMode.detail')}>
        <Switch label={t('privacyMode.name')} checked={Boolean(s.privacyMode)} onChange={() => dispatch({ type: 'privacy.mode' })} />
      </SettingRow>
      <SettingRow id="privacy-mode-sharing" title={t('privacyMode.whileSharing')} say={t('privacyMode.whileSharingDetail')}>
        <Switch label={t('privacyMode.whileSharing')} checked={s.privacyOptions?.whileSharing !== false} onChange={(whileSharing) => dispatch({ type: 'settings.update', patch: { privacyOptions: { ...s.privacyOptions, whileSharing } } })} />
      </SettingRow>
    </SettingGroup>
  );
}

/** Behind it: what is blurred, the person's own words, the sites left out and what is always shown. */
export function PrivacyModeDetails({ state, dispatch }: SettingsPanelProps) {
  const options = state.settings.privacyOptions, kept = state.settings.privacyState?.kept ?? 0;
  const save = (patch: NonNullable<Settings['privacyOptions']>) => dispatch({ type: 'settings.update', patch: { privacyOptions: { ...options, ...patch } } });
  return (
    <SettingGroup title={t('privacyMode.what')} id="privacy-mode-details" fold>
      {KINDS.map(([kind, title]) => (
        <SettingRow key={kind} id={`privacy-mode-${kind}`} title={t(title)}>
          <Switch label={t(title)} checked={options?.kinds?.[kind] !== false} onChange={(on) => save({ kinds: { ...options?.kinds, [kind]: on } })} />
        </SettingRow>
      ))}
      <SettingRow id="privacy-mode-words" title={t('privacyMode.words')} detail={t('privacyMode.wordsDetail')} stacked>
        <Words words={options?.words ?? []} covered={Boolean(state.settings.privacyMode)} onChange={(words) => save({ words })} />
      </SettingRow>
      <SettingRow id="privacy-mode-sites" title={t('privacyMode.sites')} detail={t('privacyMode.sitesDetail')} stacked>
        <SiteListEditor sites={options?.sites ?? []} label={t('privacyMode.sites')} onChange={(sites) => save({ sites })} />
      </SettingRow>
      {kept > 0 && (
        <SettingRow id="privacy-mode-kept" title={t('privacyMode.kept')} detail={t('privacyMode.keptCount', { count: kept })}>
          <button type="button" className="st-button" onClick={() => dispatch({ type: 'privacy.clear' })}>{t('privacyMode.keptClear')}</button>
        </SettingRow>
      )}
      <SettingNote>{t('privacyMode.limits')}</SettingNote>
    </SettingGroup>
  );
}

/** The person's words, saved when they stop typing or leave the field. While Privacy mode is on they are blurred here too, except in the field itself. */
function Words({ words, covered, onChange }: { words: string[]; covered: boolean; onChange: (next: string[]) => void }) {
  const saved = words.join('\n'), [text, setText] = useState(saved), typing = useRef(false), timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined), latest = useRef(onChange), field = useId();
  latest.current = onChange;
  useEffect(() => { if (!typing.current) setText(saved); }, [saved]);
  const pending = useRef<string | null>(null);
  const commit = () => { clearTimeout(timer.current); if (pending.current === null) return; const next = wordsOf(pending.current); pending.current = null; if (next.join('\n') !== saved) latest.current(next); };
  const last = useRef(commit); last.current = commit;
  useEffect(() => () => last.current(), []);
  return (
    <textarea id={field} className="st-textarea privacy-words" data-covered={covered || undefined} aria-label={t('privacyMode.words')} rows={4} spellCheck={false} autoCapitalize="off" autoCorrect="off" value={text}
      onFocus={() => { typing.current = true; }} onBlur={() => { typing.current = false; commit(); setText(wordsOf(text).join('\n')); }}
      onChange={(event) => { setText(event.target.value); pending.current = event.target.value; clearTimeout(timer.current); timer.current = setTimeout(() => last.current(), 600); }} />
  );
}

function PrivacyMode(props: SettingsPanelProps) { return <><PrivacyModeSwitch {...props} /><PrivacyModeDetails {...props} /></>; }

const panel: SettingsPanel = { section: 'Privacy', order: 15, placed: true, Component: PrivacyMode };
export default panel;
