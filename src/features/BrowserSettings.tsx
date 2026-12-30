import { NativeNetworkSettings } from "./NativeNetworkSettings";
import { usePageRowMotion } from "./settings/pageRowMotion";
import { noteSettingsSection } from './metrics/noteUse';
import { holdsCommandKey } from '../ui/commandKeys';
import { useRangeDraft } from "../ui/useRangeDraft";
import "../styles/native-network.css";
import { PageZoomControls } from "../components/PageZoomControls";
import { MenuCustomizer } from "../components/MenuCustomizer";
import { useState, useRef, useLayoutEffect, useEffect, useMemo } from "react";
import { artworkCollections, collectionPreview } from "../ui/artworkCollections";
import { NewTabSettings } from "./NewTabSettings";
import { type MiniLayout } from "./settings/ChoiceCards";
import { Segmented } from "../components/Segmented";
import { noelPrefs, noelSnowChoices, shownNoelSnow } from "../season/noelSettings";
import { tabSizeOf, type TabSize } from "../runtime/tabSize";
import { animationSpeedOf } from "../ui/sharedMotion";
import { onSettingsTarget, raiseSettingsIntent, settingsDestination, settingsIntentSection, settingsView, settingsViewKey, takeSettingsTarget } from "../ui/settingsView";
import { toolbarLayout, toolbarLayoutPatch } from "../runtime/toolbarLayout";
import { formatShortcut, isLinux, isMac, isWindows } from "../ui/platform";
import { WindowGlassRow } from "./settings/WindowGlassRow";
import { MoveTabsRow, PreviewSizeRow } from "./settings/MovingRows";
import { newTabInFrontKeys, paletteModifierKey } from "../ui/paletteTarget";
import { matchesSystemTheme, systemThemeActions, useSystemTheme } from "../ui/systemTheme";
import { shortcutFor } from "../ui/shortcutKeys";
import { toolbarVisibilityItems } from "../ui/toolbarMenu";
import { resetToolbarItems } from "../ui/toolbarPrefs";
import { effectiveView, seamlessEdgesOf, sidebarHeldOpenIn, windowViews, type WindowView } from "../runtime/windowView";
import { windowViewDetail, windowViewName } from "../ui/windowViewText";
import { closedBlock, hideToolbarBlock, unavailableViews } from "./settings/layoutAvailability";
import { setTabsLayout, shownView, tabsLayoutOf } from "../ui/sidebarMode";
import { sidebarOn } from "../runtime/shelf";
import { miniRailOn } from "../runtime/miniSidebar";
import { SidebarGroups, SwitchingTabs } from "./settings/panels/sidebar";
import { SeamlessSideRow } from "./settings/SidebarRows";
import type {
  BrowserAction,
  BrowserSnapshot,
  Settings,
} from "../runtime/types";
import { ColourEditor } from "./settings/colourEditor/ColourEditor";
import { readNewTabPreferences } from "../ui/newTabPreferences";
import { ThemeSwatches } from "../components/AppearanceControls";
import { ownedThemes, templateNamed } from "../templates/catalog";
import { EditorGlyph, type EditorIconName } from "../components/EditorGlyph";
import { AciraGlyph, type AciraGlyphName } from "../components/AciraGlyphs";
import { BrandLogo } from "../components/BrandLogo";
import { ContentTransition } from "../components/ContentTransition";
import { runtime } from "../runtime/client";
import { AppIconRow } from "./settings/AppIconRow";
import { ContentFilterControls, FilterListSettings, ImportPanel, ProfileCleanup, ProtectionGroup } from "./BrowserData";
import { useNewTabPreferences, defaultArtwork } from "../ui/newTabPreferences";
import { appearanceLookChanged, appearanceResetPatch, newTabChanged } from "./settings/changed";
import { SettingsSearch } from "./settings/SettingsSearch";
import { sectionName } from "./settings/passwordsName";
import {
  Select,
  SettingCrossLink,
  SettingsHomeContext,
  SettingGroup,
  SettingNote,
  SettingAct,
  SettingRow,
  SettingsNavContext,
  Switch,
  pressRowSwitch,
} from "./settings/controls";
import { revealSetting } from "./settings/jump";
import { AppearanceModeRow } from "./settings/AppearanceModeRow";
import { TabLayoutRow } from "./settings/TabLayoutRow";
import { isOwnFinish } from "../runtime/ownColours";
import { profileColorFor } from "../runtime/profileColors";
import { Behind, Front, Hero, HeroName, Inside, Ring, WindowChoice } from "./settings/look/Look";
import { PageGround } from "./settings/look/PageGround";
import { MiniWindow, nowDark, paintingAt, usePainting } from "./settings/look/Window";
import { EngineMark } from "./settings/look/EngineMark";
import { NewTabParts } from "./settings/look/NewTabParts";
import { ProfileAvatar } from "./accounts/profileModel";
import { syncWords } from "./accounts/accountLine";
import { Sign } from "./agent-ui/Sign";
import { SettingsViewContext } from "./settings/draft";
import { DefaultBrowserRow } from "./settings/DefaultBrowserRow";
import {
  findSetting,
  settingsRegistry,
  settingsSections,
  type SettingsContext,
  type SettingsEntry,
} from "./settings/registry";
import { settingsPanels } from "./settings/panels";
import { AciraSettingsSlot, aciraSettingsAvailable, aciraSettingsPage, aciraSettingsPageFor } from "./settings/AciraAgentSettings";
import { useAgentTarget } from "./settings/agentTarget";
import { aciraSwitchAvailable } from "./settings/aciraAvailable";
import { AGENT_SETTINGS_LABEL, AgentSwitchSection, agentSwitchLede } from "./settings/AgentSwitchSection";
import { useAgentEnabled } from "./settings/agentSwitch";
import { useAgentState } from "./newtab/AgentNewTabComposer";
import { useFeedbackView } from "../runtime/feedback";
import { useAccountView } from "../runtime/account";
import { useSyncView } from "../runtime/sync";
import { isFirstChoicePending } from "./account/firstSyncFlow";
import MemorySaverPanel from "./settings/panels/memory-saver";
import { PerformanceMeter } from "./settings/PerformanceMeter";
import RewindPanel from "./settings/panels/rewind";
import { SidePanelSettings } from "./settings/SidePanelSettings";
import { AntiTracking, Passkeys, PhishingLists, PhishingProtection, SafeBrowsing } from "./settings/panels/anti-tracking";
import { Updates } from "./settings/panels/updates";
import { MotionPicture, SolidPicture } from "./settings/look/Pictures";
import SearchSuggestionsPanel from "./settings/panels/search-suggestions";
import SearchImagesPanel from "./settings/panels/search-images";
import { ClearData, Cookies, Https, ListUpdates, Overview, Usage } from "./settings/panels/privacy";
import SitePermissionsPanel from "./settings/panels/site-permissions";
import SiteScriptsPanel from "./settings/panels/site-scripts";
import ZapPanel from "./settings/panels/zap";
import { PrivacyModeDetails, PrivacyModeSwitch } from "./settings/panels/privacy-mode";
import { SecuredSettings } from "./workspaces/SecuredSettings";
import { ProfileScope, scopedSetting } from "./settings/ProfileScope";
import {currentSearchProviders,sharedProvidersConfigured} from '../ui/searchSettings';
import { useIslandTold } from './island/islandStore';
import "./browser-settings.css";
import "../styles/neutral-primary.css";
import "./settings/settings.css";

import { t as tr, translateText, type MessageId } from '../i18n';
type Props = {
  state: BrowserSnapshot;
  dispatch: (a: BrowserAction) => void;
  onNavigate?: (url: string) => void;
};

const sectionGlyphs: Record<string, AciraGlyphName> = {
  Appearance: "appearance",
  Layout: "layout",
  Sidebar: "sidebar",
  Profiles: "profile",
  Account: "account",
  Tabs: "tabs",
  "New tab": "empty",
  Search: "search",
  Privacy: "privacy",
  Protection: "protection",
  Accessibility: "accessibility",
  "Import & export": "transfer",
  // Round 2 (A): the sections that fell back to filled icons, drawn in the same stroke family.
  Extensions: "extensions",
  Downloads: "download",
  Passwords: "passwords",
  Shortcuts: "shortcuts",
  "Web apps": "webApps",
  Connection: "connection",
  About: "about",
};
const panelIcons: Record<string, EditorIconName> = {};

/** Window opacity: the same algorithm as the Appearance popup's slider (ui/useRangeDraft.ts, D145): the handle and the number follow the pointer from local state, one change leaves per painted frame,
 *  the last value is published on release / key up / blur / unmount, and the store's answer arriving during a drag never moves the handle. */
function GlassOpacityControl({
  value,
  disabled,
  onChange,
}: {
  value: number;
  disabled: boolean;
  onChange: (value: number) => void;
}) {
  const { value: draft, bind } = useRangeDraft(value, onChange);
  return (
    <label className="st-range">
      <input
        className="st-range-input"
        aria-label={tr("appearancecontrols.windowOpacity")}
        type="range"
        min="40"
        max="100"
        step="1"
        value={draft}
        disabled={disabled}
        style={
          { "--fill": `${((draft - 40) / 60) * 100}%` } as React.CSSProperties
        }
        {...bind}
      />
      <span>{draft}%</span>
    </label>
  );
}

