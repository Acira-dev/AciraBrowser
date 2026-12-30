import {useEffect,useRef,useState} from 'react';
import {createPortal} from 'react-dom';
import {accountAct,accountCall,peekAccountView,reloadAccount,useAccountView,type ComputerRow,type SecurityState} from '../../../runtime/account';
import {t} from '../../../i18n';
import {syncAct,useSyncView,type SyncBody} from '../../../runtime/sync';
import {setTabViewerSwitch,useTabViewerSwitch} from '../../../runtime/otherTabs';
import {AccountPage} from '../../account/AccountPage';
import {AccountSheet} from '../../account/AccountSheet';
import {SignInSheet} from '../../account/SignInSheet';
import {signInResumes} from '../../account/signInFlow';
import {FirstSyncSheet} from '../../account/FirstSyncSheet';
import {IdentityChoiceSheet} from '../../account/IdentityChoiceSheet';
import {isIdentityChoiceNeeded} from '../../account/identityChoiceFlow';
import {usePassAway} from '../../account/passAway';
import {isFirstChoicePending} from '../../account/firstSyncFlow';
import {errorLine,noteAfter,shouldReopenCode,shouldReopenSecond,type NextSheet,type SheetData,type SheetKind} from '../../account/accountFlow';
import {useFeedbackView} from '../../../runtime/feedback';
import {markName,pointsLabel,rankName} from '../../feedback/words';
import {Face} from '../../accounts/ProfileFront';
import {Seal} from '../../feedback/Seal';
import {MemberCard} from '../../memberCard/MemberCard';
import {useMemberCardData} from '../../memberCard/useMemberCardData';
import {AgentPlanCard} from '../AgentPlanCard';
import {openSettings} from '../../../ui/settingsView';
import type {SettingsPanel,SettingsPanelProps} from '../panels';

/** Settings › Account (optional accounts; for Insiders in Beta 14.10 and 14.11, for everybody from Beta 15). The page and its sheets live in src/features/account; main's answers come through src/runtime/account.ts.
 *  When the account is not offered (`view.available` false) this draws nothing, and the Account row is not in the Settings list (BrowserSettings) or in its search.
 *  A create that waits for its mailed code (`view.pending` 'code') opens the code sheet again when this page is opened; closing it leaves a row on the page that opens it. A sign-in that waits for its authenticator code (`pending` 'second', round 4) does the same.
 *  Round 4: while main offers them (`view.computers`, `view.security`), the page asks for the account's sessions and its security state when someone is signed in, and again after a sheet or an ended session changes them. */
