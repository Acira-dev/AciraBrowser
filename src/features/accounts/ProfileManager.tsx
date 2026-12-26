import { ContributorSettings, InviteRow } from "../settings/panels/contributor";
import { Behind } from "../settings/look/Look";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { BrowserAction, BrowserSnapshot } from "../../runtime/types";
import { SettingAct, SettingGroup, SettingNote, SettingRow } from "../settings/controls";
import { Front } from "../settings/look/Look";
import { isMac } from "../../ui/platform";
import { useT } from "../../i18n";
import { ProfileSuggestions } from "./ProfileSuggestions";
import { ProfileAccountSheets, type AccountSheetOpen } from "./ProfileAccountSheets";
import { NewProfile, ProfileEditor, ProfileFront } from "./ProfileFront";
import { useAccountView } from "../../runtime/account";
import { useSyncView } from "../../runtime/sync";
import { onSettingsIntent, settingsViewKey, takeSettingsIntent } from "../../ui/settingsView";
import { OpenProfilesControl, setColor as setProfileColor } from "./profileModel";
import { usePassAway } from "../account/passAway";

type Props = { state: BrowserSnapshot; dispatch: (action: BrowserAction) => void };
const host = () => document.querySelector<HTMLElement>(".app") ?? document.body;

/** Local profiles in Settings: the people of this computer in front (ProfileFront.tsx), where they are opened, changed, made and signed in; under it how profiles open and what other browsers here could bring. */
export function ProfileManager({ state, dispatch }: Props) {
  const profiles = state.browserProfiles.filter((profile) => !profile.private);
  const [editing, setEditing] = useState<string | null>(null), [making, setMaking] = useState(false);
  const t = useT();
  // The Settings tab this panel is in: the profile menu's "Add profile…" leaves its intent there.
  const tab = state.tabs.find((item) => item.id === state.activeTabId);
  const here = state.activeBrowserProfileId, spaces = state.settings.spaces === "profiles";
  const [front, setFront] = useState(here);
  useEffect(() => setFront(here), [here]);
  const view = useAccountView("settings", here), sync = useSyncView(view.signedIn, here).view;
  const [sheet, setSheet] = useState<AccountSheetOpen | null>(null), [note, setNote] = useState<string | null>(null);
  useEffect(() => () => setNote(null), [here]); // a line about one profile is not left standing for the next
  usePassAway(view, here, setNote);
  const privateWindow = state.browserProfiles.some((profile) => profile.id === here && profile.private);
  const intentKey = tab ? settingsViewKey(tab) : "";
  // "Sign in" in the profile menu and the main menu lands here with the sheet open; so does the menu's "Sign out" when the account takes the pass with it (the sheet says so first), and "Add profile…" with the new profile's question.
  useEffect(() => {
    if (!intentKey) return;
    const take = () => { if (takeSettingsIntent(intentKey, "sign-in")) setSheet({ sheet: "sign-in" }); if (takeSettingsIntent(intentKey, "sign-out")) setSheet({ sheet: "account", kind: "sign-out" }); if (takeSettingsIntent(intentKey, "add-profile")) { setEditing(null); setMaking(true); } };
    take();
    return onSettingsIntent(take);
  }, [intentKey]);
  // Native create takes a name; the color is applied to the new profile as soon as it appears.
  const pending = useRef<{ name: string; color: string; before: Set<string> } | null>(null);
  useEffect(() => {
    const wait = pending.current;
    if (!wait) return;
    const created = profiles.find((profile) => !wait.before.has(profile.id) && profile.name === wait.name);
    if (!created) return;
    pending.current = null;
    if (created.color.toLowerCase() !== wait.color.toLowerCase()) setProfileColor(dispatch, created.id, wait.color);
    setFront(created.id); // it stands in the middle, where Open is
    // With profiles as spaces a new profile is a new space, and it opens here (after its colour, while this page is still on screen).
    if (spaces) dispatch({ type: "browser.profile.select", id: created.id, here: true });
  }, [state.browserProfiles, dispatch, spaces]); // eslint-disable-line react-hooks/exhaustive-deps
  const edited = profiles.find((profile) => profile.id === editing);
  // A private window holds no profile of its own: it says so, as the Passwords page does.
  if (privateWindow && !profiles.length) return <SettingGroup><SettingRow title={t("profiles.privateWindow")} say={t("profiles.account.why.private")} /></SettingGroup>;
  return (
    <>
      <ProfileFront profiles={profiles} here={here} defaultId={state.settings.defaultProfileId} spaces={spaces} dispatch={dispatch} front={front} setFront={setFront} onEdit={setEditing} onNew={() => setMaking(true)}
        account={{ view, sync, privateWindow, signIn: () => { setNote(null); setSheet({ sheet: "sign-in", email: view.agent?.email ?? (view.keyless ? view.email ?? undefined : undefined) }); }, signOut: () => setSheet({ sheet: "account", kind: "sign-out" }) }} />
      {note && <SettingNote>{note}</SettingNote>}
      {/* 22 Dec, as drawn: Contributor badge, Copy from another browser, then Open profiles, one card */}
      <Behind>
        <ContributorSettings />
        <InviteRow />
        {/* Other browsers' profiles on this computer, each one click from being its own profile. */}
        <ProfileSuggestions state={state} dispatch={dispatch} />
      </Behind>
      {/* Open profiles (Settings › Profiles › Switch between): with two or more profiles, and while they are spaces so it can be undone. */}
      <OpenProfiles state={state} dispatch={dispatch} count={profiles.length} onNew={() => setMaking(true)} />
      {edited && createPortal(<ProfileEditor key={edited.id} profile={edited} current={edited.id === here} isDefault={edited.id === state.settings.defaultProfileId} canRemove={profiles.length > 1} otherNames={profiles.filter((other) => other.id !== edited.id).map((other) => other.name)} dispatch={dispatch} onClose={() => setEditing(null)} onRemoved={() => { setEditing(null); setFront(here); }} />, host())}
      {making && !sheet && createPortal(<NewProfile state={state} profiles={profiles} dispatch={dispatch} spaces={spaces} signIn={view.signIn ? () => { setMaking(false); setSheet({ sheet: "sign-in", forNew: true }); } : undefined}
        onClose={(made) => { if (made) pending.current = { ...made, before: new Set(profiles.map((profile) => profile.id)) }; setMaking(false); }} />, host())}
      {here && <ProfileAccountSheets open={sheet} set={setSheet} profileId={here} view={view} sync={sync} state={state} dispatch={dispatch} note={setNote} />}
    </>
  );
}