const navSections = (() => {
  const extra = [
    ...new Set(settingsPanels.map((panel) => panel.section)),
  ].filter((name) => !(settingsSections as readonly string[]).includes(name));
  return [
    ...settingsSections.filter((name) => name !== "About"),
    ...extra,
    "About",
  ];
})();
/** The sidebar reads as three groups: who you are, how you browse, and everything else (About last). */
/** The Acira group is ONE item, on or off: "Acira's agent" (the page with the switch). Its sixteen pages open from the list on that page, never as rows of this sidebar. */
const navGroupsFor = (agentOn: boolean) => {
  const you = ["Profiles", "Account", "Appearance", "Layout", "Sidebar", "Tabs", "New tab"], browsing = ["Search", "Privacy", "Protection", "Connection", "Passwords", "Downloads", "Extensions"];
  const take = (names: string[]) => names.filter((name) => navSections.includes(name));
  const placed = new Set([...you, ...browsing]);
  const rest = navSections.filter((name) => !placed.has(name) && name !== "About");
  return [
    { title: "You", items: take(you) },
    { title: tr("browsersettings.browsing"), items: take(browsing) },
    /* 96 §4.9: Acira's own pages (the agent view draws their rows over the page; ./settings/AciraAgentSettings.tsx). Only where the agent runs. */
    ...(aciraSwitchAvailable() ? [{ title: tr("browsersettings.acira"), items: [AGENT_SETTINGS_LABEL] }] : []),
    { title: tr("browsersettings.advanced"), items: [...rest, "About"] },
  ].filter((group) => group.items.length);
};
for (const panel of settingsPanels)
  if (panel.icon && !sectionGlyphs[panel.section])
    panelIcons[panel.section] = panel.icon;

/** The agent's pages are not rows of the sidebar: while one is open the entry "Acira's agent" stays lit, and the page is titled as the path to it (Settings texts print the same path). */
const navSelected = (label: string, section: string): boolean => section === label || (label === AGENT_SETTINGS_LABEL && Boolean(aciraSettingsPage(section)));
/** 14.11: the Account page is where Sync lives, so its row in the sidebar and its title say so ("Account and sync"); the section's id, its search entries and its links stay "Account". */
const engineNames = { google: "Google", duckduckgo: "DuckDuckGo", bing: "Bing" }; // i18n-ignore product names
/** The three of the shop that stand for it on Appearance. */
const SHOWN_THEMES = ["windfield", "neon-coast", "quiet-overgrowth"].flatMap((name) => templateNamed(name) ?? []);
const sectionTitle = (section: string, agentOn = false): string => section === "Account" ? tr("settings.accountAndSync") : sectionName(section, agentOn);
const agentPageTitle = (section: string): string => `${translateText(AGENT_SETTINGS_LABEL)} › ${translateText(section)}`;
const sectionLede: Record<string, string> = {
  [AGENT_SETTINGS_LABEL]: tr("aciraSettings.lede.agent"),
  Appearance: tr("settingslede.appearance"),
  Layout: tr("settingslede.layout"),
  Sidebar: tr("settingslede.sidebar"),
  Profiles: tr("settingslede.profiles"),
  Account: tr("settingslede.accountSync"),
  Tabs: tr("settingslede.tabs"),
  Connection: tr("settingslede.connection"),
  "New tab": tr("settingslede.newTab"),
  Search: tr("settingslede.search"),
  Privacy: tr("settingslede.privacy"),
  Protection: tr("settingslede.protection"),
  Accessibility: tr("settingslede.accessibility"),
  "Import & export": tr("settingslede.importExport"),
  Extensions: tr("settingslede.extensions"),
  Downloads: tr("settingslede.downloads"),
  Shortcuts: tr("settingslede.shortcuts"),
  "Web apps": tr("settingslede.webApps"),
  Languages: tr("settingslede.languages"),
  About: tr("settingslede.about"),
};

/** The line under a page's title, only where the drawing has one (22 Dec: the page is the drawing, one to one): the others are their title alone. `sectionLede` stays the page's description elsewhere. */
const drawnLede = (section: string, signedIn: boolean, aiAccount = false): string | undefined => {
  const id = ({ Profiles: "settingslede.profilesShort", "New tab": "settingslede.newTabPress", Passwords: "settingslede.passwordsShort", Extensions: "settingslede.extensionsShort",
    "Import & export": "settingslede.importExport", Shortcuts: "settingslede.shortcutsShort", "Web apps": "settingslede.webApps", ...(signedIn ? {} : { Account: aiAccount ? "settingslede.accountAi" : "settingslede.accountOut" }) } as Record<string, MessageId>)[section];
  return id && tr(id);
};

const profilePanels = settingsPanels.filter(
  (panel) => panel.section === "Profiles" && !panel.placed, // a placed panel is drawn by its page (Contributor badge: ProfileManager)
);

