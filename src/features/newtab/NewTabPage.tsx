import { notePicture } from '../../ui/pictureColours';
import {NEW_TAB_STARTERS,agentComposerAvailable,useAgentPanelInset,useAgentState} from './AgentNewTabComposer';
import { BoxAiWord, BoxLead, BoxSpeech, boxKey, boxRowsFor, startFromBox,useBoxIntent } from './AciraBox';
import { handoffBusy, startHandoff } from './boxGlide';
import { ComposerControls, type AttachableTab, type ComposerControlsHandle } from './ComposerControlsSlot';
import { BOX_MS, REST, artworkFits, composerBox, linesOf, nextPhase, type ComposerPhase } from './composerGeometry';
import { forgetPicks, useAgentChoice } from '../agent-choice/useAgentChoice';
import { sendOptionsFor } from '../agent-choice/cardLight';
import { useBehaviour } from '../settings/behaviour';
import { AgentGlyph } from '../../components/AgentGlyph';
import { openSettings } from '../../ui/settingsView';
import { Icon } from '../agent-ui/icons';
import { formatShortcut } from '../../ui/platform';
import { isAiMode } from '../../ui/inputIntent';
import {motion} from 'motion/react';
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type FormEvent, type MouseEvent, type PointerEvent, type ReactNode } from 'react';
import { AddressField } from '../../components/AddressField';
import { NoelFx } from '../../season/NoelFx';
import { ArrowRight, Globe2 } from '../../components/AppIcons';
import { WorkspaceGlyph, workspaceIcon } from '../../components/WorkspaceGlyph';
import { profilesAsSpaces, workspaceName } from '../../runtime/workspaces';
import { ProfileAvatar } from '../accounts/profileModel';
import { BugGlyph } from '../feedback/ReportPopup';
import { ProfileDot } from '../feedback/ProfileDot';
import { NT_HAT, NewTabIdentity, identityLabel, identityTitle } from './NewTabIdentity';
import { NoelHat } from '../../season/NoelHat';
import { AuraTip } from './AuraTip';
import { useFeedbackView } from '../../runtime/feedback';
import { BrandLogo } from '../../components/BrandLogo';
import { EditorGlyph } from '../../components/EditorGlyph';
import { PreviewIcon } from '../../components/PreviewIcon';
import { SiteIdentityIcon } from '../../components/SiteIdentityIcon';
import { carriesHttpsFirst, resolveNavigation } from '../../runtime/navigation';
import { effectiveProviders } from '../../runtime/searchProviders';
import { useArtColors } from '../../ui/artColors';
import { useSiteIcons } from '../../ui/siteIcons';
import { siteIdentity } from '../../runtime/sites';
import { isAddressLike } from '../../runtime/siteMark';
import type { BrowserAction, BrowserSnapshot, TabSession } from '../../runtime/types';
import { bookmarkContext, openPage, savedPageIdentity } from '../../ui/pageActions';
import { startOrder } from '../../ui/addressRows';
import { artworkCatalog, hideWorkspaceArtwork, readNewTabPreferences, selectedArtwork, updateNewTabPreferences, useNewTabPreferences, type CatalogArtwork } from '../../ui/newTabPreferences';
import { artworkSignature, dropStaleTabArtwork, shuffleTabArtwork, shuffleTabPick, useTabArtwork } from '../../ui/tabArtwork';
import { pickKind, pickSources, rotationChoice, togglePick } from '../../ui/artworkPicks';
import { pickedPicture } from '../../ui/artworkCollections';
import { useKeptPictures } from '../../ui/useKeptPictures';
import { createOwnTurns, ownChoice, ownImagesOf, ownShuffle } from '../../ui/ownImages';
/** 14.1: the turns of "My artworks" on every new tab (ui/ownImages.ts): one per interface, each tab keeps the turn it was given. */
const ownTurns = createOwnTurns((() => { try { return window.localStorage; } catch { return null; } })());
import { useArtworkDay } from '../../ui/useArtworkDay';
import { usePersonalArtwork } from '../../ui/usePersonalArtwork';
import { useBufferedDraft } from '../../ui/useBufferedDraft';
import type { NewTabField, NewTabSuggest } from '../../ui/newTabSuggest';
import { openWorkspacePage, selectWorkspaceView } from '../../ui/workspaceView';
import {runtime} from '../../runtime/client';
import { useRemoteArtwork } from '../../ui/useRemoteArtwork';
import { openedSinceStart } from '../../ui/startTabs';
import { address, artworkCaption, frequentPages, fromHistory, host, profileHistory as historyFor, recentPages, tileLabel, isPrivateNewTab, distinctSites } from './pages';
import '../../styles/neutral-primary.css';
import '../../styles/box-field.css';
import '../../styles/new-tab-page.css';
import '../../styles/new-tab-agent.css';
import '../../styles/composer-box.css';
import { ArtworkControls } from './ArtworkControls';
import { LiveVideo } from './LiveVideo';
import { ThemeLive, useDrawnLoops } from './ThemeLive';
import { liveHere, usePacks } from '../../ui/themePacks';
import { useOwnVideo } from '../../ui/ownVideo';
import { videoPictureId, videoTitle } from '../../ui/liveWallpaper';
import type { OwnVideo } from '../../runtime/connectedServices';
import { DotMatrix } from '../../components/DotMatrix';
import { inkFromColor, measureInks } from './labelInk';
import { useCreditInk } from './creditInk';
import { currentLocale, t, useT } from '../../i18n';
import { liveLoop, templateNamed, themeMade, type TemplateLoop } from '../../templates/catalog';
import { useLightLook } from '../../ui/useLightLook';
import { nameFace } from '../../templates/faces';
import { noteUse } from '../metrics/noteUse';
import { NoticeBand } from './band/NoticeBand';
import { useSheetStands } from '../onboarding/firstSheet';
import { bandPushFor } from './bandPush';
import { FrozenGlass } from './FrozenGlass';

type Props = { state: BrowserSnapshot; tab: TabSession; dispatch: (action: BrowserAction) => void; onNavigate: (url: string) => void; /** The window's address suggestion list, for the search box (ui/newTabSuggest.ts). Left out: the box suggests nothing, as before 13.10. */ suggest?: NewTabSuggest };
/** Position in the reveal sequence (search, frame, caption, modules); the stylesheet turns it into a delay. */
const fallbackArt = '/artwork/dunes.svg';
const step = (index: number): CSSProperties => ({ '--nt-i': Math.min(index, 3) } as CSSProperties);
/** How long the painting takes to leave after it is hidden, so the page rebalances without a cut. */
const artExit = 520;

/** A shortcut never asks the network for an icon: bundled brand icon, an icon the visit already cached, or a letter. */
function TileIcon({ url, title, favicon }: { url: string; title: string; favicon?: string }) {
  const known = Boolean(siteIdentity(url).icon) || Boolean(favicon && /^(https?:|data:image\/|acira-app:)/i.test(favicon));
  if (known) return <SiteIdentityIcon url={url} favicon={favicon} size={24} />;
  // A letter only for a real hostname; an IP address, localhost or a local file gets a neutral globe (a "1" or a dot reads as broken).
  if (isAddressLike(url)) return <Globe2 className="nt-globe" size={16} strokeWidth={1.5} absoluteStrokeWidth aria-hidden="true" />;
  const first = (value: string) => [...value.replace(/^www\./i, '')].find((char) => /\p{L}/u.test(char));
  const letter = (first(title) || first(host(url)) || '').toUpperCase();
  return letter ? <span className="nt-letter" aria-hidden="true">{letter}</span> : <Globe2 className="nt-globe" size={16} strokeWidth={1.5} absoluteStrokeWidth aria-hidden="true" />;
}