function AccountSettings({ state, dispatch }: SettingsPanelProps) {
  // The profile this page is opened for: the window's active one. Every call a sheet makes carries the id it was OPENED with, so a window that moves to another profile mid-flow is refused by main.
  const profileId = state.activeBrowserProfileId;
  const view = useAccountView('settings', profileId);
  // Sync (the Sync group of this page): asked about only while someone is signed in; while the engine says `available: false` (no account service in this build, or a test profile without its switch) nothing of it is drawn. Each message carries the page's profile id.
  const sync = useSyncView(view.signedIn, profileId);
  const sendSync = (body: SyncBody) => { void syncAct({ ...body, profileId }); };
  // Round 4 (S2): the tab viewer's own switch for the tabs on the person's other computers: this computer's choice, on by default, per profile.
  const tabViewerOn = useTabViewerSwitch(profileId);
  // The sheet on show, with the address it is about (not secret; never a password or a code).
  const [sheet, setSheet] = useState<{ kind: SheetKind; email?: string; profileId: string; data?: SheetData } | null>(() => shouldReopenCode(peekAccountView(), false, false) ? { kind: 'code', profileId } : shouldReopenSecond(peekAccountView(), false, false) ? { kind: 'second-step', profileId } : null);
  const [computers, setComputers] = useState<ComputerRow[] | null | 'error'>(null), [security, setSecurity] = useState<SecurityState | null>(null);
  const asked = useRef(0);
  const wants = view.available && view.signedIn;
  /** The account's sessions and its security state, asked for again (a sheet changed them, a session ended). An answer for a profile the page has left is dropped. */
  const reloadExtras = () => {
    const round = ++asked.current;
    if (view.computers) void accountCall({ type: 'account.computers', profileId }).then(result => { if (round === asked.current) setComputers(result.ok && result.computers ? result.computers : 'error'); }).catch(() => { if (round === asked.current) setComputers('error'); });
    if (view.security) void accountCall({ type: 'account.security', profileId }).then(result => { if (round === asked.current && result.ok && result.security) setSecurity(result.security); }).catch(() => {});
  };
  useEffect(() => { if (wants) reloadExtras(); else { asked.current++; setComputers(null); setSecurity(null); } }, [wants, view.computers, view.security, view.email, profileId]);
  const [note, setNote] = useState(''), dismissed = useRef(false);
  useEffect(() => {
    if (view.pending !== 'code') dismissed.current = false;
    else if (shouldReopenCode(view, sheet !== null, dismissed.current)) setSheet({ kind: 'code', profileId });
    else if (shouldReopenSecond(view, sheet !== null, dismissed.current)) setSheet({ kind: 'second-step', profileId });
  }, [view.pending, view.available, view.signedIn]);
  const openedFor = useRef(profileId);
  useEffect(() => { if (openedFor.current === profileId) return; openedFor.current = profileId; setSheet(null); setNote(''); setComputers(null); setSecurity(null); }, [profileId]); // the window moved to another profile: a sheet that was open is closed, nothing typed in it is kept
  usePassAway(view, profileId, setNote);
  const standing = useFeedbackView('settings'), profile = state.browserProfiles.find(item => item.id === profileId);
  // as drawn: the Insider card peeks out above the account's box, top right; pressing it pops the card up (the profile menu's Your card)
  const card = useMemberCardData(state, profileId);
  if (!view.available && !view.signIn) return null;
  const close = () => { if (sheet?.kind === 'code' || sheet?.kind === 'second-step') dismissed.current = true; setSheet(null); };
  const endComputer = (id: string) => { void accountAct({ type: 'account.computer-end', profileId, id }).then(result => { setNote(result.ok ? t('account.computers.endedNote') : errorLine('sign-out', result.error)); reloadExtras(); }).catch(() => {}); };
  const next = (following: NextSheet) => setSheet({ kind: following.kind, email: following.email, profileId: sheet?.profileId ?? profileId, data: following.data });
  // The box in front: the person, and what they have here (points and rank), from the local copies.
  const has = !standing.privateOrTor && !standing.off && standing.key !== 'none';
  const person = profile && { face: <Face profile={profile} size={72} />, name: profile.name, points: has ? pointsLabel(standing.points) : undefined, rank: has ? (standing.rank ? rankName(standing.rank) : standing.mark ? markName() : undefined) : undefined,
    /* the rank's seal beside its name, as the profile menu has it (14.11) */ seal: has && (standing.rank || standing.mark) ? <Seal kind={standing.rank ?? 'early'} size={16} /> : undefined };
  return <>
    <AccountPage plan={<AgentPlanCard profileId={profileId} id="account-agent-plan" browserEmail={view.signedIn ? view.email : null} open={() => openSettings(state, dispatch, { section: 'Plans' })} />} peek={view.signedIn && card ? <button type="button" className="sx-card-peek" aria-label={t('memberCard.title')} title={t('memberCard.title')} onClick={() => window.dispatchEvent(new CustomEvent('acira-open-popup', { detail: { kind: 'member-card' } }))}><MemberCard rank={card.rank} name={card.name} since={card.since} number={card.number} width={128} className="sx-card-peek__card" /></button> : undefined} person={person} view={view} note={note} sync={{ view: sync.view, busy: sync.busy, send: sendSync, tabViewer: { on: tabViewerOn, set: on => setTabViewerSwitch(profileId, on) } }} computers={computers} endComputer={endComputer} security={security} open={kind => { setNote(''); dismissed.current = false; setSheet({ kind, profileId, ...(kind === 'forgot-start' && (view.unfinished || view.passwordless) ? { email: view.unfinished?.email ?? view.email ?? undefined } : {}), ...(kind === 'sign-in' && (view.agent || view.keyless) ? { email: view.agent?.email ?? view.email ?? undefined } : kind === 'change-password' ? { email: view.email ?? undefined } : {}) }); }} />
    {(sheet?.kind === 'sign-in' || (!sheet && signInResumes(view))) && typeof document !== 'undefined' && createPortal(<SignInSheet profileId={sheet?.profileId ?? profileId} view={view} email={sheet?.email} nameOf={id => state.browserProfiles.find(item => item.id === id)?.name ?? ''} onClose={close} onDone={result => { close(); reloadAccount(); reloadExtras(); if (result.view?.available && !result.view.keyless) sendSync({ type: 'sync.set-on', on: true }); }} onForgot={email => setSheet({ kind: 'forgot-start', email, profileId })} onSecond={() => setSheet({ kind: 'second-step', profileId })} onKeyMissing={email => setSheet({ kind: 'key-missing', email, profileId })} onOpenProfile={id => dispatch({ type: 'browser.profile.select', id })} onAgain={() => setSheet({ kind: 'sign-in', profileId })} />, appHost())}
    {sheet && sheet.kind !== 'sign-in' && typeof document !== 'undefined' && createPortal(
      <AccountSheet key={sheet.kind} kind={sheet.kind} profileId={sheet.profileId} email={sheet.email ?? (sheet.kind === 'code' || sheet.kind === 'second-step' ? view.email ?? '' : '')} data={sheet.data} passLeaves={view.passLeaves} passwordless={view.passwordless === true} busy={view.busy} signedIn={view.signedIn} onClose={close} onNext={next}
        onDone={(kind, result, added) => { const line = noteAfter(kind, result, added); if (line) setNote(line); reloadAccount(); reloadExtras(); }} />,
      appHost())}
    {/* The first sync: while the switch is on but the first choice is not made, the sheet is shown (it ends with "Start syncing" or "Not now"; both change the view, which closes it). Nothing is sent before then. */}
    {view.signedIn && isFirstChoicePending(sync.view) && typeof document !== 'undefined' && createPortal(<FirstSyncSheet view={sync.view} profileId={profileId} />, appHost())}
    {/* Round 4: the one-time identity choice (points, rank and card): shown exactly while the engine says this computer and the account each have their own; there is no way out without choosing. Never drawn while sync is off. */}
    {view.signedIn && isIdentityChoiceNeeded(sync.view) && typeof document !== 'undefined' && createPortal(<IdentityChoiceSheet view={sync.view} profileId={profileId} />, appHost())}
  </>;
}
/** The sheets are drawn inside the app's own root, not on document.body: the colour tokens of the finish (sheet, text, accent, toggle) are set on that root, so a sheet on the body had none and showed a white card on a dark window. */
const appHost = (): HTMLElement => document.querySelector<HTMLElement>('.app') ?? document.body;
const panel: SettingsPanel = { section: 'Account', order: 10, Component: AccountSettings };
export default panel;