export function BrowserSettings({ state, dispatch }: Props) {
  const desktopTheme = useSystemTheme();
  const tab = state.tabs.find((tab) => tab.id === state.activeTabId)!,
    view = settingsView(settingsViewKey(tab));
  const [section, publishSection] = useState(view.section),
    [name, publishName] = useState(view.name),
    [query, publishQuery] = useState(view.query),
    [jump, setJump] = useState<{ entry: SettingsEntry; serial: number } | null>(
      null,
    ),
    [notice, setNotice] = useState(""),
    main = useRef<HTMLElement>(null);
  // R101 UI-1: the Acira group follows the agent switch (one row while off); a page of the agent that was open when it was switched off gives way to the row
  const agentOn = useAgentEnabled(), agentState = useAgentState();
  const navGroups = navGroupsFor(agentOn);
  useEffect(() => { if (!agentOn && aciraSettingsPage(section)) { setSection(AGENT_SETTINGS_LABEL); } }, [agentOn, section]); // eslint-disable-line react-hooks/exhaustive-deps
  const setSection = (value: string) => {
      noteSettingsSection(value);
      view.section = value;
      view.scrollTop = 0;
      publishSection(value);
      if (main.current) main.current.scrollTop = 0;
    },
    setName = (value: string) => {
      view.name = value;
      publishName(value);
    },
    setQuery = (value: string) => {
      view.query = value;
      publishQuery(value);
    };
  /** Until when a layout change is settling (see below); the scroll is not kept while it does. */
  const layoutSettles = useRef(0), scrollTrail = useRef<[number, number][]>([]);
  useLayoutEffect(() => {
    const node = main.current;
    if (!node) return;
    node.scrollTop = view.scrollTop;
    // The position is kept as it changes, not only when this page goes away (an element that has moved reports 0 by then).
    let restoring = true;
    const settled = requestAnimationFrame(() => { restoring = false; });
    // Heard on the document (a scroll does not bubble, but it can be captured): the page's box may be replaced while this view stays.
    const remember = (event: Event) => { const box = main.current; if (!restoring && event.target === box && box && performance.now() >= layoutSettles.current) { view.scrollTop = box.scrollTop; scrollTrail.current = [...scrollTrail.current.slice(-7), [performance.now(), box.scrollTop]]; } };
    document.addEventListener('scroll', remember, { capture: true, passive: true });
    return () => {
      cancelAnimationFrame(settled);
      document.removeEventListener('scroll', remember, { capture: true });
      if (node.isConnected && performance.now() >= layoutSettles.current) view.scrollTop = node.scrollTop;
    };
  }, [view]);
  // A switch that moves the toolbar or the tabs (the Tabs cards, the menu's Tabs row, Sidebar + address) makes the window lay out again,
  // and the page's box changes size for a moment: the browser pulls the scroll in, and nothing puts it back. For a moment after such a
  // change the kept position is not overwritten, and it is put back each time the page's size changes and once more when the moment ends.
  const layoutKey = `${state.settings.verticalTabs}|${state.settings.addressInSidebar}`, layoutSeen = useRef(layoutKey);
  useLayoutEffect(() => {
    if (layoutSeen.current === layoutKey) return;
    layoutSeen.current = layoutKey;
    // The browser's pull can come before this runs, so the position to keep is the last one that stood for a moment.
    const node = main.current, keep = scrollTrail.current.filter(([at]) => at < performance.now() - 300).at(-1)?.[1] ?? view.scrollTop;
    if (!node || !keep) return;
    layoutSettles.current = performance.now() + 1600;
    const put = () => { if (node.isConnected && node.scrollTop !== keep && node.scrollHeight - node.clientHeight >= keep) node.scrollTop = keep; view.scrollTop = keep; };
    const watch = typeof ResizeObserver === 'function' ? new ResizeObserver(put) : null;
    watch?.observe(node);
    for (const child of Array.from(node.children)) watch?.observe(child);
    const timer = window.setTimeout(() => { put(); watch?.disconnect(); layoutSettles.current = 0; }, 1600);
    return () => { window.clearTimeout(timer); watch?.disconnect(); };
  }, [layoutKey]);
  const s = {
      ...state.settings,
      reducedTransparency:
        state.userReducedTransparency ?? state.settings.reducedTransparency,
    },
    update = (patch: Partial<Settings>) =>
      dispatch({ type: "settings.update", patch });
  /** Where tabs and the address bar live: Along the top, In a sidebar, or Sidebar + address (ui/sidebarMode.ts). The miniatures below follow it. */
  const layoutChoice = tabsLayoutOf(s);
  const tabLayout: MiniLayout = layoutChoice === "top" ? "toolbar" : layoutChoice;
  const animationSpeed = animationSpeedOf(s);
  /** Noël, the opt-in Christmas theme (src/season/noelSettings.ts): what is saved, with the defaults for a value that is missing. */
  const noel = noelPrefs(s);
  /** A theme to choose between: one taken from the shop, one of your own, or one that is on. */
  const themesHere = Boolean(ownedThemes(s.themesOwned).length || s.ownThemes?.length || templateNamed(s.template));
  // 14.9: "None while Windows asks to reduce motion" only while it is the system's default; once the person has picked, the control is theirs (runtime/motion.ts).
  const osReducedMotion = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches && !s.reducedMotionChosen;
  const profile = state.browserProfiles.find(
    (item) => item.id === tab.browserProfileId,
  )!;
  const windowView = effectiveView(s, state.windowUi);
  /** "Hide the toolbar" has a row only where there is a toolbar to hide that Seamless does not already hide: tabs in a sidebar (not Sidebar + address), in Full, Compact or Focus. */
  const hideToolbarRow = layoutChoice === "sidebar" && windowView !== "seamless";
  /** Why the "Hide the toolbar" switch is off the table here (settings/layoutAvailability.ts), or null when it works. */
  const hideToolbarWhy = hideToolbarBlock(s, state.windowUi);
  /** Sidebar + address in Full holds its sidebar open, so Sidebar › Show sidebar has nothing to switch and is not listed (runtime/windowView.ts). */
  const sidebarClosable = !sidebarHeldOpenIn(s, state.windowUi);
  /** Beta 14 AJ: with Mini, a closed sidebar is a rail beside the page, so the rows about the edge that brings a hidden sidebar back are not listed (Seamless keeps them). */
  const miniRail = miniRailOn(s, state.windowUi);
  // Beta 14.4: About › Updates › Insider builds is drawn only for a profile it is offered to; search lists it only then.
  const settingsFeedback = useFeedbackView('settings'), insiderChannel = settingsFeedback.insider.channel.offered;
  const accountView = useAccountView('settings', state.activeBrowserProfileId), accountAvailable = accountView.available || accountView.signIn === true, accountSignedIn = accountView.signedIn, accountPassword = accountView.available && !accountView.keyless, accountComputers = accountView.computers === true, accountSecurity = accountView.security === true;
  // 14.11: Settings search lists the Sync rows only where the Account page draws them (the same view the page reads; asked for only while someone is signed in).
  const syncView = useSyncView(accountAvailable && accountSignedIn, state.activeBrowserProfileId).view, syncAvailable = syncView.available, syncLive = syncView.available && syncView.on && !isFirstChoicePending(syncView);
  // 14.11: the account follows the Insider pass while Settings is open (runtime/account.ts asks again on 'feedback-changed'). When it goes (the server said "revoked") while Account and sync is the page shown, the
  // page moves to Profiles, the row above it, instead of staying on a page with nothing to show. Only a change counts: a page that opens on Account before the first answer is not moved.
  const hadAccount = useRef(accountAvailable);
  useEffect(() => { if (accountAvailable) { hadAccount.current = true; return; } if (hadAccount.current && section === "Account") setSection("Profiles"); hadAccount.current = false; }, [accountAvailable]); // eslint-disable-line react-hooks/exhaustive-deps
  /** The settings, the profile's tabs switch and (when the address bar moves) the morph, in one step, so the card, the strip and the sidebar always agree (Appearance › Layout and Tabs share this). */
  const chooseTabLayout = (layout: MiniLayout) => setTabsLayout(state, dispatch, layout === "toolbar" ? "top" : layout);
  const toolbarItems = toolbarVisibilityItems(s, tab).filter(
    (item) => item.id !== "toolbarLayout" && item.id !== "bookmarksBar",
  );
  const [selectedZoomTab, setSelectedZoomTab] = useState(view.zoomTargetTabId);
  const zoomTabs = state.tabs.filter(
    (item) =>
      item.contentKind === "web" &&
      item.browserProfileId === tab.browserProfileId,
  );
  const zoomTarget =
    zoomTabs.find(
      (item) => item.id === (selectedZoomTab || state.windowUi.zoomTargetTabId),
    ) || zoomTabs.at(-1);
  const customColors = typeof s.glassOpacity === "number";
  const [newTabPrefs] = useNewTabPreferences(profile?.id, profile?.private);
  const toolbarChanged =
    s.showHome === false ||
    s.showTabOverview === false ||
    s.showZoomIcon === false ||
    s.showBookmarkStar === false ||
    Boolean(s.bookmarksBar) ||
    s.bookmarksOnNewTabOnly === false;
  const appearanceChanged = appearanceLookChanged(s);
  const newTabIsChanged = newTabChanged(newTabPrefs, defaultArtwork);
  const painting = usePainting(profile?.id ?? "", Boolean(profile?.private)), windowShape = tabLayout === "toolbar" || tabLayout === "top-sidebar" || tabLayout === "sidebar-address" ? tabLayout : "sidebar";
  const dark = nowDark(s.appearance);
  /** Your own window, small, in one of its two looks. */
  const windowOf = (dark: boolean) => <MiniWindow dark={dark} layout={windowShape} right={s.sidebarSide === "right"} picture={painting} />;
  const stockSearch = !sharedProvidersConfigured(state) && ['google','duckduckgo','bing'].includes(currentSearchProviders(state).defaultId);
  const macTop = useIslandTold(isMac()).notch?.kind;
  const context: SettingsContext = useMemo(
    () => ({
      customGlassColors: customColors,
      privateProfile: Boolean(profile?.private),
      desktop: Boolean(runtime.platform),
      systemTheme: desktopTheme.supported,
      touchpadSwipe: !isMac(),
      macTop,
      windowsGlass: isWindows(),
      websiteOpen: Boolean(zoomTarget),
      appearanceChanged,
      toolbarChanged,
      newTabChanged: newTabIsChanged,
      stockSearch,
      verticalTabs: sidebarOn(s),
      hideToolbarRow: hideToolbarRow,
      sidebarClosable,
      miniRail,
      insiderChannel,
      accountAvailable,
      accountSignedIn,
      accountPassword,
      accountComputers,
      accountSecurity,
      syncAvailable,
      syncLive,
    }),
    [
      customColors,
      profile?.private,
      macTop,
      Boolean(zoomTarget),
      appearanceChanged,
      toolbarChanged,
      newTabIsChanged,
      stockSearch,
      s.verticalTabs,
      s.shelf,
      hideToolbarRow,
      sidebarClosable,
      miniRail,
      desktopTheme.supported,
      insiderChannel,
      accountAvailable,
      accountSignedIn,
      accountPassword,
      accountComputers,
      accountSecurity,
      syncAvailable,
      syncLive,
    ],
  );

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const editing = Boolean(
        target &&
          (target.isContentEditable ||
            /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)),
      );
      const slash =
        event.key === "/" &&
        !editing &&
        !holdsCommandKey(event);
      const find =
        (event.ctrlKey || event.metaKey) &&
        !event.altKey &&
        !event.shiftKey &&
        event.key.toLowerCase() === "f";
      if (!slash && !find) return;
      event.preventDefault();
      window.dispatchEvent(new Event("acira:settings-focus-search"));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  usePageRowMotion(main, `${section}\u0000${query}`);   // rows that a press brings in, takes away or moves go on the house springs, not in one frame
  const firstSection = useRef(true);
  useLayoutEffect(() => {
    if (firstSection.current) {
      firstSection.current = false;
      return;
    }
    if (main.current) main.current.scrollTop = 0;
    view.scrollTop = 0;
  }, [section]);

  useEffect(() => {
    if (!jump || !main.current) return;
    let live = true;
    void revealSetting(main.current, jump.entry, s.reducedMotion).then(
      (found) => {
        if (live)
          setNotice(
            found
              ? `${jump.entry.title}. ${translateText(jump.entry.section)}.`
              : tr("browsersettings.settingUnavailable", { title: jump.entry.title }),
          );
      },
    );
    return () => {
      live = false;
    };
  }, [jump]);

  /** 99 SETP-4: the row of an Acira page a search result named; the agent view scrolls to it (the slot carries it) until the person moves to another page.
   *  25 Dec: kept with its page (settings/agentTarget.ts), so the page change the pick itself makes no longer empties it before the view has heard it. */
  const agentTarget = useAgentTarget(section);
  const [searchListed, setSearchListed] = useState(false);
  /** D178: a pick from Settings search, a link inside Settings or a section in the list keeps the typed word in the box (the list
   *  closed; focusing the box or the down key shows the same results); only a landing from outside Settings starts the box empty. */
  const openEntry = (entry: SettingsEntry, { clearSearch = false } = {}) => {
    if (clearSearch) setQuery("");
    if (aciraSettingsPage(entry.section) && aciraSettingsAvailable()) {
      setSection(entry.section);
      agentTarget.pick(entry.section, entry.anchor);
      return;
    }
    setSection(entry.section);
    setJump((previous) => ({ entry, serial: (previous?.serial ?? 0) + 1 }));
  };

  /** Landing from elsewhere ("Manage profiles", "Change it in Settings"): open the section, or the control with the arrival
   *  highlight. Only the visible Settings tab takes the target, whichever renderer asked for it. */
  const arrive = useRef<() => void>(() => {});
  arrive.current = () => {
    const node = main.current;
    if (!node || !node.offsetParent) return;
    const target = takeSettingsTarget(settingsDestination(tab.id, state.windowId));
    if (!target) return;
    const entry = target.setting ? findSetting(target.setting) : undefined;
    if (entry) { openEntry(entry, { clearSearch: true }); return; }
    // An Acira page by label or page id ("Rules" / "rules": a link in the chat, Shields' element pick); only where the agent runs.
    const acira = target.section && aciraSettingsAvailable() ? aciraSettingsPageFor(target.section) : undefined;
    if (acira) { setQuery(""); setSection(acira.label); return; }
    if (target.section && settingsRegistry.some((item) => item.section === target.section)) {
      setQuery("");
      setSection(target.section);
    }
    // An intent (the profile menu's "Add profile…") lands in its own section, then the control that does it takes it.
    if (target.intent) {
      setQuery("");
      setSection(settingsIntentSection[target.intent]);
      raiseSettingsIntent(settingsViewKey(tab), target.intent);
    }
  };
  useEffect(() => {
    arrive.current();
    const stop = onSettingsTarget(() => arrive.current(), settingsDestination(tab.id, state.windowId));
    // 99 SET-4: the agent (a "Settings >" link, a row's "Open Rules") asks for a page while Settings is already the open tab; main wakes this view with a window event
    const onAgentTarget = () => arrive.current();
    window.addEventListener("acira:settings-target", onAgentTarget);
    const node = main.current;
    const watch = node && typeof ResizeObserver !== "undefined" ? new ResizeObserver(() => arrive.current()) : null;
    if (node) watch?.observe(node);
    return () => { stop(); window.removeEventListener("acira:settings-target", onAgentTarget); watch?.disconnect(); };
  }, [tab.id, state.windowId]);

  /* 13.2: "Back to browser" (the column's pinned foot) is gone: it often only went back one Settings section, and we chose to remove it. */
  const nav = useRef<HTMLElement>(null);

  const content = (
    <>
      {section === AGENT_SETTINGS_LABEL && (
        <AgentSwitchSection noModel={agentState.noModel} open={setSection} profileId={state.activeBrowserProfileId} />
      )}
      {section === "Appearance" && (
        // The page's own order (21 Dec): Acira's Light, Dark or Auto as your window with its colours under it, then what is changed most, then everything else behind its row.
        // The colour editor (settings/colourEditor) keeps its preview and its steps behind Your colours; its colours, the material and the opacity stand where they are used.
        <ColourEditor settings={s} update={update} hasPicture={readNewTabPreferences(state.activeBrowserProfileId ?? "").modules.artwork !== false} layout={tabLayout} opacity={<GlassOpacityControl value={s.glassOpacity!} disabled={isLinux()} onChange={(glassOpacity) => update({ glassOpacity })} />} arrange={({ colours, source, gradient, material, opacity, editor }) => (
        <>
          {/* 14.11 (founder, 18 Dec): Acira's own Light / Dark / Auto, the one control in Settings that changes it (with the top bar's Appearance pop-up). Applies to (this profile or all) is behind Light or dark below. */}
          <AppearanceModeRow value={s.appearance} onChange={(appearance) => scopedSetting(state, dispatch, "appearance", appearance, () => update({ appearance }))} windowOf={windowOf}><div className="sx-swatches" data-setting="glass-finish">{colours}</div></AppearanceModeRow>
          <Front>
            <SettingGroup title={tr("settings.themeGroup")}>
            {/* 24 Dec (the founder): where the colour comes from, right under the swatches: Off · From my picture · My colors (colourEditor/ColourEditor.tsx) */}
            {source}
            {/* 27 Dec (the founder): your gradient's colours and its direction, open while My colors is chosen */}
            {gradient}
            {/* With no theme taken yet there is nothing to choose between: three of the shop's pictures, and the row opens the shop. */}
            {!themesHere ? <SettingAct id="themes" title={tr("appearancecontrols.templates")} detail={tr("themes.lede")} value={<span className="sx-themes" aria-hidden="true">{SHOWN_THEMES.map((theme) => <i key={theme.name} className="sx-themes__one" style={{ backgroundImage: `url(${theme.thumb})` }} />)}</span>} onPress={() => dispatch({ type: "tab.navigate", url: "acira://themes" })} /> :
            <SettingRow id="themes" title={tr("appearancecontrols.templates")} detail={tr("themes.lede")}>
              <div className="glass-finish"><ThemeSwatches settings={s} onChange={update} size={24} reveal onOpenThemes={() => dispatch({ type: "tab.navigate", url: "acira://themes" })} strip /></div>
            </SettingRow>}
            {material}
            {/* 14.12: Windows glass, Windows only, right under Material (settings/WindowGlassRow.tsx) */}
            {isWindows() && <WindowGlassRow state={state} update={update} />}
            {opacity}
            </SettingGroup>
          </Front>
          {/* 22 Dec, as drawn: Themes, Material, Window opacity, Size and motion, Light and glow, Noël, one card; today's other rows follow, folded */}
          <Behind>
            <SettingGroup title={tr("settings.sizeMotionGroup")} id="size-and-motion" foldValue={`${s.interfaceScale}%, ${tr(animationSpeed === "fast" ? "browsersettings.animationFast" : animationSpeed === "off" ? "browsersettings.animationOff" : "browsersettings.animationPremium")}`}>
            <SettingRow
              id="interface-size"
              title={tr("browsersettings.interfaceSize")}
              detail={tr("browsersettings.interfaceSizeDetail")}
            >
              <Select
                label={tr("browsersettings.interfaceSize")}
                value={s.interfaceScale}
                options={[80, 90, 100, 110, 125, 150].map((n) => ({
                  value: n,
                  label: `${n}%`,
                }))}
                onChange={(interfaceScale) => update({ interfaceScale })}
              />
            </SettingRow>
            <SettingRow
              id="page-zoom-site"
              title={tr("browsersettings.website")}
              detail={tr("browsersettings.websiteZoomDetail")}
            >
              {zoomTarget ? (
                <Select
                  label={tr("browsersettings.websiteToZoom")}
                  value={zoomTarget.id}
                  options={zoomTabs.map((item) => ({
                    value: item.id,
                    label: item.title || item.url,
                  }))}
                  onChange={(id) => {
                    view.zoomTargetTabId = id;
                    setSelectedZoomTab(id);
                  }}
                />
              ) : (
                <span className="st-muted">
                  {tr("browsersettings.openAWebsiteToChange")}
                </span>
              )}
            </SettingRow>
            {zoomTarget && (
              <SettingRow
                id="page-zoom"
                title={tr("app.pageZoom")}
                detail={new URL(zoomTarget.url).origin}
              >
                <PageZoomControls tab={zoomTarget} />
              </SettingRow>
            )}
            <SettingRow
              id="animation-speed"
              title={tr("browsersettings.animationSpeed")}
              detail={
                animationSpeed === "off"
                  ? osReducedMotion
                    ? tr("browsersettings.animationSystemOff")
                    : tr("browsersettings.animationOffDetail")
                  : animationSpeed === "fast"
                    ? tr("browsersettings.animationFastDetail")
                    : tr("browsersettings.animationPremiumDetail")
              }
            >
              <Segmented
                label={tr("browsersettings.animationSpeed")}
                value={animationSpeed}
                options={[
                  ["premium", tr("browsersettings.animationPremium")],
                  ["fast", tr("browsersettings.animationFast")],
                  ["off", tr("browsersettings.animationOff")],
                ] as const}
                onChange={(speed) => update(speed === "off" ? { reducedMotion: true } : { reducedMotion: false, animationSpeed: speed })}
              />
            </SettingRow>
            <MoveTabsRow settings={s} still={animationSpeed === "off"} update={update} />
            <SettingCrossLink to="tab-size" section="Layout" title={tr("settings.tabSize")} />
            <SettingCrossLink to="sidebar-size" section="Sidebar" title={tr("sidebar.sizeTitle")} />
          </SettingGroup>
            <SettingGroup title={tr("settings.lightGlowGroup")} foldValue={tr(s.siteColor === "off" ? "browsersettings.siteColorOff" : s.siteColor === "rich" ? "browsersettings.siteColorRich" : "browsersettings.siteColorSoft")}>
            <SettingRow id="site-color" title={tr("browsersettings.siteColor")} detail={tr("browsersettings.siteColorDetail")}>
              <Segmented
                label={tr("browsersettings.siteColor")}
                value={s.siteColor ?? "soft"}
                options={[
                  ["off", tr("browsersettings.siteColorOff")],
                  ["soft", tr("browsersettings.siteColorSoft")],
                  ["rich", tr("browsersettings.siteColorRich")],
                ] as const}
                onChange={(siteColor) => update({ siteColor })}
              />
            </SettingRow>
            {/* Its own switch (founder, 19 Nov): it shows what is saved and lights the frame whatever Site color is set to; turning it on changes nothing else. */}
            <SettingRow id="ambient-mode" title={tr("browsersettings.ambientMode")} detail={tr("browsersettings.ambientModeDetail")}>
              <Switch label={tr("browsersettings.ambientMode")} checked={s.ambientMode === true} onChange={(ambientMode) => update({ ambientMode })} />
            </SettingRow>
          </SettingGroup>
          </Behind>
          <Front><SettingGroup title={tr("noelsettings.title")}>
            <SettingRow id="noel-on" title={tr("noelsettings.title")} detail={tr("noelsettings.detail")}>
              <Switch label={tr("noelsettings.title")} checked={noel.on} onChange={(noelOn) => update({ noelOn })} />
            </SettingRow>
          </SettingGroup></Front>
          <Behind>
            <SettingGroup title={tr("owncolours.colour")} id="own-colours" foldValue={s.ownThemes?.length ? String(s.ownThemes.length) : undefined}>{editor}</SettingGroup>
            <SettingGroup title={tr("settings.lightOrDark")}>
              <ProfileScope state={state} dispatch={dispatch} setting="appearance" id="appearance-scope" />
            {desktopTheme.supported && (
              <SettingRow
                id="match-system-theme"
                title={tr("systemtheme.title")}
                detail={tr("systemtheme.detail")}
              >
                <Switch
                  label={tr("systemtheme.title")}
                  checked={matchesSystemTheme(s)}
                  onChange={(on) => systemThemeActions(state, on).forEach(dispatch)}
                />
              </SettingRow>
            )}
            <SettingRow id="website-appearance" title={tr("browsersettings.websiteAppearance")} detail={tr("browsersettings.websiteAppearanceDetail")}>
              <Segmented
                label={tr("browsersettings.websiteAppearance")}
                value={s.websiteAppearance ?? "system"}
                options={[
                  ["system", tr("browsersettings.websiteSystem")],
                  ["light", tr("appearancecontrols.light")],
                  ["dark", tr("appearancecontrols.dark")],
                  ["always-dark", tr("browsersettings.websiteAlwaysDark")],
                ] as const}
                onChange={(websiteAppearance) => update({ websiteAppearance })}
              />
            </SettingRow>
            </SettingGroup>
            <SettingGroup title={tr("settings.transparencyGroup")} id="transparency">
          <SettingRow
            id="reduce-transparency"
            title={tr("browsersettings.reduceTransparency")}
            detail={
              state.systemReducedTransparency
                ? tr("browsersettings.systemOpaqueDetail")
                : tr("browsersettings.reduceTransparencyDetail")
            }
          >
            <Switch
              label={tr("browsersettings.reduceTransparency")}
              checked={Boolean(s.reducedTransparency)}
              onChange={(reducedTransparency) =>
                update({ reducedTransparency })
              }
            />
          </SettingRow>
          </SettingGroup>
            <SettingGroup title={tr("settings.seasonalGroup")}>
            <SettingRow id="noel-snow" title={tr("noelsettings.snow")} detail={noel.on ? tr("noelsettings.snowDetail") : tr("settings.reasonNoel")} stacked>
              <fieldset className="st-dim" disabled={!noel.on}>
                <Segmented
                  label={tr("noelsettings.snow")}
                  value={shownNoelSnow(noel.snow, isLinux())}
                  options={([
                    ["sidebar", tr("noelsettings.snowSidebar")],
                    ["window", tr("noelsettings.snowWindow")],
                    ["off", tr("noelsettings.snowOff")],
                  ] as const).filter(([v]) => noelSnowChoices(isLinux()).includes(v))}
                  onChange={(noelSnow) => update({ noelSnow })}
                />
              </fieldset>
            </SettingRow>
            {/* 24 Nov (founder): it keeps snowing unless the person wants a rest; greyed with the reason while Noël or the snowfall is off */}
            <SettingRow id="noel-keep" title={tr("noelsettings.keep")} detail={!noel.on ? tr("settings.reasonNoel") : noel.snow === 'off' ? tr("noelsettings.reasonSnow") : tr("noelsettings.keepDetail")}>
              <Switch label={tr("noelsettings.keep")} checked={noel.keep} disabled={!noel.on || noel.snow === 'off'} onChange={(noelKeepSnowing) => update({ noelKeepSnowing })} />
            </SettingRow>
            <SettingRow id="noel-hat" title={tr("noelsettings.hat")} detail={noel.on ? tr("noelsettings.hatDetail") : tr("settings.reasonNoel")}>
              <Switch label={tr("noelsettings.hat")} checked={noel.hat} disabled={!noel.on} onChange={(noelHat) => update({ noelHat })} />
            </SettingRow>
            <AppIconRow />
          </SettingGroup>
            {/* Beta 14.4: always listed; with nothing to reset the button is off and the line says so. */}
            <SettingGroup title={tr("browsersettings.reset")}>
            <SettingRow
              id="reset-appearance"
              title={tr("browsersettings.resetAppearance")}
              detail={appearanceChanged ? tr("browsersettings.resetAppearanceDetail") : tr("settings.reasonNothingToReset")}
            >
              <button
                type="button"
                className="st-button"
                disabled={!appearanceChanged}
                onClick={() => update(appearanceResetPatch(s))}
              >
                {tr("browsersettings.reset")}
              </button>
            </SettingRow>
          </SettingGroup>
          </Behind>
          {/* Beta 14.4: people look for the wallpaper here; its home is New tab › Background (kept, last) */}
          <Front><SettingGroup><SettingCrossLink to="newtab-art" section="New tab" title={tr("ntp.backgroundGroup")} /></SettingGroup></Front>
        </>
        )} />
      )}
      {/* Beta 14.4: where things are, the same as the Acira menu's Layout rows (View, Tabs); the sidebar has a page of its own next to it. */}
      {section === "Layout" && (
        <>
          <TabLayoutRow layout={tabLayout} onChange={chooseTabLayout} dark={dark} right={s.sidebarSide === "right"} picture={painting} />
          {/* 22 Dec, the drawing one to one: Window view, Tab size, Customize toolbar, Acira menu, Bookmarks bar, one card */}
          <Front>
            <SettingGroup title={tr("settings.tabLayoutGroup")} id="tab-layout">
            {/* 22 Dec, as drawn: Window view is one row of its four words; what each does is read out (and said on the toolbar's own rows behind Customize toolbar) */}
            <SettingRow id="window-view" title={tr("windowview.title")} detail={windowViewDetail(shownView(layoutChoice, windowView))}>
              <Segmented<WindowView> label={tr("windowview.title")} value={shownView(layoutChoice, windowView)} off={unavailableViews(layoutChoice)} onChange={(mode) => update({ windowView: mode })} options={windowViews.map((mode) => [mode, windowViewName(mode)] as const)} />
            </SettingRow>
            <SettingRow id="tab-size" title={tr("settings.tabSize")} detail={tr("settings.tabSizeDetail")}>
              <Segmented
                label={tr("settings.tabSize")}
                value={tabSizeOf(s)}
                options={[["small", tr("settings.tabSizeSmall")], ["standard", tr("settings.tabSizeStandard")], ["large", tr("settings.tabSizeLarge")]] as const}
                onChange={(tabSize: TabSize) => update({ tabSize })}
              />
            </SettingRow>
            </SettingGroup>
          </Front>
          <Behind>
          <SettingGroup title={tr("app.customizeToolbar")} id="layout">
            {toolbarItems.map((item) => (
              <SettingRow
                key={item.id}
                id={`toolbar-${item.id}`}
                title={item.label}
              >
                <Switch
                  label={item.label}
                  checked={item.checked}
                  onChange={() => dispatch(item.action)}
                />
              </SettingRow>
            ))}
            <SettingRow id="screenshot-button" title={tr("browsersettings.screenshotButton")}>
              <Select
                label={tr("browsersettings.screenshotButton")}
                value={s.screenshotButton ?? "off"}
                options={[
                  { value: "off", label: tr("browsersettings.screenshotOff") },
                  { value: "sidebar", label: tr("browsersettings.screenshotSidebar") },
                  { value: "top", label: tr("browsersettings.screenshotTop") },
                ]}
                onChange={(value) => update({ screenshotButton: value as "off" | "sidebar" | "top" })}
              />
            </SettingRow>
            <SettingRow
              id="toolbar-customize"
              title={tr("toolbarcustomizer.toolbarButtons")}
              detail={tr("browsersettings.customizeToolbarDetail")}
            >
              <button
                type="button"
                className="st-button"
                onClick={() =>
                  void runtime.browserCommand({
                    type: "ui",
                    tabId: state.activeTabId,
                    action: "open",
                    kind: "customize-toolbar",
                  })
                }
              >
                {tr("browsersettings.customize")}
              </button>
            </SettingRow>
            {toolbarChanged && (
              <SettingRow
                id="toolbar-reset"
                title={tr("browsersettings.resetToolbarControls")}
                detail={tr("browsersettings.resetToolbarDetail")}
              >
                <button
                  type="button"
                  className="st-button"
                  onClick={() => {
                    resetToolbarItems(tab.browserProfileId);
                    update({
                      showHome: true,
                      showTabOverview: true,
                      showZoomIcon: true,
                      showBookmarkStar: true,
                      bookmarksBar: false,
                      bookmarksOnNewTabOnly: true,
                    });
                  }}
                >
                  {tr("browsersettings.reset")}
                </button>
              </SettingRow>
            )}
            {/* "Hide the toolbar" is always listed: where there is no toolbar of its kind to hide, it is off the table and says why. */}
            <SettingRow id="hide-toolbar" title={tr("windowview.hideToolbar")} detail={hideToolbarWhy ? tr(hideToolbarWhy === "seamless" ? "settings.reasonHideToolbarSeamless" : "settings.reasonHideToolbarLayout") : tr("windowview.hideToolbarDetail")}>
              <Switch label={tr("windowview.hideToolbar")} checked={s.hideToolbar === true} disabled={hideToolbarWhy !== null} onChange={(on) => update({ hideToolbar: on })} />
            </SettingRow>
            {s.sidebarClosed === "mini" && closedBlock(s, state.windowUi) === "seamless" && (
              <SettingCrossLink id="closed-reason" to="sidebar-closed" section="Sidebar" title={tr("sidebar.closedTitle")} detail={tr("settings.reasonMiniView")} />
            )}
            {/* Beta 14.4: both Seamless edge rows are always listed, directly under Window view; outside Seamless they are off and say why. */}
            <SettingRow id="seamless-edge-top" title={tr("windowview.edgeTop")} detail={windowView === "seamless" && tabLayout !== "sidebar-address" ? tr("windowview.edgeTopDetail") : tr(tabLayout === "sidebar-address" ? "settings.reasonSeamlessTopAddress" : "settings.reasonOnlySeamless")}>
              <Switch
                label={tr("windowview.edgeTop")}
                checked={seamlessEdgesOf(s).top}
                disabled={windowView !== "seamless" || tabLayout === "sidebar-address"}
                onChange={(top) => update({ seamlessEdges: { ...seamlessEdgesOf(s), top } })}
              />
            </SettingRow>
            <SeamlessSideRow state={state} dispatch={dispatch} />
            <SettingRow
              id="compact-tab-titles"
              title={tr("browsersettings.showTitlesInCompactTabs")}
              detail={layoutChoice === "top" || layoutChoice === "top-sidebar" ? tr("browsersettings.compactTitlesDetail") : tr("settings.reasonTabsAlongTop")}
            >
              <Switch
                label={tr("browsersettings.showTitlesInCompactTabs")}
                checked={Boolean(s.compactTabTitles)}
                disabled={layoutChoice !== "top" && layoutChoice !== "top-sidebar"}
                onChange={(compactTabTitles) => update({ compactTabTitles })}
              />
            </SettingRow>
            {unavailableViews(layoutChoice).length > 0 && <SettingNote>{tr("settings.reasonNoTopBar")}</SettingNote>}
          </SettingGroup>
          <SettingGroup title={tr("settings.aciraMenuGroup")} id="menu-customize-group" fold foldDetail={tr("settings.menuFoldDetail")}>
            <SettingRow
              id="menu-customize"
              title={tr("menucustomizer.rowTitle")}
              detail={tr("menucustomizer.detail")}
              stacked
            >
              <MenuCustomizer profileId={tab.browserProfileId} reduced={s.reducedMotion} />
            </SettingRow>
          </SettingGroup>
          <SettingGroup title={tr("browsersettings.bookmarksBar")} id="bookmarks-bar-group" foldValue={{ never: tr("browsersettings.never"), start: tr("browsersettings.onNewTabs"), always: tr("browsersettings.always") }[!s.bookmarksBar ? "never" : s.bookmarksOnNewTabOnly ? "start" : "always"]}>
            <SettingRow id="bookmarks-bar" title={tr("bookmarkmenu.showBookmarksBar")}>
              <Select
                label={tr("browsersettings.bookmarksBar")}
                value={
                  !s.bookmarksBar
                    ? "never"
                    : s.bookmarksOnNewTabOnly
                      ? "start"
                      : "always"
                }
                options={[
                  { value: "start", label: tr("browsersettings.onNewTabs") },
                  { value: "always", label: tr("browsersettings.always") },
                  { value: "never", label: tr("browsersettings.never") },
                ]}
                onChange={(value) =>
                  update(
                    value === "never"
                      ? { bookmarksBar: false }
                      : {
                          bookmarksBar: true,
                          bookmarksOnNewTabOnly: value === "start",
                        },
                  )
                }
              />
            </SettingRow>
          </SettingGroup>
          </Behind>
        </>
      )}
      {section === "Sidebar" && <SidebarGroups state={state} dispatch={dispatch} />}
      {section === "Profiles" && (
        <>
          {profilePanels.length > 0 ? (
            profilePanels.map((panel, index) => (
              <panel.Component
                key={`profiles-${index}`}
                state={state}
                dispatch={dispatch}
              />
            ))
          ) : (
            <>
              <SettingGroup>
                {state.browserProfiles
                  .filter((p) => !p.private)
                  .map((p, index) => (
                    <div
                      className="st-row st-profile"
                      key={p.id}
                      data-setting={index === 0 ? "profile-list" : undefined}
                    >
                      <span
                        className="st-avatar"
                        style={{ background: p.color }}
                        aria-hidden="true"
                      >
                        <bdi className="chip-letter">{p.name[0]}</bdi>
                      </span>
                      <div className="st-copy">
                        <span className="st-title">{p.name}</span>
                        <p>
                          {tr("browsersettings.separateSignInsBookmarksHistory")}
                        </p>
                      </div>
                      <div className="st-control">
                        {p.id === state.activeBrowserProfileId ? (
                          <span className="st-muted">{tr("browsersettings.current")}</span>
                        ) : (
                          <button
                            type="button"
                            className="st-button"
                            onClick={() =>
                              dispatch({
                                type: "browser.profile.select",
                                id: p.id,
                              })
                            }
                          >
                            {tr("app.open")}
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
              </SettingGroup>
              <SettingGroup title={tr("browsersettings.addAProfile")}>
                <form
                  className="st-row st-form"
                  data-setting="profile-create"
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (name.trim()) {
                      dispatch({ type: "browser.profile.create", name });
                      setName("");
                    }
                  }}
                >
                  <input
                    className="st-input ab-input"
                    aria-label={tr("browsersettings.newProfileName")}
                    placeholder={tr("browsersettings.workOrPersonal")}
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    maxLength={80}
                  />
                  <button
                    type="submit"
                    className="st-button primary"
                    disabled={!name.trim()}
                  >
                    {tr("browsersettings.createProfile")}
                  </button>
                </form>
              </SettingGroup>
            </>
          )}
        </>
      )}
      {section === "New tab" && (
        <>
          <Hero id="newtab-preview" label={tr("settings.newTabShowsGroup")}><NewTabParts profile={profile} /></Hero>
          {/* 22 Dec, as drawn: the painting with its parts in front, then Paintings, Change artwork, My artworks and video, Shortcuts, one card */}
          <Behind>
            <SettingGroup title={tr("setup.cover.paintings")} id="newtab-background-group" foldValue={<span className="sx-themes" aria-hidden="true">{artworkCollections.slice(0, 3).map((collection) => <i key={collection} className="sx-themes__one" style={{ backgroundImage: `url(${collectionPreview[collection]})` }} />)}</span>}><NewTabSettings profile={profile} part="paintings" /></SettingGroup>
            <SettingGroup id="newtab-change-group"><NewTabSettings profile={profile} part="change" /></SettingGroup>{/* 24 Dec: on the card as its own row, its value said once (no folding group saying it again) */}
            <SettingGroup id="newtab-mine-group"><NewTabSettings profile={profile} part="mine" /></SettingGroup>{/* 24 Dec: on the card, My artworks folds once (no fold around the fold) */}
            <SettingGroup title={tr("ntp.shortcuts")} id="newtab-shortcuts-group" foldValue={newTabPrefs.shortcuts.length ? String(newTabPrefs.shortcuts.length) : tr("ntp.noneYet")}><NewTabSettings profile={profile} part="shortcuts" /></SettingGroup>
          </Behind>
        </>
      )}
      {section === "Tabs" && (
        <>
          <Hero id="on-startup" label={tr("onstartup.title")}>
            <WindowChoice label={tr("onstartup.title")} line={tr("onstartup.title")} value={s.onStartup === "newtab" ? "newtab" : "continue"} onPick={(value) => update({ onStartup: value })}
              items={[{ id: "continue" as const, word: tr("onstartup.optContinue"), art: <MiniWindow dark={dark} layout={windowShape} right={s.sidebarSide === "right"} picture={paintingAt(3)} /> }, { id: "newtab" as const, word: tr("onstartup.optNewTab"), art: windowOf(dark) }]} />
          </Hero>
          <Front>
            <SettingGroup title={tr("acirasidebar.tabs")}>
            <SettingRow id="close-tab-landing" title={tr("closelanding.title")} detail={tr(s.closeTabLanding === "empty" ? "closelanding.detailEmpty" : "closelanding.detail")}>
              <Select
                label={tr("closelanding.title")}
                value={s.closeTabLanding === "empty" ? "empty" : "previous"}
                options={[
                  { value: "previous", label: tr("closelanding.optPrevious") },
                  { value: "empty", label: tr("closelanding.optEmpty") },
                ]}
                onChange={(value) => update({ closeTabLanding: value as "previous" | "empty" })}
              />
            </SettingRow>
            <SettingRow id="tab-hover-card" title={tr("tabhovercard.title")} detail={tr("tabhovercard.detail")}>
              <Select
                label={tr("tabhovercard.title")}
                value={s.tabHoverCard ?? "preview"}
                options={[
                  { value: "preview", label: tr("tabhovercard.optPreview") },
                  { value: "name", label: tr("tabhovercard.optName") },
                  { value: "off", label: tr("tabhovercard.optOff") },
                ]}
                onChange={(value) => update({ tabHoverCard: value as "preview" | "name" | "off" })}
              />
            </SettingRow>
            <SettingRow id="auto-picture-in-picture" title={tr("autopip.title")} detail={tr("autopip.detail")}>
              <Switch
                label={tr("autopip.title")}
                checked={Boolean(s.autoPictureInPicture)}
                onChange={(autoPictureInPicture) => update({ autoPictureInPicture })}
              />
            </SettingRow>
            </SettingGroup>
          </Front>
          <Behind>
          {/* as drawn: sleep and Rewind right under the rows in front, each showing what it is set to; today's other Tabs rows stay below, folded */}
          <PerformanceMeter state={state} dispatch={dispatch} />
          <MemorySaverPanel.Component state={state} dispatch={dispatch} />
          <RewindPanel.Component state={state} dispatch={dispatch} />
          <SettingGroup title={tr("onstartup.title")}>
            <SettingRow id="load-ahead" title={tr("loadahead.title")} detail={tr("loadahead.detail")}>
              <Select
                label={tr("loadahead.title")}
                value={s.loadAhead === "pinned" || s.loadAhead === "recent" ? s.loadAhead : "off"}
                options={[
                  { value: "off", label: tr("loadahead.optOff") },
                  { value: "pinned", label: tr("loadahead.optPinned") },
                  { value: "recent", label: tr("loadahead.optRecent") },
                ]}
                onChange={(value) => update({ loadAhead: value as "off" | "pinned" | "recent" })}
              />
            </SettingRow>
          </SettingGroup>
          <SettingGroup title={tr("settings.openingClosingGroup")}>
            <SettingRow id="open-tabs-in-front" title={tr("tabsinfront.title")} detail={tr("tabsinfront.detail", { key: newTabInFrontKeys(isMac()) })}>
              <Switch
                label={tr("tabsinfront.title")}
                checked={Boolean(s.openTabsInFront)}
                onChange={(openTabsInFront) => update({ openTabsInFront })}
              />
            </SettingRow>
            <SettingRow id="ask-before-closing" title={tr("closeGuard.askTitle")} detail={tr("closeGuard.askDetail")}>
              <Switch
                label={tr("closeGuard.askTitle")}
                checked={s.askBeforeClosing !== false}
                onChange={(askBeforeClosing) => update({ askBeforeClosing })}
              />
            </SettingRow>
            <SettingRow id="command-search-new-tab" title={tr("commandsearchnewtab.title")} detail={tr("commandsearchnewtab.detail", { key: paletteModifierKey(isMac()) })}>
              <Switch
                label={tr("commandsearchnewtab.title")}
                checked={Boolean(s.commandSearchNewTab)}
                onChange={(commandSearchNewTab) => update({ commandSearchNewTab })}
              />
            </SettingRow>
          </SettingGroup>
          <SwitchingTabs>
            {!isMac() && (
              <SettingRow id="touchpad-swipe" title={tr("touchpadswipe.title")} detail={tr("touchpadswipe.detail")}>
                <Switch
                  label={tr("touchpadswipe.title")}
                  checked={Boolean(s.touchpadSwipe)}
                  onChange={(touchpadSwipe) => update({ touchpadSwipe })}
                />
              </SettingRow>
            )}
          </SwitchingTabs>
          <SettingGroup title={tr("settings.previewsGroup")}>
            <SettingRow id="link-preview" title={tr("linkpreview.title")} detail={tr("linkpreview.detail")}>
              <Switch
                label={tr("linkpreview.title")}
                checked={s.linkPreview !== false}
                onChange={(linkPreview) => update({ linkPreview })}
              />
            </SettingRow>
            <PreviewSizeRow settings={s} update={update} />
            <SettingRow
              id="tab-viewer-density"
              title={tr("browsersettings.allOpenTabsView")}
              detail={s.tabViewerDensity === "pictures" ? tr("browsersettings.picturesViewDetail") : s.tabViewerDensity === "compact" ? tr("browsersettings.compactViewDetail") : tr("browsersettings.comfortableViewDetail")}
            >
              <Select
                label={tr("browsersettings.allOpenTabsView")}
                value={s.tabViewerDensity ?? "comfortable"}
                options={[
                  { value: "comfortable", label: tr("browsersettings.comfortable") },
                  { value: "compact", label: tr("browsersettings.compact") },
                  { value: "pictures", label: tr("sidebar.ctrlTabShowPictures") },
                ]}
                onChange={(value) => update({ tabViewerDensity: value as "comfortable" | "compact" | "pictures" })}
              />
            </SettingRow>
            <SettingRow id="shake-for-tabs" title={tr("shakefortabs.title")} detail={tr("shakefortabs.detail")}>
              <Switch
                label={tr("shakefortabs.title")}
                checked={Boolean(s.shakeForTabs)}
                /* what the shake shows is the pictures, so turning it on brings them; the view can be changed after, above or in the panel */
                onChange={(shakeForTabs) => update(shakeForTabs ? { shakeForTabs, tabViewerDensity: "pictures" } : { shakeForTabs })}
              />
            </SettingRow>
          </SettingGroup>
          <SettingGroup title={tr("settings.videosGroup")}>
            <SettingRow id="fullscreen-fills-window" title={tr("fullscreenfill.title")} detail={tr("fullscreenfill.detail")}>
              <Switch
                label={tr("fullscreenfill.title")}
                checked={Boolean(s.fullscreenFillsWindow)}
                onChange={(fullscreenFillsWindow) => update({ fullscreenFillsWindow })}
              />
            </SettingRow>
          </SettingGroup>
          {!profile?.private && <SidePanelSettings state={state} dispatch={dispatch} />}
          </Behind>
          {/* Beta 14.4: people look for tab size here; its home is Layout (kept, last) */}
          <Front><SettingGroup title={tr("settings.tabsLayoutLinksGroup")}>
            <SettingCrossLink to="sidebar-only-tabs" section="Layout" title={tr("settings.whereTabsGo")} />
            <SettingCrossLink to="tab-size" section="Layout" title={tr("settings.tabSize")} />
          </SettingGroup></Front>
        </>
      )}
      {section === "Search" && (
        <>
          {stockSearch && (
            <Hero id="search-engine" label={tr("browsersettings.addressBarSearchEngine")}>
              <Ring size="mark" label={tr("browsersettings.searchEngine")} value={s.searchEngine} items={(["duckduckgo", "google", "bing"] as const).map((id) => ({ id, label: engineNames[id], art: <EngineMark id={id} name={engineNames[id]} /> }))}
                onPick={(searchEngine) =>
                  scopedSetting(state, dispatch, "searchProviderId", searchEngine, () => update({
                    searchEngine: searchEngine as Settings["searchEngine"],
                    ...(s.searchProviders
                      ? {
                          searchProviders: {
                            ...s.searchProviders,
                            defaultId: searchEngine,
                          },
                        }
                      : {}),
                  }))
                }
              />
              <HeroName name={engineNames[s.searchEngine as keyof typeof engineNames] ?? s.searchEngine} line={tr("browsersettings.addressBarSearchEngine")} />
            </Hero>
          )}
          {/* 22 Dec, as drawn: Applies to, suggestions, local suggestions, search images, More engines: one card */}
          <Front>
            <SettingGroup title={tr("section.search")}>
              {stockSearch && <ProfileScope state={state} dispatch={dispatch} setting="searchProviderId" id="search-scope" />}
              <SearchSuggestionsPanel.Component state={state} dispatch={dispatch} />
              <SettingRow id="address-suggestions" title={tr("browsersettings.localAddressSuggestions")} say={tr("browsersettings.localStays")} detail={tr("browsersettings.addressSuggestionsDetail")}>
                <Switch label={tr("browsersettings.localAddressSuggestions")} checked={Boolean(s.addressSuggestions)} onChange={(addressSuggestions) => update({ addressSuggestions })} />
              </SettingRow>
              <SearchImagesPanel.Component state={state} dispatch={dispatch} />
              {/* 14.11's way from Search to AI-free mode (Protection) stays, as the last row of the card */}
              <SettingCrossLink to="filters-ai" section="Protection" title={tr("browsermenu.aiFreeMode")} />
            </SettingGroup>
          </Front>
        </>
      )}
      {/* Beta 14.4: Privacy is your own data; what Acira blocks or guards is on Protection. Each page points at the other first. */}
      {section === "Privacy" && (
        <>
          <Hero id="clear-data" label={tr("privacy.clearBrowsingData")}><Inside><ClearData disabled={Boolean(profile?.private)} /></Inside></Hero>
          <Front>
            {/* 15.1 */}
            <PrivacyModeSwitch state={state} dispatch={dispatch} />
            <PrivacyModeDetails state={state} dispatch={dispatch} />
            <Cookies disabled={Boolean(profile?.private)} />
          </Front>
          <Behind>
          {/* as drawn: Cookie banners is a row of its own under Cookies from other sites */}
          <SettingGroup title={tr("protection.cookieBanners.title")} id="cookie-banners-group"><ContentFilterControls state={state} part="banners" /></SettingGroup>
          <SitePermissionsPanel.Component state={state} dispatch={dispatch} />
          {/* as drawn, one row ("Clear when I quit") that opens in place to 14.11's whole cleanup block */}
          <SettingGroup title={tr("cleanup.title")} id="profile-cleanup-group"><ProfileCleanup state={state} /></SettingGroup>
          <SettingGroup title={tr("settings.privateWindowsGroup")}>
            <SettingRow
              id="incognito"
              title={tr("browsersettings.privateWindow")}
              detail={tr("browsersettings.privateWindowDetail")}
            >
              <button
                type="button"
                className="st-button"
                onClick={() => runtime.openWindow("private")}
              >
                {tr("browsersettings.openWindow")}
              </button>
            </SettingRow>
            <SettingCrossLink to="rewind-enabled" section="Tabs" title={tr("browsermenu.rewind")} />
          
            <SecuredSettings state={state} dispatch={dispatch} disabled={Boolean(profile?.private)} bare />
          </SettingGroup>
          <Usage disabled={Boolean(profile?.private)} dispatch={dispatch} />
          </Behind>
          {/* kept from 14.11 so nothing is harder to find: the way to Protection, last */}
          <Front><SettingGroup><SettingCrossLink to="block-ads-trackers" section="Protection" title={tr("settings.protectionPage")} /></SettingGroup></Front>
        </>
      )}
      {section === "Protection" && (
        <>
          <Hero id="protection" className="sx-switches" label={tr("settings.protectionPage")}>
            <Inside two>
              <ProtectionGroup state={state} title={tr("settings.adsTrackersGroup")} first={<Overview bare />} />
              <PhishingLists disabled={Boolean(profile?.private)}><PhishingProtection disabled={Boolean(profile?.private)} bare /></PhishingLists>
              <AntiTracking disabled={Boolean(profile?.private)} part="switches"><NativeNetworkSettings part="gpc" bare plain /></AntiTracking>
              <Https disabled={Boolean(profile?.private)} />
            </Inside>
          </Hero>
          <Front><AntiTracking disabled={Boolean(profile?.private)} part="fingerprint" /></Front>
          <Behind>
            {/* 22 Dec, as drawn: AI-free mode, Parts removed with Zap, Protection lists; then the rest of today's, kept */}
            <ContentFilterControls state={state} part="search" fold />
            <ZapPanel.Component state={state} dispatch={dispatch} />
            <FilterListSettings profileId={state.activeBrowserProfileId} privateMode={state.browserProfiles.some((item) => item.id === state.activeBrowserProfileId && item.private)} fold>
              <ListUpdates disabled={Boolean(profile?.private)} bare />
            </FilterListSettings>
            <SafeBrowsing disabled={Boolean(profile?.private)} />
            <SiteScriptsPanel.Component state={state} dispatch={dispatch} />
            {/* No passkey choice on a Mac: the guard answers there with no setting (passkey-guard-preload.cjs), so the switch did nothing. */}
            {!isMac() && <Passkeys disabled={Boolean(profile?.private)} />}
          </Behind>
          {/* kept from 14.11 so nothing is harder to find: the ways to Privacy and Connection, last */}
          <Front><SettingGroup>
            <SettingCrossLink to="clear-browsing-data" section="Privacy" title={tr("settings.privacyPage")} />
            <SettingCrossLink to="proxy" section="Connection" title={tr("settings.proxyDnsLink")} />
            <SettingCrossLink to="network-save" section="Connection" title={tr("core.saveNetworkPreferences")} />
          </SettingGroup></Front>
        </>
      )}
      {section === "Accessibility" && (
        <>
          <Hero id="reduce-motion-tiles" label={tr("settings.motionTransparencyGroup")}>
            <div className="sx-two">
              <button type="button" role="switch" aria-checked={Boolean(s.reducedMotion)} aria-label={tr("browsersettings.reduceMotion")} aria-description={tr("browsersettings.reduceMotionDetail")} className="sx-pick" data-setting="reduce-motion" onClick={() => update({ reducedMotion: !s.reducedMotion })}>
                <MotionPicture /><span className="sx-pick__name">{tr("browsersettings.reduceMotion")}</span>{tr("browsersettings.reduceMotionShort")}{s.reducedMotion && <span className="sx-pick__on">{tr("usage.on")}</span>}
              </button>
              <button type="button" role="switch" aria-checked={Boolean(s.reducedTransparency)} aria-label={tr("browsersettings.reduceTransparency")} aria-description={state.systemReducedTransparency ? tr("browsersettings.systemOpaqueDetail") : tr("browsersettings.reduceTransparencyDetail")} className="sx-pick" data-setting="also-reduce-transparency" onClick={() => update({ reducedTransparency: !s.reducedTransparency })}>
                <SolidPicture /><span className="sx-pick__name">{tr("browsersettings.reduceTransparency")}</span>{state.systemReducedTransparency ? tr("browsersettings.systemOpaqueDetail") : tr("browsersettings.reduceTransparencyShort")}{s.reducedTransparency && <span className="sx-pick__on">{tr("usage.on")}</span>}
              </button>
            </div>
          </Hero>
          {/* 22 Dec, as drawn: Interface size (what it is, leading to it), Animation speed (its three words, the same setting as on Appearance), Shortcuts */}
          <Front><SettingGroup title={tr("settings.motionTransparencyGroup")}>
            <SettingCrossLink to="interface-size" section="Appearance" title={tr("browsersettings.interfaceSize")} value={`${s.interfaceScale}%`} />
            <SettingRow id="a11y-animation-speed" title={tr("browsersettings.animationSpeed")}>
              <Segmented label={tr("browsersettings.animationSpeed")} value={animationSpeed} options={[["premium", tr("browsersettings.animationPremium")], ["fast", tr("browsersettings.animationFast")], ["off", tr("browsersettings.animationOff")]] as const} onChange={(speed) => update(speed === "off" ? { reducedMotion: true } : { reducedMotion: false, animationSpeed: speed })} />
            </SettingRow>
            <SettingCrossLink to="shortcuts-editor" section="Shortcuts" title={translateText("Shortcuts")} value="" />
          </SettingGroup></Front>
        </>
      )}
      {section === "Import & export" && (
        <Hero id="import" className="sx-import" label={translateText("Import & export")}><ImportPanel key={state.activeBrowserProfileId} state={state} /></Hero>
      )}
      {/* R6: About leads its page (the version and the setup), then the update, the known limits and the extras. */}
      {section === "About" && (
        <>
          <Updates first={<DefaultBrowserRow />} last={<SettingAct id="browser-setup" title={tr("browsersettings.runSetupAgain")} detail={tr("browsersettings.runSetupAgainDetail")} onPress={() => window.dispatchEvent(new Event("acira:restart-setup"))} />} />
        </>
      )}
      {aciraSettingsPage(section) && <AciraSettingsSlot page={aciraSettingsPage(section)!} hidden={searchListed} title={agentPageTitle(section)} lede={tr(aciraSettingsPage(section)!.lede)} anchor={agentTarget.anchor} />}
      <Behind>{settingsPanels
        .filter((panel) => panel.section === section && section !== "Profiles" && !panel.placed)
        .map((panel, index) => (
          <panel.Component
            key={`${panel.section}-${index}`}
            state={state}
            dispatch={dispatch}
          />
        ))}</Behind>
    </>
  );
  const settingHome = (id: string) => findSetting(id)?.section;
  const goToSetting = (id: string) => {
    const entry = findSetting(id);
    if (entry) openEntry(entry);
  };
  const mineAccount = accountAvailable && !profile?.private, me = profile?.name ?? "", meLine = mineAccount ? (accountSignedIn ? syncWords(accountView, syncView, Date.now()) : sectionTitle("Account")) : profile?.private ? tr("profiles.privateWindow") : tr("profiles.account.localOnly");
  /** The person leads the list: Account and sync when accounts are offered here, else the profile itself. */
  const meSection = mineAccount ? "Account" : "Profiles";
  /* PROFILE PRESS (the founder on try 34: "in the HTML I can press on my own account, but in the test build I can't even press on my profile"): with no account offered the row
     led to Profiles, the page he was on, so a press did nothing he could see. Now it always lands on the person's own page: their account when one is offered; otherwise
     Profiles with their card opened (the contributor fold: the badge, Insider or Early Member, the points), even when Profiles is already open. */
  const myCard = !mineAccount && !profile?.private && !settingsFeedback.privateOrTor && settingsFeedback.key !== 'none' && Boolean(findSetting('contributor-show'));
  const openMe = () => { if (myCard) goToSetting('contributor-show'); else setSection(meSection); };
  const plate = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const node = plate.current, on = nav.current?.querySelector<HTMLElement>("button.selected");
    if (!node) return;
    node.toggleAttribute("data-none", !on);
    if (on) node.style.setProperty("--sx-y", `${on.offsetTop}px`);
  }, [section, agentOn, accountAvailable]);
  // Glass in every look, as the agent's panel (founder, 22 Dec: "u see that glassy"): only less transparency, the person's or the system's, makes it solid; forced colours are solid in the sheet.
  const themed = Boolean(s.template), glass = !s.reducedTransparency && !state.systemReducedTransparency;
  // While a glass page is open its ground is the window's frame, as under the sidebar: the page area paints nothing of its own (look.css, data-page-ground).
  return (
    <SettingsViewContext.Provider value={view}>
      <SettingsNavContext.Provider value={goToSetting}>
      <SettingsHomeContext.Provider value={settingHome}>
      <div className="browser-settings settings-acira au sx" data-glass={glass || undefined} onClick={pressRowSwitch}>
        {/* the design notes 22 Dec ~21:00: Material decides the picture (Glass shows it; Matte and Glossy the plain ground), as do less transparency, a theme and a private window */}
        <PageGround state={state} profileId={profile?.id} />
        <aside className="bs-sidebar">
          <button type="button" className={`sx-me${section === meSection && mineAccount ? " selected" : ""}`} data-nav={meSection} aria-current={section === meSection && mineAccount ? "page" : undefined} aria-label={mineAccount ? sectionTitle("Account") : myCard ? `${me}, ${tr("feedback.settings.group")}` : sectionTitle("Profiles")} aria-description={`${me}. ${meLine}`} onClick={openMe}>
            {profile && <span className="sx-me__face" data-f={`face-${profile.id}`}><ProfileAvatar name={profile.name} color={profile.color} avatar={profile.avatar} picture={profile.picture} size={34} /></span>}
            <span className="sx-me__words"><span className="sx-me__name"><bdi>{me}</bdi></span><span className="sx-me__line">{meLine}</span></span>
          </button>
          <SettingsSearch query={query} onQuery={setQuery} context={context} onSelect={(entry) => openEntry(entry)} onList={setSearchListed} />
          <nav ref={nav} aria-label={tr("browsersettings.settingsSections")}>
            <span ref={plate} className="sx-plate" aria-hidden="true" />
            {navGroups.flatMap(({ title, items }) => [
              <div key={"group-" + title} className="bs-nav-label" role="presentation">{translateText(title)}</div>,
              ...items.filter((label) => label !== "Account").map((label) => (
              <button
                key={label}
                className={navSelected(label, section) ? "bs-nav-button selected" : "bs-nav-button"}
                aria-current={navSelected(label, section) ? "page" : undefined}
                aria-label={sectionTitle(label, agentOn)}
                data-nav={label}
                onClick={() => setSection(label)}
              >
                <span className="bs-nav-icon" aria-hidden="true">
                  {label === AGENT_SETTINGS_LABEL ? <Sign state="rest" size={17} /> : sectionGlyphs[label] ? (
                    <AciraGlyph name={sectionGlyphs[label]} size={16} />
                  ) : (
                    <EditorGlyph name={aciraSettingsPage(label)?.icon ?? panelIcons[label] ?? "tabs"} />
                  )}
                </span>
                <span>{sectionTitle(label, agentOn)}</span>
              </button>
              )),
            ])}
          </nav>
        </aside>
        <main
          ref={main}
          className="bs-main"
          data-agent-section={aciraSettingsPage(section)?.id}
          onScroll={(e) => {
            view.scrollTop = e.currentTarget.scrollTop;
          }}
        >
          <div className="st-sr-only" role="status" aria-live="polite">
            {notice}
          </div>
          <ContentTransition
            reduced={s.reducedMotion}
            scene={section}
            className="bs-page"
          >
            {/* 99 SET-2: where the agent view runs, it draws the title and lede of Acira's pages itself, scrolling with the rows (one scroller at the window edge) */}
            {!(aciraSettingsPage(section) && aciraSettingsAvailable()) && <h1 data-form-item>{sectionTitle(section, agentOn)}</h1>}
            {!(aciraSettingsPage(section) && aciraSettingsAvailable()) && (section === AGENT_SETTINGS_LABEL || aciraSettingsPage(section) ? sectionLede[section] ?? tr(aciraSettingsPage(section)!.lede) : drawnLede(section, accountSignedIn, accountView.aiAccount)) && (
              <p className="st-lede" data-form-item data-agent-lede={section === AGENT_SETTINGS_LABEL || undefined}>{section === AGENT_SETTINGS_LABEL ? agentSwitchLede(agentOn) : aciraSettingsPage(section) ? tr(aciraSettingsPage(section)!.lede) : drawnLede(section, accountSignedIn, accountView.aiAccount)}</p>
            )}
            {content}
          </ContentTransition>
        </main>
      </div>
      </SettingsHomeContext.Provider>
      </SettingsNavContext.Provider>
    </SettingsViewContext.Provider>
  );
}
export { warmMiniBrowser as warmSettingsPaint } from "./settings/ChoiceCards";
