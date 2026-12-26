import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import type { MessageId } from "../../i18n";
import type { BrowserAction, BrowserProfile, BrowserSnapshot } from "../../runtime/types";
import { Switch } from "../settings/controls";
import { useT } from "../../i18n";
import { Hero, HeroName, Keys, Ring, useSwap, type RingItem } from "../settings/look/Look";
import { Question } from "../settings/look/Question";
import { Key } from "../agent-ui/Parts";
import { Plus } from "../../components/AppIcons";
import { ProfileStanding } from "./ProfileStanding";
import { signInBlocked, syncWords } from "./accountLine";
import type { AccountView } from "../../runtime/account";
import type { SyncView } from "../../runtime/sync";
import {
  PROFILE_NAME_MAX,
  ProfileAvatar,
  OpenProfilesControl,
  createProfile,
  looksLikeEmail,
  photoFromFile,
  profileColors,
  removeProfile,
  saveProfile,
  selectProfile,
  setAvatar,
  setColor as setProfileColor,
  updateDetails,
  type ProfileDetails,
} from "./profileModel";
import { avatarInitial, initialAllowed, typedInitial } from "./avatarCase";
import { takenName } from "../../ui/nameTaken";
import { trapTab } from "../account/fields";

type Dispatch = (action: BrowserAction) => void;
export interface FrontAccount { view: AccountView; sync: SyncView; privateWindow: boolean; signIn: () => void; signOut: () => void }

export const faceId = (id: string) => `face-${id}`;
export const Face = ({ profile, size, name = profile.name, color = profile.color, avatar = profile.avatar }: { profile: BrowserProfile; size: number; name?: string; color?: string; avatar?: string | null }) =>
  <span data-f={faceId(profile.id)} style={{ display: "block", lineHeight: 0 }}><ProfileAvatar name={name} color={color} avatar={avatar} picture={profile.picture} size={size} /></span>;

