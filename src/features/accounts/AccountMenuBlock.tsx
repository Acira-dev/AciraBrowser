// The Acira account in the browser's two menus: the first block of the profile menu and the first row of the main menu, whether the agent is on or off. Both are there from the first frame: the popup page keeps the account view
// loaded (AccountMenuWarm), and before main has ever answered the way in is what is drawn, so nothing moves when the answer comes.
import type { ReactNode } from "react";
import type { BrowserAction, BrowserProfile, BrowserSnapshot } from "../../runtime/types";
import { accountAct, accountKnown, useAccountView, type AccountView } from "../../runtime/account";
import { useFeedbackView } from "../../runtime/feedback";
import { Check } from "../../components/AppIcons";
import { AciraGlyph } from "../../components/AciraGlyphs";
import { useT } from "../../i18n";
import { openSettings } from "../../ui/settingsView";
import { profileFiltersBlocked } from "../transfer/entryPoints";
import { ProfileAvatar } from "./profileModel";
import { signInBlocked } from "./accountLine";
import { Key } from "../agent-ui/Parts";

type Common = { state: BrowserSnapshot; dispatch: (action: BrowserAction) => void; close: () => void };

/** Keeps the views the two menus are drawn from loaded, in the popup page (so a menu opens with them) and in the window's own page (so it opens at their height, ui/popup.ts). Both are read from this computer. A private or Tor window asks nothing. */
export function AccountMenuWarm({ state }: { state: BrowserSnapshot }) {
  const profileId = state.activeBrowserProfileId, quiet = !profileId || profileFiltersBlocked(state);
  useAccountView(quiet ? null : "menus", profileId);
  useFeedbackView(quiet ? null : "menus");
  return null;
}
/** Nothing about accounts exists in this build (main has answered, and offers no way in). */
const absent = (view: AccountView, profileId: string) => accountKnown(profileId) && !view.signIn && !view.signedIn;

/** The top of the profile menu: this window's profile with its picture, and (while nobody is signed in) the way in, as a key. A private window says why it has none. */
export function AccountMenuBlock({ state, dispatch, close, view, profile, privateWindow, keyboard, standing }: Common & { view: AccountView; profile?: BrowserProfile; privateWindow: boolean; keyboard: boolean; standing: ReactNode }) {
  const t = useT(), profileId = state.activeBrowserProfileId, agent = !view.signedIn && view.agent, blocked = signInBlocked(view, privateWindow), way = !view.signedIn && (privateWindow || !absent(view, profileId));
  const signIn = () => { if (blocked) return; openSettings(state, dispatch, { section: "Profiles", intent: "sign-in" }); close(); };
  if (privateWindow || !profile) return (
    <>
      <button type="button" role="menuitem" className="acira-menu-row acira-menu-row-identity" data-account-sign-in aria-disabled={blocked ? true : undefined} title={blocked ?? undefined} onClick={signIn}>
        <span className="acira-menu-title">{t("profiles.account.menuSignIn")}<span className="acira-menu-sub">{privateWindow ? t("profiles.account.why.privateShort") : blocked ?? t("profiles.account.inviteShort")}</span></span>
      </button>
      <hr className="acira-menu-sep" />
    </>
  );
  return (
    <>
      <button type="button" role="menuitemradio" aria-checked="true" data-initial-focus={keyboard ? "true" : undefined} className="acira-menu-row pf-me" title={view.signedIn ? view.email ?? undefined : undefined}
        /* build 36 (the founder: pressing your own profile here did nothing visible): it opens your own page, as the row at the top of Settings does: Account when one is
           offered, otherwise Profiles with your card open (the contributor badge: Insider or Early Member, the points) */
        onClick={() => { openSettings(state, dispatch, view.available || view.signIn === true ? { section: "Account" } : { section: "Profiles", setting: "contributor-show" }); close(); }}>
        <ProfileAvatar profileId={profile.id} className="acira-menu-avatar pf-me__face" name={profile.name} color={profile.color} avatar={profile.avatar} picture={profile.picture} size={20} />
        <span className="acira-menu-title">{profile.name}<span className="acira-menu-sub">{view.signedIn ? view.email : agent ? `${agent.email} · ${t("profiles.account.agentOnly")}` : t("profiles.account.localOnly")}</span></span>
        <span className="pf-trail">{standing}<Check className="acira-menu-check" size={16} /></span>
      </button>
      {way && <Key kind="main" role="menuitem" className="pf-key" data-account-sign-in="" aria-disabled={blocked ? true : undefined} aria-description={blocked ?? t("profiles.account.invite")} title={blocked ?? undefined} onClick={signIn}>{t("profiles.account.signIn")}</Key>}
    </>
  );
}
/** Sign out, after the profiles: only where someone is signed in (to the account, or to Acira's AI only). */
export function AccountMenuSignOut({ state, dispatch, close, view }: Common & { view: AccountView }) {
  const t = useT(), profileId = state.activeBrowserProfileId;
  if (absent(view, profileId) || !(view.signedIn || view.agent)) return null;
  return (
    <button type="button" role="menuitem" className="acira-menu-row" data-account-sign-out onClick={() => { if (view.passLeaves) openSettings(state, dispatch, { section: "Profiles", intent: "sign-out" }); else void accountAct({ type: "account.sign-out", profileId }); close(); }}>
      <span className="acira-menu-title">{t("account.signOut")}</span>
    </button>
  );
}

/** The main menu's first row: "Sign in to Acira…", or the signed-in address; both open the account's place, Settings › Profiles. */
export function AccountMenuRow({ state, dispatch, close }: Common) {
  const t = useT(), hidden = profileFiltersBlocked(state), profileId = state.activeBrowserProfileId;
  const view = useAccountView(hidden ? null : "main-menu", profileId);
  if (hidden || absent(view, profileId)) return null;
  return (
    <>
      <button type="button" className="menu-row" data-account-row onClick={() => { openSettings(state, dispatch, { section: "Profiles", ...(view.signedIn ? {} : { intent: "sign-in" as const }) }); close(); }}>
        <AciraGlyph name="account" size={16} /><span>{view.signedIn ? view.email : t("profiles.account.menuSignInOpen")}</span>
      </button>
      <hr />
    </>
  );
}
