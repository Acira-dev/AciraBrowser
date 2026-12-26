import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { accountAct, peekAccountView, reloadAccount, type AccountResult, type AccountView } from "../../runtime/account";
import { syncAct, type SyncView } from "../../runtime/sync";
import type { BrowserAction, BrowserSnapshot } from "../../runtime/types";
import { AccountSheet } from "../account/AccountSheet";
import { FirstSyncSheet } from "../account/FirstSyncSheet";
import { IdentityChoiceSheet } from "../account/IdentityChoiceSheet";
import { isFirstChoicePending } from "../account/firstSyncFlow";
import { isIdentityChoiceNeeded } from "../account/identityChoiceFlow";
import { noteAfter, type SheetData, type SheetKind } from "../account/accountFlow";
import { SignInSheet } from "../account/SignInSheet";
import { signInResumes } from "../account/signInFlow";
import { Question } from "../settings/look/Question";
import { TwoWindows, nowDark } from "../settings/look/Window";
import { HeroName } from "../settings/look/Look";
import { Face } from "./ProfileFront";
import { useT } from "../../i18n";

export type AccountSheetOpen = { sheet: "sign-in"; email?: string; forNew?: boolean; /** The account is on this other profile already. */ here?: { email: string; profileId: string } } | { sheet: "account"; kind: SheetKind; email?: string; data?: SheetData; forNew?: boolean };

/** Every sheet the account can show over Settings › Profiles: the sign-in sheet, the ones that follow it (forgotten password, a second step, "no synced copy yet"), sign out, the first sync and the one-time identity choice. */
export function ProfileAccountSheets({ open, set, profileId, view, sync, state, dispatch, note }: { open: AccountSheetOpen | null; set: (next: AccountSheetOpen | null) => void; profileId: string; view: AccountView; sync: SyncView; state: BrowserSnapshot; dispatch: (action: BrowserAction) => void; /** One plain line on the page after a sheet (null: none). */ note: (line: string | null) => void }) {
  const over = (sheet: ReactNode) => createPortal(sheet, document.querySelector<HTMLElement>(".app") ?? document.body);
  // A person who was away in the provider's tab comes back to the step main waits at (this page may have been drawn anew meanwhile). Once they left the sheet it stays shut until main has something new.
  const [left, setLeft] = useState<AccountView["provider"]>();
  const resumed: AccountSheetOpen | null = !open && signInResumes(view) && view.provider !== left ? ({ sheet: "sign-in", forNew: view.provider!.forNew }) : null, shown = open ?? resumed;
  const close = () => { setLeft(peekAccountView().provider); set(null); };
  const nameOf = (id: string) => state.browserProfiles.find((profile) => profile.id === id)?.name ?? "", openProfile = (id: string) => dispatch({ type: "browser.profile.select", id, ...(state.settings.spaces === "profiles" ? { here: true } : {}) });
  // For a moment the box says that you are in (looks only: it holds nothing and asks nothing); the first sync takes its place, or it goes by itself.
  const [arrived, setIn] = useState<string | null>(null), profile = state.browserProfiles.find((item) => item.id === profileId), settled = arrived === null;
  useEffect(() => { if (arrived === null) return; const timer = setTimeout(() => setIn(null), 1500); return () => clearTimeout(timer); }, [arrived]);
  // Signing in is the wish to have one's things here: sync is switched on, and the first-sync sheet (what to sync, with its own Not now) follows. Nothing is sent before it is answered. An account that brought no pass has no sync yet.
  const signedIn = (result: AccountResult) => {
    set(null); reloadAccount(); if (!result.profileId) setIn(result.view?.email ?? "");
    if (result.profileId) openProfile(result.profileId);
    else if (result.view?.available && !result.view.keyless) void syncAct({ type: "sync.set-on", on: true, profileId });
  };
  return (
    <>
      {!shown && !settled && profile && over(<Arrived face={<Face profile={profile} size={96} />} name={profile.name} email={arrived || view.email || ""} profileId={profileId} />)}
      {shown?.sheet === "sign-in" && over(<SignInSheet profileId={profileId} view={view} email={shown.email} here={shown.here} forNew={shown.forNew} nameOf={nameOf} onClose={close} onDone={signedIn} onForgot={(email) => set({ sheet: "account", kind: "forgot-start", email, forNew: shown.forNew })} onSecond={() => set({ sheet: "account", kind: "second-step", forNew: shown.forNew })} onKeyMissing={(email) => set({ sheet: "account", kind: "key-missing", email, forNew: shown.forNew })} onOpenProfile={openProfile} onAgain={() => set({ sheet: "sign-in", forNew: shown.forNew })} />)}
      {shown?.sheet === "account" && over(<AccountSheet key={shown.kind} kind={shown.kind} profileId={profileId} email={shown.email ?? ""} data={shown.data} forNew={shown.forNew} passLeaves={view.passLeaves} busy={view.busy} onElsewhere={(email, id) => set({ sheet: "sign-in", here: { email, profileId: id } })}
        onClose={() => { if (shown.kind === "second-step") void accountAct({ type: "account.provider-cancel", profileId }); set(null); }}
        onNext={(next) => set({ sheet: "account", ...next, forNew: shown.forNew })}
        onDone={(kind, result) => { note(noteAfter(kind, result)); if (kind === "sign-out" || !result) reloadAccount(); else signedIn(result); }} />)}
      {!shown && settled && view.signedIn && isFirstChoicePending(sync) && over(<FirstSyncSheet view={sync} profileId={profileId} />)}
      {!shown && settled && view.signedIn && isIdentityChoiceNeeded(sync) && over(<IdentityChoiceSheet view={sync} profileId={profileId} />)}
    </>
  );
}

function Arrived({ face, name, email, profileId }: { face: ReactNode; name: string; email: string; profileId: string }) {
  const t = useT(), panel = useRef<HTMLDivElement>(null);
  useEffect(() => { panel.current?.focus({ preventScroll: true }); }, []);
  return <Question id="sx-arrived" step="in" title={t("profiles.account.signedIn")} art={<TwoWindows profileId={profileId} dark={nowDark()} both />} panel={panel} marks={{ "data-signed-in-sheet": "" }}><div className="sx-face" data-row="">{face}</div><div id="sx-arrived-detail" role="status" data-row="" style={{ paddingBottom: 14 }}><HeroName name={<bdi>{name}</bdi>} line={<bdi>{email}</bdi>} /></div></Question>;
}
