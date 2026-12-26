import { useState } from 'react';
import { feedbackAct, useFeedbackView } from '../../../runtime/feedback';
import { SettingAct, SettingGroup, SettingNote, SettingRow, Switch } from '../controls';
import { hasMemberCard } from '../../memberCard/useMemberCardData';
import type { SettingsPanel, SettingsPanelProps } from '../panels';
import { t } from '../../../i18n';
import { askInsider } from '../../insider/insiderFlow';
import { Seal } from '../../feedback/Seal';
import { markName, pointsLabel, rankName } from '../../feedback/words';

/** Beta 14 E4, Settings: the off switch (hides points, rank, ring, the aura and notes; points keep counting on our side and report status still works), "View ranks", and "Delete my contributor data"
 * (the points, rank and report list, here and on our side; the key and an Insider certificate stay (B5, 17 Nov); kept whole when we cannot be reached). Per profile: the profile of the tab Settings is open in. Nothing in a private window. */
export function ContributorSettings(_props: Partial<SettingsPanelProps>) {
  const view = useFeedbackView('settings'), [confirm, setConfirm] = useState(false), [busy, setBusy] = useState(false), [note, setNote] = useState('');
  if (view.privateOrTor || view.key === 'none') return null;
  const insider = view.insider.insider;   // B5: for an Insider, Delete keeps the key and the certificate, and the words say so
  const del = async () => {
    setBusy(true); setNote('');
    // 14.10: a call that throws is a failed delete (its line, the sheet closed), not a button left busy and a sheet left open
    let ok = false;
    try { ok = !!(await feedbackAct({ type: 'feedback.delete-data' })).ok; } catch { ok = false; } finally { setBusy(false); setConfirm(false); }
    setNote(ok ? t('feedback.settings.deleted') : t('feedback.settings.deleteFailed'));
  };
  // the row says what the badge is now ("Insider, 150 points"), with the rank's seal beside its name as in the profile menu (14.11)
  const name = view.rank ? rankName(view.rank) : view.mark ? markName() : null, value = view.off ? t('usage.off') : <span className="sx-badge">{name && <span className="pf-token" aria-hidden="true"><Seal kind={view.rank ?? 'early'} size={16} /></span>}{name ? `${name}, ${pointsLabel(view.points)}` : pointsLabel(view.points)}</span>;
  return <SettingGroup title={t('feedback.settings.group')} id="contributor-group" fold foldValue={value}>
    <SettingRow id="contributor-show" title={t('feedback.settings.show')} detail={t('feedback.settings.show.detail')}>
      <Switch checked={!view.off} label={t('feedback.settings.show')} onChange={on => void feedbackAct({ type: 'feedback.set-off', off: !on })}/>
    </SettingRow>
    {/* as the profile menu (14.11): Your card pops the card up */}
    {hasMemberCard(view) && <SettingAct id="contributor-card" title={t('memberCard.title')} onPress={() => window.dispatchEvent(new CustomEvent('acira-open-popup', { detail: { kind: 'member-card' } }))} />}
    <SettingRow id="contributor-ranks" title={t('feedback.settings.ranks')} detail={t('feedback.settings.ranks.detail')}>
      <button type="button" className="btn" onClick={() => window.dispatchEvent(new CustomEvent('acira-open-popup', { detail: { kind: 'ranks' } }))}>{t('feedback.link.ranks')}</button>
    </SettingRow>
    <SettingRow id="contributor-delete" title={t('feedback.settings.delete')} detail={view.key === 'unreadable' ? t('feedback.settings.unreadable') : confirm ? t(insider ? 'feedback.settings.delete.confirm.insider' : 'feedback.settings.delete.confirm') : t(insider ? 'feedback.settings.delete.detail.insider' : 'feedback.settings.delete.detail')}>
      {confirm
        ? <span className="rewind-confirm"><button type="button" className="btn" disabled={busy} onClick={() => setConfirm(false)}>{t('ext.dlgCancel')}</button> <button type="button" className="btn danger" disabled={busy} onClick={() => void del()}>{t('feedback.settings.delete.do')}</button></span>
        : <button type="button" className="btn" onClick={() => { setNote(''); setConfirm(true); }}>{t('pwp.deleteEllipsis')}</button>}
    </SettingRow>
    {note && <SettingNote>{note}</SettingNote>}
  </SettingGroup>;
}
/** 22 Dec, as drawn: Profiles places it itself, first of the rows under the people (ProfileManager.tsx). */
const panel: SettingsPanel = { section: 'Profiles', order: 20, placed: true, Component: ContributorSettings };
export default panel;

/** Profiles › Invite someone (as drawn, 22 Dec): the very viewer the profile menu's Invite someone opens (the Insider pop-up on its invites), for an Insider or anyone who can invite. */
export function InviteRow() {
  const view = useFeedbackView('settings');
  if (view.privateOrTor || view.key === 'none' || !(view.insider.insider || view.insider.canInvite)) return null;
  const left = view.insider.invitesOpen && view.insider.invitesLeft !== null ? view.insider.invitesLeft : null;
  return <SettingGroup id="profiles-invite"><SettingAct id="profiles-invite-row" title={t('insider.link.invite')} value={left === null ? undefined : t('insider.invitesLeftShort', { count: left })} onPress={() => void askInsider('invites').then(() => window.dispatchEvent(new CustomEvent('acira-open-popup', { detail: { kind: 'insider' } })))} /></SettingGroup>;
}