/** 14.10: how far under the notice card the full-picture page keeps its stack (the workspace heading, the search field). */
const BAND_GAP = 16;
export function NewTabPage({ state, tab, dispatch, onNavigate, suggest }: Props) {
  useT();
  useEffect(() => { performance.mark('acira-newtab-mounted'); requestAnimationFrame(() => requestAnimationFrame(() => performance.mark('acira-newtab-painted'))); }, []);
  const profileId = tab.browserProfileId || state.activeBrowserProfileId, lightLook = useLightLook(state.settings.appearance);
  const profile = state.browserProfiles.find((item) => item.id === profileId);
  const workspace = state.workspaces.find(item => item.id === (tab.workspaceId || state.activeWorkspaceId));
  const privateMode = isPrivateNewTab(Boolean(profile?.private), (tab as { privacy?: string }).privacy);
  // Beta 14 E1: the Report a bug button shows only where reports can go (this build has the server's addresses) and never in a private tab or window.
  const feedbackView = useFeedbackView(privateMode ? null : 'newtab');
  const feedbackAvailable = feedbackView.available && !privateMode;
  /* Beta 14 E4/AI: the rank ring and the seal are on this page's header picture only (NewTabIdentity.tsx: one picture, one name, the rank word in the chip's tooltip); nothing for a profile with no rank (Early Member has no ring), with the contributor switch off, or in a private tab. */
  const identityRank = !privateMode && profile && !feedbackView.off && !feedbackView.privateOrTor ? feedbackView.rank : null;
  /* The aura this profile is owed (a new mark or rank) is a tip under the profile picture on this page (AuraTip.tsx), not a layer: the same conditions as the ring. */
  const auraOwed = !privateMode && profile && !feedbackView.off && !feedbackView.privateOrTor ? feedbackView.aura : null;
  const [prefs, setPrefs] = useNewTabPreferences(profileId, privateMode);
  const siteIcon = useSiteIcons(state);
  const { modules } = prefs;
  const artOn = modules.artwork;
  const reduced = state.settings.reducedMotion;
  const artworkDay = useArtworkDay((prefs.daily || prefs.hourly) && artOn, prefs.hourly);
  // "Only my picks" means something only while the picture changes by itself (every tab, hour or day). Then the pool is the person's picks that can be
  // shown right now; the collection pictures among them are looked up on this computer (never the network), and a private window or Tor has none.
  const picksOn = prefs.rotation === 'picks' && (prefs.perTab || prefs.hourly || prefs.daily);
  const keptIds = picksOn && !privateMode ? prefs.picks.filter(id => pickKind(id) === 'remote') : [];
  // 14.1: the person's own pictures in the rotation ("Your images" as the collection, or mixed in: ui/ownImages.ts)
  const ownMode = ownImagesOf(prefs);
  const personal = usePersonalArtwork(profileId, privateMode, artOn && (prefs.perTab || ownMode !== 'off' || prefs.artwork.startsWith('personal:') || (picksOn && prefs.picks.some(id => pickKind(id) === 'personal'))));
  const kept = useKeptPictures(artOn && keptIds.length > 0, keptIds);
  // 14.4 live wallpaper: the profile's own video (ui/ownVideo.ts) stands where the picture is; its first frame is the picture (shown at once), the video plays over it (LiveVideo.tsx).
  const videoWanted = artOn && prefs.ownVideo && !privateMode;
  const ownVideo = useOwnVideo(profileId, privateMode, videoWanted);
  const videoPicture: CatalogArtwork | null = videoWanted && ownVideo.video ? { id: videoPictureId(ownVideo.video.id), name: videoTitle(ownVideo.video.name), src: ownVideo.video.still, alt: '' } : null;
  const awaitingVideo = videoWanted && ownVideo.pending;
  // "Another image" is this tab's own pick (tabArtwork.ts); everything else the profile chose applies to every tab.
  const signature = artworkSignature(profileId, privateMode, prefs), mine = useTabArtwork(tab.id, signature);
  useEffect(() => dropStaleTabArtwork(profileId, signature), [profileId, signature]);
  const choice = rotationChoice(prefs, pickSources(personal.pending ? null : personal.assets.map(own => 'personal:' + own.id), kept.pending ? null : kept.pictures.map(item => item.id)), profileId, artworkDay, tab.id);
  const usingPicks = choice.source === 'picks';
  const picked = usingPicks && choice.id ? pickedPicture(mine?.chosen && choice.pool.includes(mine.chosen) ? mine.chosen : choice.id, personal.assets, kept.pictures) : null;
  // The own picture this tab shows, if any: this tab's own "Another image" first (one of the person's, or the collection's), else the rotation's choice.
  const ownIds = personal.pending ? null : personal.assets.map(own => 'personal:' + own.id);
  const own = usingPicks ? { waiting: false, id: null } : ownChoice(prefs, ownIds, profileId, artworkDay, tab.id, seed => ownTurns(profileId, seed, privateMode));
  const mineOwn = !usingPicks && mine?.chosen && pickKind(mine.chosen) === 'personal' && ownIds?.includes(mine.chosen) ? mine.chosen : null;
  const mineCollection = !usingPicks && !!mine && !mine.chosen && (!!mine.artwork || !!mine.seed);
  const ownPicture = artOn && !usingPicks ? (() => { const id = mineOwn ?? (mineCollection ? null : own.id); return id ? pickedPicture(id, personal.assets, []) : null; })() : null;
  // With the own pictures handled here, the paintings' own rotation no longer mixes them in among ~90 (it did, so they almost never showed).
  // a theme's picture follows the appearance (DAY-NIGHT.md): its day picture in Light, its night picture in Dark; the swap is the page's own cross-fade between two decoded pictures
  const builtIn = videoPicture ?? picked ?? ownPicture ?? (mine?.artwork ? artworkCatalog.find(item => item.id === mine.artwork) : undefined) ?? selectedArtwork(prefs, profileId, artworkDay, ownMode === 'off' ? personal.assets : [], tab.id, lightLook);
  // A collection picture is only asked for when the tab shows one: never while one of the person's own pictures is on it (or is about to be), never for "My artworks".
  const ownHoldsRemote = !!ownPicture || ownMode === 'only' || own.waiting || !!videoPicture || awaitingVideo;
  const remote = useRemoteArtwork(prefs.collection, mine?.seed ? 'tab:' + mine.seed : (prefs.perTab ? tab.id : profileId + (prefs.hourly ? artworkDay.toISOString().slice(0, 13) : prefs.daily ? artworkDay.toDateString() : 'fixed')) + '|' + prefs.collectionSeed, artOn && !privateMode && !ownHoldsRemote && !prefs.artwork.startsWith('personal:') && !usingPicks, mine?.seed ? mine.excludeId : prefs.collectionExcludeId, prefs.perTab && !prefs.hourly && !mine?.seed && openedSinceStart(tab.id));
  // The profile's own images are listed by the main process a moment after the page mounts. Until they are, the choice cannot be
  // resolved (a personal image, or a pool that includes them), and what it falls back to is the first catalog painting: that one
  // must never reach the screen between the picture the page already shows (or the empty ground) and the one the person chose.
  const awaitingPersonal = artOn && personal.pending && (prefs.perTab || prefs.artwork.startsWith('personal:'));
  // 14.1: the same hold while the person's own pictures are in the rotation (ui/ownImages.ts ownChoice waits for their list)
  const awaitingOwn = artOn && own.waiting;
  // The same goes for a pool of picks that is not complete yet: it is about to settle on one picture, and the first of the others must not flash by.
  const awaitingPicks = artOn && usingPicks && choice.waiting;
  const decoded = useDecodedArtwork(remote.active ? remote.picture : builtIn, builtIn, prefs.artStyle !== 'full', artOn, profileId + ':' + privateMode, tab.id, awaitingVideo || awaitingOwn || awaitingPicks || awaitingPersonal);
  const artwork = decoded.artwork;
  // 24 Dec: From my picture takes the window's colours from the picture this page really shows (ui/pictureColours.ts); a private window never tells it
  // (27 Dec: only once it is on the page: until the first one is decoded `artwork` is a stand-in nobody sees, and its colours flashed by)
  const artPainted = Boolean(decoded.src);
  useEffect(() => { if (!privateMode && (!artOn || artPainted)) notePicture(profileId, artOn ? { key: artwork.id, src: artwork.src } : null); }, [profileId, privateMode, artOn, artPainted, artwork.id, artwork.src]);
  const live = videoPicture && ownVideo.video && decoded.artwork.id === videoPicture.id ? { video: ownVideo.video, playOnBattery: prefs.videoOnBattery } : null;
  // A theme's live picture (14.9, ThemeLive.tsx): its night picture's moving part, when the theme's own switch is on (themeTweaks[name].live) and that picture is the one shown
  const themeName = decoded.artwork.id.startsWith('template:') ? decoded.artwork.id.slice(9) : '', themeEntry = themeName ? templateNamed(themeName) : undefined;
  // 14.9: only once that loop has come down (ui/themePacks.ts liveHere: night and day each on its own); the theme's pictures themselves follow the same store (templateArtwork), so the page re-renders on it
  const packs = usePacks();
  const themeLive = !live && !privateMode ? liveLoop(themeEntry, state.settings.themeTweaks?.[themeName], decoded.artwork.src, liveHere(themeName, packs)) : null;
  // A page the user comes back to (its own tab's picture is known) or lands on through a workspace switch is not "opening": the reveal below (everything rising out of nothing, the frame included) would dip the crossfade to the bare ground, so it does not replay.
  const [resumed] = useState(() => decoded.seed === 'own' || (decoded.seed === 'carried' && document.documentElement.dataset.modeSwitch === 'workspace'));
  const draft = useBufferedDraft(tab.id, tab.searchDraft, dispatch, 'searchDraft');
  const input = useRef<HTMLInputElement | HTMLTextAreaElement>(null), box = useRef<HTMLFormElement>(null);
  const composing = useRef(false);
  // The window's address suggestion list serves this box (13.10, ui/newTabSuggest.ts): the box is handed over when it takes the keyboard and at every edit, and let go of when the page goes.
  const suggestRef = useRef(suggest); suggestRef.current = suggest;
  useEffect(() => () => suggestRef.current?.leave(), []);
  // DI-3 the Acira box: one input for Go / Search / Ask / Agent, decided locally (ui/inputIntent.ts). Ask and Agent exist only with the agent bridge,
  // outside private/Tor windows and with AI-free mode off; then the box is the browser's search box exactly as before.
  const ai = !privateMode && agentComposerAvailable(); // AI-free mode never gates the agent (founder, 21 Nov): the two are separate
  /* A search box too narrow for its words (a narrow pane, a high Interface size) shows the one word, "Search", not a sentence cut off (14.9's own placeholder had this too; hysteresis so it never flickers at the edge). */
  const [boxNarrow, setBoxNarrow] = useState(false);
  useEffect(() => { const el = box.current; if (!el || typeof ResizeObserver !== 'function') return; const watch = new ResizeObserver(entries => { const width = entries[0]?.borderBoxSize?.[0]?.inlineSize ?? entries[0]?.contentRect.width ?? 0, floor = ai ? 300 : 320; if (width > 0) setBoxNarrow(was => was ? width < floor + 24 : width < floor); }); watch.observe(el); return () => watch.disconnect(); }, [ai]);
  const agentState = useAgentState(), boxModel = !agentState.noModel;
  const aciraBox = useBoxIntent({ text: draft.value, ai, model: boxModel, profileId, privateMode });
  const aiMode = ai && isAiMode(aciraBox.intent.mode);
  /* R101 UI-14 (founder, 22 Nov): in Ask Acira the SAME box grows to a two-row composer (the words on top, the controls row under them: +, which AI, how much to ask, send) and folds back the same
     way. The phase is derived in the render that changes the mode (no frame with the glyph of one and the shape of the other); leaving goes through `folding` so the controls fade before the box shrinks.
     Search mode renders exactly what it always did: nothing of this exists while the agent is off (`ai` false) or the mode is not Ask Acira. */
  /* With the side panel open on this tab the box does not become a second composer: the panel is the composer (its own chips, its own send), and Enter hands the words to it as it always did. */
  // the box is the agent's glass in every look (light, dark, Glass, own colours, theme packs; founder 22 Dec: "there's no glass thing you did"); solid only where the person or the system asks for less
  // transparency (reducedTransparency also carries the system's Reduce transparency and More contrast; forced colours: parts.css)
  const glassBox = !state.settings.reducedTransparency;
  const wantsComposer = ai && !agentState.side; // 21 Dec 2026 (the new design): the box is the composer at rest too; Enter still searches, goes or asks as the words decide
  const wantsComposerRef = useRef(wantsComposer); wantsComposerRef.current = wantsComposer;
  const agentChoice = useAgentChoice(tab.id, wantsComposer);
  const [phase, setPhase] = useState<ComposerPhase>(wantsComposer ? 'on' : 'off');
  const phaseNow = nextPhase(phase, { ai: wantsComposer });
  if (phaseNow !== phase) setPhase(phaseNow);
  const composerOn = ai && phaseNow !== 'off';
  useEffect(() => {
    if (phase !== 'folding') return;
    const pace = Number.parseFloat(getComputedStyle(pageRef.current?.closest('.app') ?? document.documentElement).getPropertyValue('--motion-pace')), speed = Number.isFinite(pace) && pace > 0 ? pace : 1;
    // the box shrinks for BOX_MS (composer-box.css, the same number); the composer's layout stays until it has finished, then the resting box is rebuilt in the one frame it looks the same
    const timer = window.setTimeout(() => setPhase(now => nextPhase(now, { folded: true })), reduced ? 0 : Math.round(BOX_MS * speed) + 20);
    return () => window.clearTimeout(timer);
  }, [phase, reduced]);
  const controlsRef = useRef<ComposerControlsHandle>(null);
  // R101 W-RULES A (card light): the person asked for a plan card (or, in Act freely, to plan this message first) for THIS message; it goes with the send and is cleared by it (and when the words are emptied: ComposerControls)
  const [cardForced, setCardForced] = useState(false);
  const trySuggestions = useBehaviour('behaviour.trySuggestions');
  const [tryOpen, setTryOpen] = useState(false), [boxNotice, setBoxNotice] = useState(''), [sensitiveAsked, setSensitiveAsked] = useState(''), boxArrowed = useRef(false), describedBy = useId();
  const searchField = (text: string, intent = aciraBox.peek(text)): NewTabField | null => input.current && box.current ? { tabId: tab.id, text, input: input.current, box: box.current, setText: draft.edit, aiMode: isAiMode(intent.mode), boxRows: boxRowsFor(intent, ai, text, false, 'newtab'), runAi: mode => runAiRef.current(mode) } : null;
  // A mode chosen with the button or Tab changes what the window's list may ask for (no remote suggestions in Ask or Agent).
  const boxShown = `${aciraBox.intent.mode}:${aciraBox.intent.manual}`;
  useEffect(() => { if (!ai || document.activeElement !== input.current || !draft.value.trim()) return; const field = searchField(draft.value, aciraBox.intent); if (field) suggest?.change(field); }, [boxShown]); // eslint-disable-line react-hooks/exhaustive-deps
  const [artMounted, setArtMounted] = useState(artOn);
  const layout = useRef<HTMLDivElement>(null), pageRef = useRef<HTMLDivElement>(null), tilesRef = useRef<HTMLElement>(null);
  // The notice band lives in a layer over the page (founder's notes 17 Nov, A1); it reports its card's height so a SHORT page can make room under it (new-tab-page.css, --nt-band-room), and the picture's height follows.
  const [bandRoom, setBandRoom] = useState(0), [bandGoing, setBandGoing] = useState(false), bandHad = useRef(0);
  // 15.1: the card leaves on its own curve run backwards (band/NoticeBand.tsx), slow at first; the page used to glide back up on the quick one, so the heading stood under a card that was still there. While a card goes, the page goes with it (new-tab-page.css).
  const onBandRoom = useCallback((height: number) => { setBandGoing(height === 0 && bandHad.current > 0); bandHad.current = height; setBandRoom(height); }, []);
  useEffect(() => { if (!bandGoing) return; const over = setTimeout(() => setBandGoing(false), 900); return () => clearTimeout(over); }, [bandGoing]);
  const measureFrame = useRef<(() => void) | null>(null), lastBandRoom = useRef(0);
  /* The composer's size: the lines the words need (a hidden mirror in the field, AddressField `multiline`) and the page's height give the box's height in whole lines (composerGeometry.ts). */
  const [lines, setLines] = useState(1), [pageH, setPageH] = useState(0);
  useLayoutEffect(() => {
    const root = layout.current; if (!composerOn || !root) return;
    const mirror = box.current?.querySelector<HTMLElement>('.address-mirror');
    const read = () => { setPageH(root.clientHeight); if (mirror) setLines(linesOf(mirror.getBoundingClientRect().height)); };
    read();
    if (typeof ResizeObserver !== 'function') return;
    const watch = new ResizeObserver(read); watch.observe(root); if (mirror) watch.observe(mirror);
    return () => watch.disconnect();
  }, [composerOn, draft.value]);
  const composerBoxNow = composerOn ? composerBox(lines, pageH || 800) : null;
  /* Folding: the box is heading back to the resting height (the picture comes back with it); open: the composer's height. */
  const boxHeightNow = composerBoxNow ? (phaseNow === 'folding' ? REST : composerBoxNow.height) : null;
  // a menu is open in the box: the box is that much higher and gives the same back under itself, so nothing under it moves (ComposerControls onRoom)
  const [menuRoom, setMenuRoom] = useState(0), menuNow = composerOn && phaseNow === 'on' ? menuRoom : 0;
  const boxTarget = useRef<number | null>(null); boxTarget.current = boxHeightNow;
  /* The field is an input in Search and a textarea in the composer (an input cannot hold a second line): the element changes with the phase, so the keyboard, the caret and the selection are carried across in
     the same commit, and a one-line field gets its words back without line breaks. */
  const swap = useRef<{ focused: boolean; start: number | null; end: number | null } | null>(null), wasMultiline = useRef(composerOn);
  if (wasMultiline.current !== composerOn) { const field = input.current; swap.current = { focused: Boolean(field) && document.activeElement === field, start: field?.selectionStart ?? null, end: field?.selectionEnd ?? null }; wasMultiline.current = composerOn; }
  useLayoutEffect(() => {
    const kept = swap.current; if (!kept) return; swap.current = null;
    const field = input.current; if (!field) return;
    if (kept.focused) { field.focus({ preventScroll: true }); if (kept.start !== null && kept.end !== null) field.setSelectionRange(kept.start, kept.end); }
    if (!composerOn && /[\r\n]/.test(draft.value)) draft.edit(draft.value.replace(/\s*[\r\n]+\s*/g, ' '));
  });
  /* The picture under the box gives way when the growing box would squeeze it (composerGeometry.ts artworkFits): it collapses with the page's own motion for hiding it, without touching the person's
     "show the picture" setting, and comes back when the words shrink again. */
  const [yielded, setYielded] = useState(false), yieldedRef = useRef(false); yieldedRef.current = yielded;
  useEffect(() => {
    if (artOn) { setArtMounted(true); return; }
    const timer = window.setTimeout(() => setArtMounted(false), reduced ? 0 : artExit);
    return () => window.clearTimeout(timer);
  }, [artOn, reduced]);

  // The history is a 5000-visit list that every state change re-renders this page against: these three are sorted and filtered only when the list itself (the reducer replaces it when it changes), the profile or the choices change.
  const firstProfileId = state.browserProfiles[0]?.id;
  const profileHistory = useMemo(() => privateMode ? [] : fromHistory(state.browsingHistory, 'profile|' + profileId + '|' + firstProfileId, () => historyFor(state.browsingHistory, profileId, firstProfileId)), [privateMode, state.browsingHistory, profileId, firstProfileId]);
  const manual = prefs.shortcuts.filter((item) => item.start);
  const manualUrls = manual.map((item) => item.url), manualKey = JSON.stringify(manualUrls);
  const frequent = useMemo(() => prefs.frequent ? fromHistory(profileHistory, 'frequent|' + manualKey + '|' + privateMode, () => frequentPages(profileHistory, new Set(manualUrls), 12 - manualUrls.length, privateMode)) : [], [prefs.frequent, profileHistory, manualKey, privateMode]); // eslint-disable-line react-hooks/exhaustive-deps
  const tiles = [...manual.map((item) => ({ key: item.id, url: item.url, title: item.title })), ...frequent.map((item) => ({ key: item.url, url: item.url, title: item.title || host(item.url) }))];
  // One quiet row of up to 7 links (shortcuts, then saved, then recent) plus a "More" tile; each source follows its own switch.
  const savedItems = modules.saved ? state.bookmarks.map((url) => ({ key: 's:' + url, url, title: savedPageIdentity(url, state).title || address(url) })) : [];
  const recentItems = useMemo(() => modules.recent ? fromHistory(profileHistory, 'recent|' + privateMode, () => recentPages(profileHistory, 7, privateMode)).map((item) => ({ key: item.id, url: item.url, title: item.title || address(item.url) })) : [], [modules.recent, profileHistory, privateMode]);
  const seen = new Set<string>();
  const every = distinctSites([...(modules.shortcuts ? tiles : []), ...savedItems, ...recentItems].filter((item) => !seen.has(item.url) && Boolean(seen.add(item.url))));
  const quick = every.slice(0, 7);
  const showTiles = quick.length > 0;
  const showMore = showTiles && (modules.saved || modules.recent || every.length > 7);
  const moreView = modules.recent ? 'history' : 'bookmarks';
  const framed = prefs.artStyle !== 'full';
  const showName = modules.name && Boolean(profile?.name);
  // Changing the cover presentation keeps the profile identity in its header.
  const nameInHead = showName;
  const showFrame = framed && artMounted;
  const showHead = modules.mark || nameInHead;
  const hasStack = modules.workspace || showHead || showFrame || modules.search || showTiles;
  const artColors = useArtColors(artwork.src, artwork.averageColor, showFrame);
  const attachable: AttachableTab[] = composerOn ? state.tabs.filter(item => item.id !== tab.id && /^https?:\/\//i.test(item.url) && !(item as { privacy?: string }).privacy && (item.browserProfileId || state.activeBrowserProfileId) === profileId).slice(0, 24).map(item => ({ id: item.id, title: item.title, url: item.url, favicon: (item as { favicon?: string }).favicon, ownIcon: item.ownIcon })) : [];
  const boxProviders = effectiveProviders(state.settings.searchProviders ?? undefined, state.settings.searchEngine);
  const engineName = (boxProviders.engines.find((engine) => engine.id === boxProviders.defaultId) ?? boxProviders.engines[0])?.name ?? t('nt.search');
  const leaving = !artOn ? true : undefined;
  const hide = () => { hideWorkspaceArtwork(profileId, privateMode); (input.current || document.querySelector<HTMLInputElement>('.address-bar input'))?.focus({ preventScroll: true }); };
  /** "Another image": a random different picture of the chosen collection for THIS tab only. No profile preference changes, so every other tab keeps its picture. */
  // 14.1: with the person's own pictures in play, "Another image" can be one of them (only them with "My artworks"; their share when mixed in: ui/ownImages.ts)
  const ownNext = () => ownIds && !usingPicks ? ownShuffle(prefs, ownIds, artwork.id) : null;
  const change = () => { const picks = usingPicks && !choice.waiting && choice.pool.length > 0, next = picks ? null : ownNext(); return picks ? shuffleTabPick(tab.id, profileId, signature, choice.pool, artwork.id) : next ? shuffleTabPick(tab.id, profileId, signature, [next], artwork.id) : shuffleTabArtwork(tab.id, profileId, signature, prefs.collection !== 'built-in' && !privateMode && !prefs.artwork.startsWith('personal:') && ownMode !== 'only' ? prefs.collection : null, artwork.id); };
  /** Tick or untick the picture on screen as one of "my picks" (Settings › Appearance › New tab background lists them all). */
  const togglePicked = () => updateNewTabPreferences(profileId, { picks: togglePick(readNewTabPreferences(profileId, privateMode).picks, artwork.id) }, privateMode);
  const popup = (kind: string, target: HTMLButtonElement) => { const {x,y,width,height}=target.getBoundingClientRect(); void runtime.browserCommand({type:'ui',tabId:tab.id,action:'open',kind,anchor:{x,y,width,height}}); };
  const toggleArt = () => artOn ? hide() : setPrefs({modules:{...modules,artwork:true}});
  const artLoading = remote.loading || decoded.loading;
  // Framed: search ~18% from the top (10% without a search), as in the approved layout; the head row sits above that line.
  const headHeight = showHead ? 44 : 0;
  /* The docked agent panel covers the right edge of this page: narrow the centred stack by that much (smoothly) so the composer's send arrow and the tiles are never under it. */
  /* A New Tab pane of a split view is laid out beside the panel already (agent-side-pane.css: the split's box is narrower by the panel's cut), so it takes no inset of its own: it was squeezed to a column of icons. */
  const agentInset = useAgentPanelInset(), interfaceScale = (Number(state.settings.interfaceScale) || 100) / 100, panelInset = state.windowUi.split?.tabIds?.includes(tab.id) ? 0 : Math.round(agentInset / interfaceScale * 100) / 100; /* window pixels to this page's own (interface) pixels: at 150 % the page was padded by 1.5 times the panel */
  const insetStyle = { '--nt-panel-inset': `${panelInset}px`, paddingRight: 'calc(clamp(24px, calc(4 * var(--pz-vw, 1vw)), 72px) + var(--nt-panel-inset, 0px))', transition: reduced ? 'none' : 'padding-right calc(240ms * var(--motion-pace, 1)) cubic-bezier(.23, 1, .32, 1)' } as CSSProperties; /* R101 UI-10: with the side panel's pane (enter 240 ms, its curve), so the page and its cut move as one */
  const stackStyle = framed ? { '--nt-head': `${headHeight}px`, '--nt-top': modules.search ? '18cqh' : '10cqh' } as CSSProperties : undefined;
  const artControls = <ArtworkControls collection={prefs.collection} own={ownMode !== 'off'} video={!!videoPicture} visible={artOn} loading={artOn && artLoading} failed={remote.failed || decoded.failed} kept={Boolean(decoded.src) && !decoded.fallback} visibilityOnly={!framed} pickable={Boolean(decoded.src) && !decoded.fallback} pickBusy={artLoading} picked={prefs.picks.includes(artwork.id)} onPick={togglePicked} onRetry={() => remote.failed ? remote.retry() : decoded.retry()} onNext={change} onVisibility={toggleArt} onChoose={target => popup('workspace-cover', target)} onThemes={privateMode ? undefined : event => openPage(event, 'acira://themes', dispatch, onNavigate)} />;
  // Measure actual wrapped links and the stable credit row, then fit the 16:9 picture in the remaining viewport.
  useLayoutEffect(() => {
    const root = layout.current; if (!framed || !root) return;
    const measure = () => {
      const style = getComputedStyle(root), stack = root.firstElementChild as HTMLElement;
      const siblings = [...stack.children].filter((node): node is HTMLElement => node instanceof HTMLElement && !node.classList.contains('nt-frame-wrap'));
      const credit = root.querySelector<HTMLElement>('.nt-credit');
      const gap = parseFloat(getComputedStyle(stack).rowGap) || 0, frame = root.querySelector<HTMLElement>('.nt-frame-wrap');
      const target = boxTarget.current;
      if (target !== null) {
        // the room the picture has with the box at rest and at the height it is heading to (the box's own height is never read: it is moving)
        const others = siblings.filter(node => !node.classList.contains('nt-search')).reduce((sum, node) => sum + node.getBoundingClientRect().height, 0);
        const fixed = root.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom) - others - siblings.length * gap - 12 - 32 - 12 - 12, atRest = Math.max(0, fixed - (wantsComposerRef.current ? composerBox(1, root.clientHeight || 800).height : REST)), free = Math.max(0, fixed - target);
        root.style.setProperty('--nt-frame-height', `${atRest}px`); root.style.setProperty('--nt-pic-h', `${free}px`);
        const fits = artworkFits(free, atRest, !yieldedRef.current);
        if (fits === yieldedRef.current) setYielded(!fits);
        return;
      }
      root.style.removeProperty('--nt-pic-h'); if (yieldedRef.current) setYielded(false);
      const height = root.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom) - siblings.reduce((sum, node) => sum + node.getBoundingClientRect().height, 0) - siblings.length * gap - (frame ? parseFloat(getComputedStyle(frame).marginTop) : 0) - (credit?.getBoundingClientRect().height ?? 36) - 12 - 12;
      root.style.setProperty('--nt-frame-height', `${Math.max(0, height)}px`);
    };
    const observer = new ResizeObserver(measure);
    observer.observe(root);
    root.querySelectorAll('.nt-workspace-heading,.nt-head,.nt-search,.nt-tiles,.nt-credit').forEach(node => observer.observe(node));
    measureFrame.current = measure;
    measure(); return () => { observer.disconnect(); measureFrame.current = null; };
  }, [framed, showHead, modules.search, showTiles, artMounted, prefs.caption]);
  useLayoutEffect(() => { measureFrame.current?.(); }, [composerBoxNow?.height, composerOn]);
  // 14.10: the full-picture page centres its stack under a fixed padding and the band takes no room, so a card taller than the space above the stack (German at Interface 150 %, a page
  // narrowed by the sidebar and the agent panel) came down over the workspace heading and the search field. Like the framed page's room above, the page gets the least top padding that
  // keeps the stack's top BAND_GAP under the card; the stack being centred, that is 0 on a page where the card does not reach it, so there nothing moves when the card comes or goes.
  const [bandPush, setBandPush] = useState(0), bandPushNow = useRef(0);
  useLayoutEffect(() => {
    const scroll = layout.current, page = pageRef.current;
    const put = (push: number) => { if (Math.abs(push - bandPushNow.current) < 1) return; bandPushNow.current = push; setBandPush(push); };
    if (framed || !scroll || !page || !bandRoom) { put(0); return; }
    const measure = () => {
      const stack = scroll.querySelector<HTMLElement>('.nt-stack'), band = page.querySelector<HTMLElement>('.nt-band-top'); if (!stack || !band) return;
      // the padding's own value, not the gliding one (new-tab-page.css: var(--space-8, 32px) + the push)
      const style = getComputedStyle(scroll), base = parseFloat(style.getPropertyValue('--space-8')) || 32, below = parseFloat(style.paddingBottom);
      const room = scroll.clientHeight, tall = stack.offsetHeight, under = band.getBoundingClientRect().top - scroll.getBoundingClientRect().top + bandRoom + BAND_GAP;
      put(bandPushFor({ base, below, room, tall, under }));
    };
    measure();
    if (typeof ResizeObserver !== 'function') return;
    const watch = new ResizeObserver(measure); watch.observe(scroll); const stack = scroll.querySelector('.nt-stack'); if (stack) watch.observe(stack);
    return () => watch.disconnect();
  }, [framed, bandRoom]);
  // The band is no longer a child of the stack, so nothing in the stack resizes when it comes or goes. Only a short page makes room for it (padding-top glides, new-tab-page.css): while it does, the picture is
  // fitted again every frame, so it glides with it instead of jumping at the end.
  useEffect(() => {
    if (!framed || lastBandRoom.current === bandRoom) { lastBandRoom.current = bandRoom; return; }
    lastBandRoom.current = bandRoom;
    let frame = 0; const end = performance.now() + 460;
    const tick = () => { measureFrame.current?.(); if (performance.now() < end) frame = requestAnimationFrame(tick); };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [bandRoom, framed]);

  /** Ask or Agent: the text goes to Acira through the validated intent, and THIS tab becomes the chat page at once (audit 99 HND-1, boxGlide.ts): the box keeps its text and glides to the composer,
   *  the message and a live line are on screen from the first frame, and the agent view draws the chat under them when main has it. Main flips the tab, its title and the address identity
   *  the moment it has validated the request (it reads the tab as the New Tab it still is, then navigates it), in parallel with the start. Enter is ignored while one is in flight. */
  const runAiRef = useRef((_mode: 'ask') => {});
  const runAi = (mode: 'ask') => {
    const value = draft.flush().trim();
    if (!value || !ai || handoffBusy() || pageRef.current?.hasAttribute('data-gliding')) return;
    setBoxNotice('');
    // With a model the hand-off layer draws the first frames. Without one the setup card opens instead (main keeps the text as a draft there): nothing to hand off.
    const handoff = boxModel ? startHandoff({
      form: box.current, page: pageRef.current, text: value, thinking: t('nt.boxThinking'), failed: { message: t('nt.boxStartFailed'), retry: t('nt.boxTryAgain') },
      // "Try again": the words go back into this tab's New Tab box and the tab is the New Tab again
      onRetry: () => { dispatch({ type: 'tab.update', id: tab.id, patch: { searchDraft: value } }); dispatch({ type: 'tab.navigate', url: 'acira://new', tabId: tab.id }); },
    }) : null;
    // the card light's request for more caution (the engine recomputes from the words; main accepts only the literal true): only a plan card for this message, never a looser mode
    const forceCard = composerOn && sendOptionsFor(value, agentChoice.posture, { forced: cardForced }).forceCard === true;
    const request = startFromBox({ tabId: tab.id, objective: value, mode, choice: composerOn ? agentChoice.request() : undefined, ...(forceCard ? { forceCard: true as const } : {}) });
    setCardForced(false);
    if (handoff) { draft.edit(''); aciraBox.reset(); } // the words are in the layer now; main turns this tab into the chat page the moment it has the request (openComposer)
    void request.then(result => {
      if (result.ok) forgetPicks(tab.id);
      if (handoff) { if (result.ok) handoff.done(); else handoff.fail(result.notice); return; }
      // No AI yet (D7): the New Tab stays, the side panel opens beside it on the connect view with these words as the draft (main), so nothing is said here.
      setBoxNotice(result.ok && !boxModel ? '' : result.notice);
      if (result.ok) { draft.edit(''); aciraBox.reset(); }
    });
  };
  runAiRef.current = runAi;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (composing.current) return;
    const value = draft.flush().trim();
    if (!value) return;
    const intent = aciraBox.intent;
    if (isAiMode(intent.mode)) { runAi(intent.mode); return; }
    if (startOrder(value, state.settings)) { suggest?.leave(); aciraBox.onInput('', 'deleteContent'); draft.edit(''); return; }   // "timer 10m tea"
    // R3: a card number, IBAN, password or one-time code is never sent anywhere without a second Enter.
    if (ai && intent.sensitive && sensitiveAsked !== value) { setSensitiveAsked(value); setBoxNotice(`This looks like ${intent.sensitive === 'card' ? 'a card number' : intent.sensitive === 'iban' ? 'a bank account number' : intent.sensitive === 'code' ? 'a one-time code' : 'a password'}. Press Enter again to search for it with ${engineName}.`); return; }
    setSensitiveAsked(''); setBoxNotice('');
    noteUse('newTabPageActions'); onNavigate(value);
  };
  const open = (event: MouseEvent<HTMLButtonElement>, url: string) => { noteUse('newTabPageActions'); openPage(event, url, dispatch, onNavigate); };

  // Full background: the ink of the shortcut labels follows the painting behind them (labelInk.ts). Read once per picture, layout and tile set, never per frame.
  const tileSignature = quick.map((item) => item.key).join('|') + (showMore ? '+' : '');
  useEffect(() => {
    const page = pageRef.current, tiles = tilesRef.current;
    if (!page || !tiles || framed || !artOn) return;
    let frame = 0, pending: HTMLImageElement | null = null;
    const run = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const art = page.querySelector<HTMLElement>(':scope > .nt-art'), image = page.querySelector<HTMLImageElement>(':scope > .nt-art > img[data-current]');
        const labels = [...tiles.querySelectorAll<HTMLElement>('.nt-tile-label')];
        if (image && !image.complete && pending !== image) { pending = image; image.addEventListener('load', run, { once: true }); return; }
        const inks = art && image ? measureInks(art, image, labels) : null;
        // A picture that cannot be read keeps its catalog average; with neither, the label keeps the safe default (white ink and a firm shadow).
        const fallback = inkFromColor(artwork.averageColor);
        for (const label of labels) {
          const look = inks?.get(label), ink = look?.ink ?? fallback, tile = label.parentElement; if (ink) label.dataset.ink = ink; else delete label.dataset.ink;
          // where neither ink reads by itself: a soft shade behind the words only, as strong as they need (labelInk.ts labelShade)
          if (tile) { if (look?.shade) { tile.dataset.shade = look.ink; tile.style.setProperty('--nt-shade', String(look.shade)); tile.style.setProperty('--nt-words', `${Math.round(look.width)}px`); } else { delete tile.dataset.shade; tile.style.removeProperty('--nt-shade'); tile.style.removeProperty('--nt-words'); } }
        }
      });
    };
    run();
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(run) : null;
    observer?.observe(page);
    return () => { cancelAnimationFrame(frame); observer?.disconnect(); };
  }, [decoded.src, framed, artOn, tileSignature, artwork.averageColor]);
  // a theme's credit stays readable over any part of its picture (creditInk.ts)
  useCreditInk(pageRef, decoded.src, !framed && artOn && artwork.id.startsWith('template:'));

  return <div ref={pageRef} className="nt-page" data-art={artOn ? 'on' : 'off'} data-style={framed ? 'framed' : 'full'} data-glass={!framed && artOn ? 'true' : undefined} data-blank={!hasStack ? 'true' : undefined} data-resumed={resumed || undefined} data-composer={composerOn || undefined} data-band-going={bandGoing || undefined} data-menu={menuNow > 0 || undefined} data-ai={ai || undefined} data-scene={`${tab.id}:home`} style={{ '--nt-band-room': bandRoom ? `${bandRoom + 32}px` : '0px', ...(!framed && bandPush ? { '--nt-band-push': `${bandPush}px` } : {}), ...(ai ? { '--nt-panel-inset': `${panelInset}px` } : {}) } as CSSProperties}>
    {showFrame && <div className="nt-glow" data-leaving={leaving || (yielded ? true : undefined)} aria-hidden="true" style={{ '--g1': artColors[0], '--g2': artColors[1] ?? artColors[0], '--g3': artColors[2] ?? artColors[0] } as CSSProperties} />}
    {!framed && artMounted && <ArtLayer decoded={decoded} reduced={reduced} leaving={leaving} live={live} themeLive={themeLive} />}
    {/* 14.9: while a picture moves under the page, the glass over it shows the still blurred once (FrozenGlass.tsx), not the moving picture re-blurred every frame */}
    {!framed && artMounted && artOn && decoded.src && (themeLive || live) && <FrozenGlass page={pageRef} src={decoded.src} position={decoded.artwork.objectPosition} />}
    {(!framed || !artOn) && <div className="nt-full-art-controls">{artControls}</div>}
    {/* a theme's picture is credited as a painting is (THEME-DESIGN-STUDY P5): "<title> · Acira, <month year>", one quiet line at the bottom left; it belongs to the picture, so it shows
        only while a theme's picture is the full new-tab picture, and has no switch of its own */}
    {!framed && artOn && artwork?.id.startsWith('template:') && templateNamed(artwork.id.slice(9)) && <Credit artwork={artwork} theme={t('themes.credit', { when: themeMade(templateNamed(artwork.id.slice(9))!.made, currentLocale()) })} face={nameFace(artwork.id.slice(9))} />}
    {/* The band (Beta 14): one card at a time at the TOP of the page, in a layer over it (the usage notice first, then announcements; newtab/band/types.ts). It is first in the reading and tab order, as it was in the stack. */}
    {hasStack && <div className="nt-band-top"><NoticeBand dispatch={dispatch} reduced={reduced} navigate={onNavigate} noelOn={state.settings.noelOn === true} privateTab={privateMode} quiet={resumed} onRoom={onBandRoom} /></div>}
    {hasStack && <div ref={layout} className="nt-scroll" style={ai ? {...stackStyle,...insetStyle} : stackStyle}><div className="nt-stack">
      {modules.workspace && <header className="nt-workspace-heading" aria-label={t("frostworkspace.workspace")}>
        <div className="nt-workspace-title"><span className="nt-workspace-glyph" aria-hidden="true"><WorkspaceGlyph icon={workspaceIcon(workspace || {name:''})} /></span><h1><bdi>{profilesAsSpaces(state) && profile ? profile.name : workspace ? workspaceName(workspace, t('workspaces.main')) : t('workspaces.main')}</bdi></h1></div>
        <div className="nt-workspace-actions">
          <button type="button" className="nt-workspace-profile" data-popup-trigger data-rank={identityRank || undefined} title={identityTitle(profile?.name || t('ntp.defaultName'), identityRank)} aria-label={identityLabel(t('local.profileSwitch',{name:profile?.name || t('ntp.defaultName')}), identityRank)} onClick={event=>popup('profile',event.currentTarget)}>{identityRank && profile ? <NewTabIdentity profile={profile} rank={identityRank} hat={state.settings.noelOn === true} /> : state.settings.noelOn === true ? <i className="noel-hatted" style={NT_HAT}><ProfileAvatar profileId={profile?.id} name={profile?.name || t('ntp.defaultName')} color={profile?.color || '#6b7280'} avatar={profile?.avatar} picture={profile?.picture} size={28} /><NoelHat /></i> : <ProfileAvatar profileId={profile?.id} name={profile?.name || t('ntp.defaultName')} color={profile?.color || '#6b7280'} avatar={profile?.avatar} picture={profile?.picture} size={28} />}<ProfileDot profileId={profile?.id} /></button>
          <AuraTip owed={auraOwed} reduced={reduced} rank={feedbackView.rank} />
        </div>
      </header>}

      {showHead && <header className="nt-head nt-vapor" style={step(0)}>
        {modules.mark && <BrandLogo mark size={24} className="nt-logo" />}
        {nameInHead && <h1 className="nt-title"><bdi>{profile!.name}</bdi></h1>}
      </header>}
      {modules.search&&<>
      <form ref={box} onPointerDown={event => { if (ai && event.target instanceof HTMLInputElement && !event.target.value.trim()) setTryOpen(true); }} className={ai ? 'nt-search nt-vapor acira-box au' : 'nt-search nt-vapor'} data-glass={(ai && glassBox) || undefined} data-ai={(ai && aiMode) || undefined} data-try={(ai && trySuggestions && tryOpen && !draft.value.trim()) || undefined} data-composer={composerOn ? phaseNow : undefined} data-menu={menuNow > 0 || undefined} data-scrolls={composerBoxNow?.scrolls || undefined} style={composerBoxNow ? { ...step(0), height: boxHeightNow! + menuNow, marginBottom: -menuNow, '--nt-row1': `${composerBoxNow.row1}px` } as CSSProperties : step(0)} onSubmit={submit} onCompositionStart={() => { composing.current = true; }} onCompositionEnd={() => { composing.current = false; }}>
        {state.settings.noelOn === true && <NoelFx kind="ntp" />}
        {/* The browser's own search glyph; with the agent on it cross-fades to the Acira mark in Ask Acira (one AI mode, round 101). */}
        {ai ? <BoxLead ai={aiMode} /> : <EditorGlyph name="search" />}
        <AddressField centerWithin=".nt-search" inputRef={input} label={ai ? t('nt.boxPlaceholder') : t('nt.searchLabel')} describedBy={ai ? describedBy : undefined} keyShortcuts={ai ? 'Tab Shift+Tab Control+Enter Escape' : undefined} onComposition={aciraBox.composition}
          multiline={composerOn}
          onBoxKey={event => {
            if (composerOn) {
              const menus = controlsRef.current, key = event.key.toLowerCase();
              if (event.key === 'Escape' && menus?.isOpen()) { menus.close(); return true; }
              if (event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey && (key === 'm' || key === 'p')) { menus?.open(key === 'm' ? 'model' : 'posture'); return true; }
              if (lines > 1 && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) return false; // the arrows move the caret between the lines
            }
            if (!draft.value.trim() && ai && event.key === 'ArrowDown') { setTryOpen(true); return true; }
            if (event.key === 'Escape' && tryOpen) { setTryOpen(false); return true; }
            if (event.key === 'Enter' && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey && ai && aciraBox.intent.sensitive && !boxArrowed.current) { submit(event as unknown as FormEvent); return true; }
            return boxKey(event, aciraBox, draft.value, { run: mode => { if (isAiMode(mode)) runAi(mode); }, arrowed: boxArrowed });
          }}
          value={draft.value} onChange={(value, inputType) => { setTryOpen(false); aciraBox.onInput(value, inputType); boxArrowed.current = false; if (boxNotice && !value.trim()) setBoxNotice(''); draft.edit(value); const field = searchField(value); if (field) suggest?.change(field, inputType); }} onFocus={() => { draft.onFocus(); const field = searchField(draft.value); if (field) suggest?.focus(field); }} onBlur={event => { setTryOpen(false); draft.onBlur(); suggest?.blur(event); }} onViewBlur={suggest?.viewBlur} popupTrigger={Boolean(suggest?.enabled && draft.value.trim())} suggestionOpen={Boolean(suggest?.open)} suggestionListId={suggest?.listId} activeSuggestionId={suggest?.activeId} onSuggestionKeyDown={suggest?.enabled ? (event => (composerOn && lines > 1 && (event.key === 'ArrowUp' || event.key === 'ArrowDown') ? false : suggest.key(event))) : undefined} style="acira" reducedMotion={reduced} speed={1} searchEngine={state.settings.searchEngine} placeholder={boxNarrow ? t('nt.search') : ai ? t('nt.boxPlaceholderShort') : t('nt.placeholder')} onModifiedEnter={(value, newTab) => {
          if (newTab) { const target = resolveNavigation(value, state.settings.searchEngine, state.settings.searchProviders ?? undefined, state.websiteLanguage); if (!target.error) dispatch({ type: 'tab.new', url: target.url, ...(carriesHttpsFirst(target, target.url) ? { httpsFirst: true } : {}) }); } else onNavigate(value);
        }} />
        {/* The browser's own trailing side, exactly (the engine and Ctrl L at rest, the submit square once there is text). Ask Acira only adds the word that says where Enter goes,
            before the square (it grows in and goes out). No Tab hint here (it lives in the suggestions, as the last row), no Enter or Esc keycap (round 101 G1-G4). */}
        {ai && <BoxAiWord on={aiMode} model={boxModel} reduced={reduced} />}
        {composerOn && <ComposerControls handle={controlsRef} choice={agentChoice} hasModel={boxModel} tabs={attachable} draft={draft.value} forced={cardForced} onForce={setCardForced} onConnect={() => runAiRef.current('ask')} onManage={() => openSettings(state, dispatch, { section: 'Model' })} onRules={() => openSettings(state, dispatch, { section: 'Rules' })} tasks={NEW_TAB_STARTERS} onTask={prompt => { aciraBox.onInput(prompt, 'insertText'); draft.edit(prompt); setBoxNotice(''); }} onRoom={setMenuRoom} onDone={() => input.current?.focus({ preventScroll: true })} onOpen={() => suggestRef.current?.leave()} />}
        {draft.value.trim() || composerOn
          ? <button className="nt-submit" type="submit" disabled={composerOn && !draft.value.trim()} aria-label={aiMode ? (boxModel ? t('nt.boxAsk') : t('nt.boxConnect')) : t('nt.submit')}>{composerOn || aiMode ? <Icon name="up" size={20} /> : <PreviewIcon icon={ArrowRight} size={14} />}</button>
          : <span className="nt-hint" aria-hidden="true"><span>{engineName}</span><span className="nt-key">{formatShortcut('Ctrl L')}</span></span>}
        {ai && <BoxSpeech box={aciraBox} engine={engineName} describedBy={describedBy} />}
        {/* Focused and empty, after a click or Down: up to 3 quiet starter rows under the box (90-target-design §12); never at rest. */}
        {ai && trySuggestions && tryOpen && !draft.value.trim() && <div className="acira-panel nt-box-try" role="listbox" aria-label={t('nt.tryAcira')} onPointerDown={event => event.preventDefault()}>
          <div className="acira-menu-label nt-box-try-label" aria-hidden="true">{t('nt.tryAcira')}</div>
          {/* BOX-6: with a model a row runs the starter (as the setup card's starters do); without one there is one row, "Connect your AI to use Acira", which opens the panel where the AI is connected. */}
          {boxModel
            ? NEW_TAB_STARTERS.map(starter => <div key={starter.label} role="option" aria-selected={false} tabIndex={-1} className="acira-menu-row nt-box-try-row" title={starter.prompt} onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.click(); }} onClick={() => { aciraBox.onInput(starter.prompt, 'insertText'); draft.edit(starter.prompt); setBoxNotice(''); setTryOpen(false); runAiRef.current('ask'); }}>
              <span className="acira-menu-icon" aria-hidden="true"><AgentGlyph className="nt-box-try-glyph" /></span><span className="acira-menu-title">{starter.label}</span>
            </div>)
            : <div role="option" aria-selected={false} tabIndex={-1} className="acira-menu-row nt-box-try-row nt-box-try-connect" onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.click(); }} onClick={() => { setTryOpen(false); void (window as Window & { aciraAgentic?: { toggle?: () => Promise<boolean> } }).aciraAgentic?.toggle?.(); }}>
              <span className="acira-menu-icon" aria-hidden="true"><AgentGlyph className="nt-box-try-glyph" /></span><span className="acira-menu-title">{t('nt.boxConnectToUse')}</span>
            </div>}
        </div>}
      </form>
      {boxNotice && <p className="nt-box-note" role="status">{boxNotice}</p>}
      </>}

      {showTiles && <nav ref={tilesRef} className="nt-tiles nt-vapor" style={step(1)} aria-label={t('nt.quickLinks')}>
        {quick.map((item) => <button type="button" className="nt-tile" key={item.key} title={`${item.title} · ${item.url}`} onClick={(event) => open(event, item.url)} onAuxClick={(event) => open(event, item.url)}>
          <span className="nt-tile-icon"><TileIcon url={item.url} title={item.title} favicon={savedPageIdentity(item.url, state).favicon || siteIcon(item.url)} /></span><span className="nt-tile-label"><bdi>{siteIdentity(item.url).icon ? siteIdentity(item.url).label : tileLabel(item.title, item.url)}</bdi></span>
        </button>)}
        {showMore && <button type="button" className="nt-tile nt-more" title={moreView === 'history' ? t('nt.allHistory') : t('nt.allBookmarks')} onClick={() => (moreView === 'history' ? openWorkspacePage('history', state, dispatch) : selectWorkspaceView('bookmarks', state, dispatch))}><span className="nt-tile-icon nt-more-glyph" aria-hidden="true"><PreviewIcon icon={ArrowRight} size={16} /></span><span className="nt-tile-label"><bdi>{moreView === 'history' ? t('nt.allHistory') : t('nt.allBookmarks')}</bdi></span></button>}
      </nav>}
      {framed && <motion.div className="nt-frame-wrap" data-leaving={leaving || (yielded ? true : undefined)} aria-hidden={!artOn || yielded || undefined} inert={!artOn || yielded || undefined}
        initial={reduced||resumed?false:{gridTemplateRows:'0fr',opacity:0,filter:'blur(4px)'}}
        animate={{gridTemplateRows:artOn&&!yielded?'1fr':'0fr',opacity:artOn&&!yielded?1:0,filter:artOn&&!yielded?'blur(0px)':'blur(4px)',scale:artOn&&!yielded?1:.985,marginTop:artOn&&!yielded?12:0,marginBottom:artOn&&!yielded?0:-20}}
        transition={{duration:reduced?0:.52,ease:[.16,1,.3,1]}}>
        <figure className="nt-figure">
          <div className="nt-frame nt-vapor" style={step(2)}>
            <ArtLayer decoded={decoded} reduced={reduced} leaving={leaving} framed live={live} themeLive={themeLive} />
            {artLoading && <span className="nt-art-loading" aria-hidden="true"><DotMatrix size={24} reducedMotion={reduced} /></span>}
          </div>
          <Credit artwork={artwork} controls={artOn ? artControls : undefined} caption={prefs.caption} />
        </figure>
      </motion.div>}
    </div></div>}
    {/* Report a bug (Beta 14 E1; founder's notes 17 Nov, A2): a bare glyph in the bottom corner of the page, no circle. Only where reports can go, never in a private tab. */}
    {feedbackAvailable && <button type="button" className="nt-feedback" data-popup-trigger title={t('feedback.entry')} aria-label={t('feedback.entry')} aria-haspopup="dialog" onClick={event=>popup('feedback',event.currentTarget)}><BugGlyph size={18} /></button>}
  </div>;
}