/** The people of this computer: the one you look at in the middle, the others beside it, a new one last. What stands under it is that profile's name, its account and the two answers it can have. Looking at a profile changes nothing: Open does. */
export function ProfileFront({ profiles, here, defaultId, spaces, account, dispatch, onEdit, onNew, front, setFront }: { profiles: BrowserProfile[]; here: string; defaultId?: string | null; spaces: boolean; account: FrontAccount; dispatch: Dispatch; onEdit: (id: string) => void; onNew: () => void; front: string; setFront: (id: string) => void }) {
  const t = useT(), profile = profiles.find((item) => item.id === front) ?? profiles.find((item) => item.id === here) ?? profiles[0];
  const words = useSwap<HTMLDivElement>(profile?.id ?? "");
  if (!profile) return null;
  const current = profile.id === here, { view } = account, blocked = current ? signInBlocked(view, account.privateWindow) : null, agentOnly = !view.signedIn && !!view.agent;
  const line = !current ? view.others?.[profile.id] ?? t("profiles.account.localOnly")
    : view.signedIn ? [view.email, syncWords(view, account.sync, Date.now())].join(" · ")
      : agentOnly && !blocked ? [view.agent!.email, t("profiles.account.agentOnly")].join(" · ")
        : blocked ?? t("profiles.account.localOnly");
  // The profile of this window starts in the middle, so the others stand on both sides of it; the plus stands beside them while there is room for it (else New profile is a row under the box).
  const order = profiles.filter((item) => item.id !== here), left = Math.floor(order.length / 2), inOrder = [...order.slice(0, left), ...profiles.filter((item) => item.id === here), ...order.slice(left)];
  const items: RingItem<string>[] = [...inOrder.map((item) => ({ id: item.id, label: item.name, art: <Face profile={item} size={96} /> })),
    ...(profiles.length > 3 ? [] : [{ id: "new", label: t("profiles.new"), act: onNew, anchor: "profile-create", art: <span className="sx-ring__plus"><Plus size={32} /></span> }])];
  /* Try 34: with no sign-in on this build (not blocked for a reason, simply not offered) the page's main key was a disabled "Sign in", a half-grey bar that
     looked switched off, with a line promising what it could not do. Then neither is shown and Edit is the one key; blocked (a private window) keeps the key and its reason. */
  const signInUsable = !!(view.signIn || view.signedIn || account.privateWindow || blocked);
  const offersSignIn = current && signInUsable && (!view.signedIn || (view.keyless && view.available));
  return (
    <Hero id="profile-list" className="sx-people" label={t("profiles.panel")}>
      <Ring items={items} value={profile.id} onPick={setFront} label={t("profiles.panel")} />
      <div ref={words} data-account={current || undefined}>
        <HeroName name={<bdi>{profile.name}</bdi>} line={<>{current && view.signedIn && <ProfileStanding profileId={profile.id} />}<span>{line}</span></>}>
          {profile.id === defaultId && profiles.length > 1 && <span className="sx-name__line">{t("profiles.defaultProfile")}</span>}
        </HeroName>
        <Keys>
          {current && (view.signedIn || agentOnly) && <Key className={offersSignIn ? "sx-short" : ""} disabled={view.busy} onClick={account.signOut}>{t("account.signOut")}</Key>}
          <Key className={!current || offersSignIn ? "sx-short" : ""} data-setting="profile-edit" aria-label={t("profiles.editNamed", { name: profile.name })} onClick={() => onEdit(profile.id)}>{t("profiles.edit")}</Key>
          {/* Signed in with no Acira password on a profile that could sync: the one thing left is to choose it. */}
          {offersSignIn && <Key kind="main" data-setting="profile-sign-in" disabled={!!blocked || view.busy || !(view.signIn || view.signedIn || account.privateWindow)} onClick={account.signIn}>{t(view.signedIn ? "profiles.account.finishSync" : "profiles.account.signIn")}</Key>}
          {/* With profiles as spaces a profile is a space of this window: Switch opens it here; otherwise Open, in its own window. */}
          {!current && <Key kind="main" onClick={() => (spaces ? dispatch({ type: "browser.profile.select", id: profile.id, here: true }) : selectProfile(dispatch, profile.id))}>{spaces ? t("profiles.switch") : t("profiles.signIn.elsewhere.open", { name: profile.name })}</Key>}
        </Keys>
        {current && signInUsable && !view.signedIn && !agentOnly && !blocked && <p className="sx-line">{t("profiles.account.invite")}</p>}
      </div>
    </Hero>
  );
}

function Colours({ value, onChange, label }: { value: string; onChange: (color: string) => void; label: string }) {
  const name = useId(), t = useT();
  return (
    <fieldset className="sx-colours" data-row="" aria-label={label}>
      {profileColors.map((item) => (
        <label key={item.value} className="sx-colour" style={{ background: item.value }} title={t(`profiles.color.${item.name.toLowerCase()}` as MessageId)}>
          <input type="radio" className="sx-colour__pick" name={name} aria-label={t(`profiles.color.${item.name.toLowerCase()}` as MessageId)} checked={value.toLowerCase() === item.value.toLowerCase()} onChange={() => onChange(item.value)} />
        </label>
      ))}
    </fieldset>
  );
}

const Field = ({ id, name, children, hint, bad }: { id: string; name: string; children: ReactNode; hint?: string; bad?: boolean }) => (
  <div data-row=""><div className="sx-field" data-bad={bad || undefined}><label className="sx-field__name" htmlFor={id}>{name}</label>{children}</div>{hint && <p id={`${id}-hint`} role={bad ? "alert" : undefined} className={bad ? "sx-bad" : "sx-small"}>{hint}</p>}</div>
);

