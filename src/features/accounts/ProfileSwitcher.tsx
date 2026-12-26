import type { BrowserAction, BrowserSnapshot } from "../../runtime/types";
import { runtime } from "../../runtime/client";
import { Check, ExternalLink, Plus, PrivateWindow, Users } from "../../components/AppIcons";
import { WorkspaceGlyph, workspaceIcon } from "../../components/WorkspaceGlyph";
import { MAX_WORKSPACES, profilesAsSpaces, windowWorkspaces } from "../../runtime/workspaces";
import { openWorkspacePopupFromPopup } from "../../ui/workspaceTarget";
import { shownColor, shownName, workspaceKey } from "../workspaces/WorkspaceSwitcher";
import "../../styles/workspaces.css";
import { formatShortcut } from "../../ui/platform";
import { OpenProfilesControl, ProfileAvatar } from "./profileModel";
import { useT } from "../../i18n";
import { useRef, useState } from "react";
import { useRevealOpenRow } from "../workspaces/revealOpenRow";
import { ContributorBlock, MyReports } from "../feedback/ContributorBlock";
import { useFeedbackView } from "../../runtime/feedback";
import { openSettings } from "../../ui/settingsView";
import { AccountMenuBlock, AccountMenuSignOut } from "./AccountMenuBlock";
import { useAccountView } from "../../runtime/account";
import { ProfileStanding } from "./ProfileStanding";
import "./profile-switcher.css";

/* Row glyphs come from the shared 16px icon family (the same private-window mark as the main menu). */
const PrivateGlyph=()=><PrivateWindow className="acira-menu-icon" size={16}/>;
const ManageGlyph=()=><Users className="acira-menu-icon" size={16}/>;

/** The profile panel, built from A's round 9 panel classes (src/styles/panels.css): identity rows (avatar or photo,
 * name, where it opens), the current one marked only by its trailing accent check; one fade-ended divider; then New
 * private window and Manage profiles. Every row has its three children: icon column, title, trailing item. R4-48 (D1): the
 * profile's Workspaces follow its identity, with one line on what they are, because with one workspace there is no switcher
 * anywhere else: the open one checked with its key, then New workspace…. */