type DecodedPicture = { artwork: CatalogArtwork; src: string; fallback?: boolean };
type Seen = DecodedPicture & { owner: string };
/** How a page's first picture came to be: its own tab's last decoded one ('own': nothing to fade, it is already right) or the one the page it replaced was showing
 *  ('carried': the page starts from that, and crossfades to its own once that is decoded, on the workspace length, so a switch never lands on an empty, dark ground). */
type Seed = 'own' | 'carried';
/** Decoded pictures per tab (a tab shows its own picture on its first frame when it comes back) and the one last on screen (the page a switch lands on starts from it). Small and in memory only. */
const seenByTab = new Map<string, Seen>();
let lastSeen: Seen | null = null;
/** The decoded images themselves are kept for a few pictures, so a page that returns to one paints it on its first frame without decoding it again. */
const held = new Map<string, HTMLImageElement>();
const remember = (tabId: string, picture: Seen, image?: HTMLImageElement) => {
  seenByTab.delete(tabId); seenByTab.set(tabId, picture); lastSeen = picture;
  if (seenByTab.size > 24) seenByTab.delete(seenByTab.keys().next().value as string);
  if (image) { held.delete(picture.src); held.set(picture.src, image); if (held.size > 8) held.delete(held.keys().next().value as string); }
};
/** Fetch and decode offscreen; one commit changes both the picture and its attribution. Effect cleanup rejects late generations. */
function useDecodedArtwork(candidate: CatalogArtwork | null, initial: CatalogArtwork, framed: boolean, enabled: boolean, owner: string, tabId: string, hold = false) {
  const [shown, setShown] = useState<DecodedPicture & { previous: DecodedPicture | null; owner: string; seed?: Seed; crossfade?: boolean }>(() => {
    // 14.10: a theme's picture is carried only to a page that shows that theme: once the theme is off, a page waiting for a collection picture (slow or offline) never keeps it
    const fits = (seen: Seen | undefined | null) => Boolean(seen) && seen!.owner === owner && (!seen!.artwork.id.startsWith('template:') || seen!.artwork.id === initial.id);
    const own = seenByTab.get(tabId), from = !enabled ? null : fits(own) ? own! : fits(lastSeen) ? lastSeen : null;
    return from ? { artwork: from.artwork, src: from.src, fallback: from.fallback, previous: null, owner, seed: from === own ? 'own' : 'carried' } : { artwork: initial, src: '', previous: null, owner };
  });
  const [answer, setAnswer] = useState({ key: '', failed: false });
  const [attempt, setAttempt] = useState(0);
  const sameOwner = shown.owner === owner;
  const target = hold ? null : candidate ?? (sameOwner && shown.src ? null : initial);
  const source = target ? framed && target.thumb ? target.thumb : target.src : '';
  const key = owner + '|' + source + '|' + attempt;
  useEffect(() => {
    if (!enabled || !target || !source) return;
    let alive = true, decodedImage: HTMLImageElement | undefined;
    const decode = (src: string) => new Promise<string>((resolve, reject) => {
      const image = new Image(); image.decoding = 'async';
      image.onload = () => { void image.decode().then(() => { decodedImage = image; resolve(src); }, reject); };
      image.onerror = () => reject(Error('Image unavailable'));
      image.src = src;
    });
    void (async () => {
      try {
        let src: string;
        try { src = await decode(source); }
        catch (error) { if (source === target.src) throw error; src = await decode(target.src); }
        if (!alive) return;
        // The same picture again (a page that started from it) changes nothing on screen: no new layer, no fade. Another one replaces the seed, and a carried seed leaves on the workspace length (crossfade).
        setShown(old => { const swap = old.owner !== owner || old.src !== src; return { artwork: target, src, owner, previous: old.owner !== owner ? null : old.src && old.src !== src ? { artwork: old.artwork, src: old.src } : old.previous, ...(swap ? { crossfade: old.owner === owner && old.seed === 'carried' } : { seed: old.seed, crossfade: old.crossfade }) }; });
        remember(tabId, { artwork: target, src, owner }, decodedImage);
        setAnswer({ key, failed: false });
      } catch {
        if (!alive) return;
        // Initial offline fallback only. A failed replacement never discards a ready painting or changes its caption.
        if (!sameOwner || !shown.src) try { const src = await decode(fallbackArt); if (alive) setShown({ artwork: { id: 'dunes', name: '', src, alt: initial.alt }, src, previous: null, owner, fallback: true }); } catch { /* keep the page ground */ }
        if (alive) setAnswer({ key, failed: true });
      }
    })();
    return () => { alive = false; };
  }, [source, key, enabled]); // Metadata belongs to the source captured by this request.
  useEffect(() => { if (!shown.previous) return; const timer = window.setTimeout(() => setShown(old => ({ ...old, previous: null })), 420); return () => clearTimeout(timer); }, [shown.previous]);
  return { ...(sameOwner ? shown : { artwork: initial, src: '', previous: null, fallback: false, seed: undefined as Seed | undefined, crossfade: false }), loading: enabled && Boolean(source) && answer.key !== key, failed: enabled && answer.key === key && answer.failed, retry: () => setAttempt(value => value + 1) };
}