/** A profile's own things: its picture, colour, name, letter and address, whether links from other apps open in it, and taking it away. The hero turns into it (settings/look/turn.ts). */
export function ProfileEditor({ profile, current, isDefault, canRemove, otherNames, dispatch, onClose, onRemoved }: { profile: BrowserProfile; current: boolean; isDefault: boolean; canRemove: boolean; /** a rename to one of them is refused (two "Work" profiles read the same in every menu) */ otherNames: string[]; dispatch: Dispatch; onClose: () => void; onRemoved: () => void }) {
  const t = useT(), id = useId(), panel = useRef<HTMLDivElement>(null), input = useRef<HTMLInputElement>(null), photo = useRef<HTMLInputElement>(null), keep = useRef<HTMLButtonElement>(null);
  const [name, setName] = useState(profile.name), [color, setColor] = useState(profile.color), [initial, setInitial] = useState(profile.avatar || ""), [email, setEmail] = useState(profile.email || "");
  const [removing, setRemoving] = useState<"ask" | "now" | null>(null), [problem, setProblem] = useState("");
  // Where the agent has been used, a removal takes its chats too, and the question says so. A browser without the agent never speaks of chats.
  const [chats, setChats] = useState(false);
  useEffect(() => { let here = true; void window.acira?.native?.({ type: "profiles.kept" }).then((out) => { if (here) setChats(out?.kept?.agent === true); }, () => undefined); return () => { here = false; }; }, []);
  useEffect(() => { const frame = requestAnimationFrame(() => (removing ? keep.current : input.current)?.focus({ preventScroll: true })); return () => cancelAnimationFrame(frame); }, [!!removing]);
  const avatarChanged = (initial || null) !== (profile.avatar || null), emailChanged = email.trim() !== (profile.email || "");
  const dirty = name.trim() !== profile.name || color.toLowerCase() !== profile.color.toLowerCase() || avatarChanged || emailChanged;
  const initialValid = initialAllowed(initial), emailValid = !email.trim() || looksLikeEmail(email.trim());
  // A name longer than the form allows (an imported profile can arrive with one) is fine while it is left as it is: only a changed name has to fit. A profile already sharing its name with another keeps it while it is left as it is.
  const taken = name.trim() !== profile.name ? takenName(name, otherNames) : undefined, nameValid = name.trim().length > 0 && (name.trim().length <= PROFILE_NAME_MAX || name.trim() === profile.name), valid = nameValid && initialValid && emailValid;
  // Photo and default apply at once (each has its own control); the refusal's sentence is shown when a value is refused.
  const apply = async (details: ProfileDetails) => { setProblem(""); const refused = await updateDetails(profile.id, details); if (refused) setProblem(refused); return !refused; };
  const save = async () => {
    if (!dirty || !valid || taken) return;
    if (name.trim() !== profile.name) saveProfile(dispatch, profile.id, { name: name.trim(), color });
    else if (color.toLowerCase() !== profile.color.toLowerCase()) setProfileColor(dispatch, profile.id, color);
    if (avatarChanged) setAvatar(dispatch, profile.id, initial ? avatarInitial(initial) : null);
    if (emailChanged && !(await apply({ email: email.trim() || null }))) return;
    onClose();
  };
  const remove = async () => { setRemoving("now"); setProblem(""); const failure = await removeProfile(dispatch, profile.id); if (failure) { setRemoving(null); setProblem(failure); } else onRemoved(); };
  const busy = removing === "now";
  if (removing) return (
    <Question id={id} step="remove" title={t("profiles.removeQuestion", { name: profile.name })} busy={busy} panel={panel} marks={{ "data-profile-remove": "" }} onKeyDown={(event) => { if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); if (!busy) setRemoving(null); } else trapTab(event, panel.current); }}>
      <div className="sx-face" data-row=""><Face profile={profile} size={72} /></div>
      <p className="sx-lead" id={`${id}-detail`} data-row="" style={{ textAlign: "center" }}>{chats ? (current ? t("profiles.removeBodyCurrentAgent") : t("profiles.removeBodyAgent")) : current ? t("profiles.removeBodyCurrent") : t("profiles.removeBody")}</p>
      <div className="au-keys" data-row=""><Key ref={keep} disabled={busy} onClick={() => setRemoving(null)}>{t("profiles.keep")}</Key><Key kind="delete" busy={busy} data-setting="profile-remove-now" onClick={() => void remove()}>{busy ? t("profiles.removing") : t("profiles.removeNamed", { name: profile.name })}</Key></div>
    </Question>
  );
  return (
    <Question id={id} step="edit" title={t("profiles.editNamed", { name: profile.name })} describedBy={problem ? `${id}-problem` : `${id}-title`} panel={panel} marks={{ "data-profile-editor": profile.id }} onKeyDown={(event) => { if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); onClose(); } else trapTab(event, panel.current); }}>
      <form className="sx-form" onSubmit={(event) => { event.preventDefault(); void save(); }}>
        <div className="sx-face" data-row=""><Face profile={profile} size={88} name={name || profile.name} color={color} avatar={initial || null} /></div>
        <Colours label={t("profiles.color")} value={color} onChange={setColor} />
        <Field id={`${id}-name`} name={t("profiles.name")} bad={!!taken} hint={taken ? t("profiles.nameTaken", { name: taken }) : undefined}>
          <input className="sx-field__input" ref={input} id={`${id}-name`} value={name} maxLength={PROFILE_NAME_MAX} autoComplete="off" spellCheck={false} aria-invalid={taken ? true : undefined} aria-describedby={taken ? `${id}-name-hint` : undefined} onChange={(event) => setName(event.target.value)} />
        </Field>
        <Field id={`${id}-initial`} name={t("profiles.initial")} bad={!initialValid} hint={initialValid ? undefined : t("profiles.initialInvalid")}>
          <input className="sx-field__input" id={`${id}-initial`} value={initial} maxLength={16} placeholder={[...name.trim()][0]?.toLocaleUpperCase() || "A"} autoComplete="off" spellCheck={false} aria-description={t("profiles.initialHint")} title={t("profiles.initialHint")} onChange={(event) => setInitial(typedInitial(event.target.value))} />
        </Field>
        <Field id={`${id}-email`} name={t("profiles.email")} bad={!emailValid} hint={emailValid ? undefined : t("profiles.emailInvalid")}>
          <input className="sx-field__input" id={`${id}-email`} type="email" value={email} placeholder={t("profiles.optional")} autoComplete="off" spellCheck={false} aria-description={t("profiles.emailHint")} title={t("profiles.emailHint")} onChange={(event) => setEmail(event.target.value)} />
        </Field>
        <div className="sx-acts" data-row="">
          <button type="button" className="au-item" onClick={() => photo.current?.click()}><span className="au-item__words">{profile.picture ? t("profiles.changePhoto") : t("profiles.addPhoto")}</span></button>
          {profile.picture && <button type="button" className="au-item" onClick={() => void apply({ picture: null })}><span className="au-item__words">{t("profiles.removePhoto")}</span></button>}
          <div className="sx-act"><span className="au-item__words">{t("profiles.defaultProfile")}<span className="au-item__note">{t("profiles.defaultHint")}</span></span><Switch checked={isDefault} label={t("profiles.defaultProfile")} onChange={(on) => void apply({ default: on })} /></div>
          {canRemove && <button type="button" className="au-item sx-act--bad" data-setting="profile-remove" onClick={() => setRemoving("ask")}><span className="au-item__words">{t("profiles.removeEllipsis")}</span></button>}
        </div>
        <input ref={photo} type="file" accept="image/png,image/jpeg,image/webp" hidden onChange={async (event) => { const file = event.target.files?.[0]; event.target.value = ""; if (!file) return; try { await apply({ picture: await photoFromFile(file) }); } catch { setProblem(t("profiles.imageUnusable")); } }} />
        {problem && <p role="alert" id={`${id}-problem`} className="sx-bad">{problem}</p>}
        <div className="au-keys" data-row=""><Key onClick={onClose}>{t("profiles.cancel")}</Key><Key kind="main" type="submit" disabled={!dirty || !valid || Boolean(taken)}>{t("profiles.save")}</Key></div>
      </form>
    </Question>
  );
}