export function ProfileSwitcher({
  state,
  profileId,
  dispatch,
  close,
  onOpen,
  keyboard = false,
}: {
  state: BrowserSnapshot;
  profileId: string;
  dispatch: (action: BrowserAction) => void;
  close: () => void;
  /** Opens another popup (View ranks). */
  onOpen?: (kind: string, id?: string) => void;
  /** Opened from the keyboard: the current profile is the first focused row (the popup moves focus to [data-initial-focus]); a mouse open moves none (co-founder B2, 17 Nov). */
  keyboard?: boolean;
}) {
  const t = useT();
  // Beta 14 E4: "Your reports" replaces the panel's content in place, with a way back (like a submenu).
  const [reports, setReports] = useState(false), root = useRef<HTMLDivElement>(null);
  // Open profiles, once shown, stays while this menu is open: with one profile, choosing In separate windows removed it under the pointer before the menu closed (try 34).
  const openShown = useRef(false);
  if (state.browserProfiles.filter((profile) => !profile.private).length >= 2 || profilesAsSpaces(state)) openShown.current = true;
  useRevealOpenRow(root, "[data-profile-workspace][aria-checked=true]");
  // What the contributor block's chip shows for this window's profile (the block loads the view; this only reads it). Null when the block draws no chip;
  // main always names a key for an ordinary window, so "none" there means no answer yet.
  const contribution = useFeedbackView(null);
  const inBlock = contribution.privateOrTor || contribution.off ? null : contribution.key === "none" ? "wait" : contribution.points;
  const profiles = state.browserProfiles.filter((profile) => !profile.private);
  const privateHere = state.browserProfiles.some((profile) => profile.private && profile.id === profileId);
  // This window's profile leads the panel, with the way in while nobody is signed in; the other profiles stand beside each other under it.
  const account = useAccountView(privateHere ? null : "profile-menu", state.activeBrowserProfileId), here = profiles.find((profile) => profile.id === profileId);
  // With profiles as spaces the profiles are the spaces: no workspaces section under them.
  const workspaces = privateHere || profilesAsSpaces(state) ? [] : windowWorkspaces(state);
  if (reports) return <div className="pf au" role="menu" aria-label={t("profiles.panel")}><MyReports onBack={() => setReports(false)} /></div>;
  return (
    <div ref={root} className="pf au" role="menu" aria-label={t("profiles.panel")}>
      <AccountMenuBlock state={state} dispatch={dispatch} close={close} view={account} profile={here} privateWindow={privateHere} keyboard={keyboard} standing={<ProfileStanding profileId={profileId} inBlock={inBlock} />} />
      {privateHere ? (
        <button type="button" role="menuitemradio" aria-checked="true" className="acira-menu-row acira-menu-row-identity" onClick={close}>
          <PrivateGlyph />
          <span className="acira-menu-title">
            {t("profiles.privateWindow")}<span className="acira-menu-sub">{t("profiles.nothingKept")}</span>
          </span>
          <Check className="acira-menu-check" size={16} />
        </button>
      ) : (
        /* The other people of this computer beside each other, a new one last. */
        <div className="pf-faces" role="presentation">{profiles.map((profile) => {
          const current = profile.id === profileId;
          if (current && here) return null; // it stands on top
          // Another profile switches this window in place, on the page on screen (founder, 30 Oct); the trailing button still
          // opens it in its own window. The two are siblings: a button never holds another.
          return (
            <div key={profile.id} className="pf-profile">
            <button
              type="button"
              role="menuitemradio"
              aria-checked={current}
              data-initial-focus={keyboard && current ? "true" : undefined}
              title={profile.email || undefined}
              className="acira-menu-row acira-menu-row-identity pf-face"
              onClick={() => {
                if (!current) dispatch({ type: "browser.profile.select", id: profile.id, here: true });
                close();
              }}
            >
              <ProfileAvatar
                profileId={profile.id}
                className="acira-menu-avatar pf-face__picture"
                name={profile.name}
                color={profile.color}
                avatar={profile.avatar}
                picture={profile.picture}
                size={20}
              />
              <span className="acira-menu-title">
                {profile.name}
                <span className="acira-menu-sub">{current ? t("profiles.thisWindow") : account.others?.[profile.id] ?? t("profiles.account.localOnly")}</span>
              </span>
              <span className="pf-trail"><ProfileStanding profileId={profile.id} inBlock={current ? inBlock : null} />{current && <Check className="acira-menu-check" size={16} />}</span>
            </button>
            {!current && (
              <button type="button" role="menuitem" className="pf-own-window" aria-label={t("profiles.openOwnWindow", { name: profile.name })} title={t("profiles.opensOwn")}
                onClick={() => { dispatch({ type: "browser.profile.select", id: profile.id }); close(); }}>
                <ExternalLink size={14} />
              </button>
            )}
            </div>
          );
        })}
      {/* Add profile… is the last of them and opens Settings with the add form ready (name focused). */}
      {!privateHere && (
        <button type="button" role="menuitem" className="acira-menu-row pf-face" data-profile-add aria-label={t("profiles.add")}
          onClick={() => { openSettings(state, dispatch, { section: "Profiles", intent: "add-profile" }); close(); }}>
          <span className="pf-face__plus"><Plus className="acira-menu-icon" size={16} /></span>
          <span className="acira-menu-title">{t("profiles.new")}</span>
        </button>
      )}</div>
      )}
      {/* Open profiles (Settings › Profiles › Switch between): In this window or In separate windows, the same segmented control as Settings. With two or more profiles, and while they are spaces so it can be undone. The menu closes a moment after the choice, once the segment has slid. */}
      {!privateHere && openShown.current && (
        <>
          <hr className="acira-menu-sep" />
          <div className="pf-open" role="group" aria-label={t("profiles.openProfiles")}>
            <span className="ws-menu-head-title">{t("profiles.openProfiles")}</span>
            <OpenProfilesControl state={state} dispatch={dispatch} onChosen={() => setTimeout(close, 260)} />
          </div>
        </>
      )}
      {/* A private window holds only its own private profile, so there is nothing to open or manage from it. */}
      {workspaces.length > 0 && (
        <>
          <hr className="acira-menu-sep" />
          <div className="ws-menu-head" role="presentation">
            <span className="ws-menu-head-title">{t("workspaces.panel")}</span>
            <span className="acira-menu-sub">{t("workspaces.profileSection")}</span>
          </div>
          {workspaces.map((workspace, index) => {
            const open = workspace.id === state.activeWorkspaceId, color = shownColor(state, workspace), key = workspaceKey(index);
            return (
              <button key={workspace.id} type="button" role="menuitemradio" aria-checked={open} className="acira-menu-row" data-profile-workspace={workspace.id}
                onClick={() => { if (!open) dispatch({ type: "workspace.select", id: workspace.id }); close(); }}>
                <span className="acira-menu-icon ws-menu-glyph" data-colored={color ? "" : undefined} style={color ? ({ "--ws-color": color } as React.CSSProperties) : undefined}>
                  <WorkspaceGlyph icon={workspaceIcon(workspace)} />{color && <i className="sb-ws-rail" aria-hidden="true" />}
                </span>
                <span className="acira-menu-title">{shownName(workspace)}</span>
                <span className="ws-menu-trail">{key && <span className="acira-menu-meta" dir="ltr">{key}</span>}<span className="ws-menu-mark">{open && <Check className="acira-menu-check" size={16} />}</span></span>
              </button>
            );
          })}
          {workspaces.length < MAX_WORKSPACES && (
            <button type="button" role="menuitem" className="acira-menu-row" data-profile-workspace-new
              onClick={() => openWorkspacePopupFromPopup(state, "workspace-edit", { mode: "new" })}>
              <Plus className="acira-menu-icon" size={16} />
              <span className="acira-menu-title">{t("workspaces.new")}</span>
              <span />
            </button>
          )}
        </>
      )}
      {!privateHere && (
        <>
          <hr className="acira-menu-sep" />
          <button
            type="button"
            role="menuitem"
            className="acira-menu-row"
            onClick={() => {
              void runtime.openWindow("private");
              close();
            }}
          >
            <PrivateGlyph />
            <span className="acira-menu-title">{t("profiles.newPrivate")}</span>
            <span className="acira-menu-meta" dir="ltr">{formatShortcut("Ctrl Shift N")}</span>
          </button>
          <button
            type="button"
            role="menuitem"
            className="acira-menu-row"
            onClick={() => {
              // The Profiles section, in this profile's Settings tab (a new one only when there isn't one).
              openSettings(state, dispatch, { section: "Profiles" });
              close();
            }}
          >
            <ManageGlyph />
            <span className="acira-menu-title">{t("profiles.manage")}</span>
            <span />
          </button>
          <AccountMenuSignOut state={state} dispatch={dispatch} close={close} view={account} />
        </>
      )}
      {/* B2 (co-founder, 17 Nov): the contributor block comes last, after the profiles, Add profile…, Workspaces, New private window and Manage profiles…. It ends with no divider of its own; the one before it is here. */}
      {!privateHere && <ContributorBlock dispatch={dispatch} close={close} onOpen={onOpen} onReports={() => setReports(true)} lead={<hr className="acira-menu-sep" />} />}
    </div>
  );
}