/** Both layers are already decoded; the preceding layer stays underneath until the new one settles. */
function ArtLayer({ decoded, reduced, leaving, framed, live, themeLive }: { decoded: ReturnType<typeof useDecodedArtwork>; reduced: boolean; leaving?: boolean; framed?: boolean; live?: { video: OwnVideo; playOnBattery: boolean } | null; themeLive?: TemplateLoop | null }) {
  const { artwork, src, previous, seed, crossfade } = decoded;
  // a theme's loop leaves with its own picture: under the one that replaces it, never over it (ui/liveWallpaper.ts drawLoops)
  const { under, leaving: goes, now } = useDrawnLoops(src, live ? null : themeLive ?? null);
  return <div className="nt-art" data-state={src ? 'ready' : 'loading'} data-seeded={seed} data-crossfade={crossfade || undefined} data-framed={framed || undefined} data-leaving={framed ? undefined : leaving} data-reduced={reduced || undefined} style={{ '--nt-art-position': artwork.objectPosition || '50% 50%', '--nt-art-color': artwork.averageColor || 'transparent' } as CSSProperties}>
    {previous && <img className="nt-art-previous" src={previous.src} alt="" aria-hidden="true" decoding="sync" draggable={false} style={{ objectPosition: previous.artwork.objectPosition }} />}
    {previous && under && <ThemeLive key={under.key} loop={under.loop} reduced={reduced} active={under.active} />}
    {src && <img key={src} data-current src={src} alt={artwork.alt} decoding={seed ? 'sync' : 'async'} draggable={false} />}
    {src && live && <LiveVideo key={live.video.id} video={live.video} playOnBattery={live.playOnBattery} reduced={reduced} />}
    {goes && <ThemeLive key={goes.key} loop={goes.loop} reduced={reduced} active={goes.active} />}
    {now && <ThemeLive key={now.key} loop={now.loop} reduced={reduced} active={now.active} />}
  </div>;
}