/** "New profile": first who it is for, then (without an account) its name and colour. The profile is made at the end, so leaving on the way leaves nothing behind. */
export function NewProfile({ state, profiles, dispatch, spaces = false, signIn, onClose }: { state: BrowserSnapshot; profiles: BrowserProfile[]; dispatch: Dispatch; /** Profiles as spaces: the new profile's space opens in this window once it exists. */ spaces?: boolean; /** Opens the sign-in for a profile that is made when the sign-in is through; absent where accounts cannot be reached. */ signIn?: () => void; onClose: (made?: { name: string; color: string }) => void }) {
  const t = useT(), id = useId(), panel = useRef<HTMLDivElement>(null), input = useRef<HTMLInputElement>(null), first = useRef<HTMLButtonElement>(null);
  const used = new Set(profiles.map((profile) => profile.color.toLowerCase())), suggested = (profileColors.find((item) => !used.has(item.value.toLowerCase())) || profileColors[0]).value;
  const [local, setLocal] = useState(!signIn), [name, setName] = useState(""), [color, setColor] = useState<string | null>(null), chosen = color ?? suggested;
  const taken = takenName(name, profiles.map((profile) => profile.name)), valid = name.trim().length > 0 && name.trim().length <= PROFILE_NAME_MAX && !taken;
  useEffect(() => { const frame = requestAnimationFrame(() => (input.current ?? first.current)?.focus({ preventScroll: true })); return () => cancelAnimationFrame(frame); }, [local]);
  const keys = (event: React.KeyboardEvent<HTMLDivElement>) => { if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); onClose(); } else trapTab(event, panel.current); };
  if (signIn && !local) return (
    <Question id={id} step="who" title={t("profiles.new")} describedBy={`${id}-title`} panel={panel} marks={{ "data-new-profile": "who" }} onKeyDown={keys}>
      <div className="sx-two sx-two--words" data-row="">
        <button ref={first} type="button" className="sx-pick" onClick={signIn}><span className="sx-pick__name">{t("profiles.start.signIn")}</span>{t("profiles.start.signInDetail")}</button>
        <button type="button" className="sx-pick" onClick={() => setLocal(true)}><span className="sx-pick__name">{t("profiles.start.local")}</span>{t("profiles.start.localDetail")}</button>
      </div>
      <div data-row="" style={{ display: "grid", justifyItems: "center", paddingTop: 6 }}><button type="button" className="sx-text" onClick={() => onClose()}>{t("profiles.cancel")}</button></div>
    </Question>
  );
  return (
    <Question id={id} step="name" title={t("profiles.new")} describedBy={`${id}-title`} panel={panel} marks={{ "data-new-profile": "name" }} onKeyDown={keys}>
      <form className="sx-form" onSubmit={(event) => { event.preventDefault(); if (!valid) return; createProfile(dispatch, name.trim()); onClose({ name: name.trim(), color: chosen }); }}>
        <div className="sx-face" data-row=""><span data-f="new-face" style={{ display: "block", lineHeight: 0 }}>{name.trim() ? <ProfileAvatar name={name} color={chosen} size={88} /> : <span className="profile-avatar" style={{ width: 88, height: 88, background: chosen }} aria-hidden="true" />}</span></div>
        <Colours label={t("profiles.color")} value={chosen} onChange={setColor} />
        <Field id={`${id}-name`} name={t("profiles.name")} bad={!!taken} hint={taken ? t("profiles.nameTaken", { name: taken }) : undefined}>
          <input className="sx-field__input" ref={input} id={`${id}-name`} placeholder={t("profiles.namePlaceholder")} value={name} maxLength={PROFILE_NAME_MAX} autoComplete="off" spellCheck={false} aria-invalid={taken ? true : undefined} aria-describedby={taken ? `${id}-name-hint` : undefined} onChange={(event) => setName(event.target.value)} />
        </Field>
        {/* The first time the choice matters (this is the second profile) it is here, already set to what it is now: the same control as on the page, no question of its own. */}
        {profiles.length === 1 && <div className="sx-act" role="group" aria-label={t("profiles.openProfiles")} data-row=""><span className="au-item__words">{t("profiles.openProfiles")}</span><OpenProfilesControl state={state} dispatch={dispatch} /></div>}
        <div className="au-keys" data-row=""><Key onClick={() => onClose()}>{t("profiles.cancel")}</Key><Key kind="main" type="submit" disabled={!valid}>{t("profiles.create")}</Key></div>
      </form>
    </Question>
  );
}