/** "Open profiles" (the "Switch between" setting): profiles as spaces, every profile in this window (runtime/profileSpaces.ts), or a window for each
 *  profile with workspaces inside it (the default). Shown with two or more profiles, and always while profiles are spaces so it can be undone. */
function OpenProfiles({ state, dispatch, count, onNew }: Props & { count: number; onNew: () => void }) {
  const t = useT();
  const value = state.settings.spaces === "profiles" ? "profiles" : "workspaces";
  const many = count > 3;
  /* the founder on try 34: "when I'm changing it, like it disappears out of nowhere". With one profile the group shows only while profiles are spaces, so choosing
     In separate windows took it away under the pointer (from the 5th frame, the page 44 px shorter at once, no way back). Once shown it stays for this visit to the page,
     so the thumb only slides and the choice can be undone; the next visit shows it by the rule above. */
  const shown = useRef(false);
  if (count >= 2 || value === "profiles") shown.current = true;
  if (!shown.current) return null;
  const secured = value === "workspaces" && (state.workspaces ?? []).some((workspace) => workspace.secured);
  const keys = isMac() ? "⌃1–8" : "Alt+1–8";
  const detail = value === "profiles" ? t("profiles.switchSpacesDetail", { key: keys }) : `${t("profiles.switchWorkspacesDetail")}${secured ? ` ${t("profiles.switchSecured")}` : ""}`;
  return (
    <Front><SettingGroup title={t("profiles.openProfiles")}>
      {many && <SettingAct id="profile-create" title={t("profiles.new")} onPress={onNew} />}
      <SettingRow id="profile-spaces" title={t("profiles.openProfiles")} detail={detail}>
        <OpenProfilesControl state={state} dispatch={dispatch} />
      </SettingRow>
    </SettingGroup></Front>
  );
}