/** Bounded two-line attribution; its wrapped top-layer tooltip never changes the figure's geometry. */
export function Credit({ artwork, controls, caption = true, theme, face }: { artwork: CatalogArtwork; controls?: ReactNode; caption?: boolean; theme?: string; face?: CSSProperties }) {
  const away = useSheetStands();   // "Make it yours" lies over this line: it steps back until the sheet leaves
  const { title, byline: painted, museum } = artworkCaption(artwork), byline = theme ? [theme] : painted;
  const id = useId(), text = useRef<HTMLSpanElement>(null), tip = useRef<HTMLDivElement>(null), timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const full = [title, byline.join(' · '), museum].filter(Boolean).join('\n');
  const hide = () => { clearTimeout(timer.current); tip.current?.hidePopover(); };
  useEffect(() => hide, []);
  const show = () => {
    const node = tip.current, anchor = text.current; if (!node || !anchor || !full) return;
    // The house tooltip (.t-tip, placed by its centre) opens over the caption itself: its text lands exactly on the caption's
    // text (8px padding) and unfolds downward into the free margin, so it never covers the painting unless the window is too short.
    if (!node.matches(':popover-open')) node.showPopover();
    // Never wider than the caption cell (plus its 8px pad each side), so the tooltip never lands on the Another image / Collection buttons beside it.
    const rect = anchor.getBoundingClientRect(); node.style.maxWidth = `${Math.min(560, innerWidth - 16, Math.max(240, rect.width + 16))}px`;
    const w = node.offsetWidth, h = node.offsetHeight;
    node.dataset.side = 'below';
    node.style.left = `${Math.max(8 + w / 2, Math.min(rect.left - 8 + w / 2, innerWidth - 8 - w / 2))}px`;
    node.style.top = `${Math.max(8 + h / 2, Math.min(rect.top - 8 + h / 2, innerHeight - 8 - h / 2))}px`;
  };
  return <figcaption className={`nt-credit nt-vapor${theme ? ' nt-credit-theme' : ''}`} data-caption={caption || undefined} data-away={away || undefined} style={step(3)}>
    <span ref={text} className="nt-credit-text" tabIndex={caption ? 0 : -1} aria-label={full} aria-describedby={id} aria-live="polite" hidden={!caption} onPointerEnter={() => { timer.current = setTimeout(show, 500); }} onPointerLeave={() => { clearTimeout(timer.current); if (document.activeElement !== text.current) hide(); }} onFocus={show} onBlur={hide} onKeyDown={event => { if (event.key === 'Escape') { event.stopPropagation(); hide(); } }}>
      {/* dir="auto": an English title in an Arabic interface is cut at its end ("Wheat Field with Cypr…"), not its start ("…t Field
          with Cypresses"); new-tab-page.css keeps it on the interface's side. */}
      <span className="nt-credit-title" dir="auto" style={face}><bdi>{title}</bdi></span>
      {byline.length > 0 && <span className="nt-credit-meta" dir="auto"><bdi>{byline.join(' · ')}</bdi></span>}
    </span>
    <div ref={tip} id={id} className="t-tip nt-credit-tip" popover="manual" role="tooltip"><strong>{title}</strong>{[byline.join(' · '), museum].filter(Boolean).map(line => <span key={line}>{line}</span>)}</div>
    {controls}
  </figcaption>;
}
