// SPDX-License-Identifier: AGPL-3.0-only
/* Settings › Acira (.scratch/council/96-native-agent-design.md §4.9, helper H3). Acira's own settings live in the browser's Settings: a nav group
 * "Acira" with the agent's pages. The browser draws the nav, the page title and its lede (exactly as for its own pages); the rows are drawn by
 * the trusted agent view (the same app as the side panel, outside every page), which the browser asks to place over this page's slot through
 * window.aciraAgentic.settingsSlot (main checks the sender and turns the rect into window pixels). Nothing here reads or writes agent state:
 * the slot is an empty, inert box, so a private window or a build without the agent simply says so. */
import { useLayoutEffect, useRef, useState } from 'react';
import type { EditorIconName } from '../../components/EditorGlyph';
import { t, type MessageId } from '../../i18n';
import './acira-agent-settings.css';
import { aciraSettingsAvailable } from './aciraAvailable';
import { agentApi, useAgentEnabled } from './agentSwitch';
import { askForSlot, type SlotMessage } from './settingsSlotAsk';

/** `label` is the page's key in Settings (English, as the browser's own section names; drawn through translateText, which finds its
 *  aciraSettings.* message); `lede` is the message under the title. */
export interface AciraSettingsPage { label: string; id: string; icon: EditorIconName; lede: MessageId }

/** The pages, in nav order. `id` is the page the agent view draws (agent-panel src/settings/SettingsSheet.tsx BROWSER_PAGES: every key
 *  there is a page here, so no section of the old settings sheet is lost; tests/acira-settings-pages.test.ts keeps that true). */
export const aciraSettingsPages: readonly AciraSettingsPage[] = [
  { label: 'Behavior', id: 'behaviour', icon: 'SlidersHorizontal', lede: 'aciraSettings.lede.behaviour' }, // i18n-ignore: section key (aciraSettings.behaviour)
  { label: 'Model', id: 'model', icon: 'Sparkles', lede: 'aciraSettings.lede.model' }, // i18n-ignore: section key (aciraSettings.model)
  { label: 'Rules', id: 'rules', icon: 'ShieldCheck', lede: 'aciraSettings.lede.rules' }, // i18n-ignore: section key (aciraSettings.rules)
  { label: 'Activity', id: 'activity', icon: 'Activity', lede: 'aciraSettings.lede.activity' }, // i18n-ignore: section key (aciraSettings.activity)
  { label: 'Step history', id: 'auditlog', icon: 'ClipboardCheck', lede: 'aciraSettings.lede.auditlog' }, // i18n-ignore: section key (aciraSettings.auditlog)
  { label: 'Test my rules', id: 'backtest', icon: 'FlaskConical', lede: 'aciraSettings.lede.backtest' }, // i18n-ignore: section key (aciraSettings.backtest)
  { label: 'Accounts', id: 'accounts', icon: 'UserRound', lede: 'aciraSettings.lede.accounts' }, // i18n-ignore: section key (aciraSettings.accounts)
  { label: 'Passwords & cards', id: 'vault', icon: 'KeyRound', lede: 'aciraSettings.lede.vault' }, // i18n-ignore: section key (aciraSettings.vault)
  { label: 'Connectors', id: 'connectors', icon: 'Paperclip', lede: 'aciraSettings.lede.connectors' }, // i18n-ignore: section key (aciraSettings.connectors)
  { label: 'Schedules', id: 'schedules', icon: 'CalendarDays', lede: 'aciraSettings.lede.schedules' }, // i18n-ignore: section key (aciraSettings.schedules)
  { label: 'Skills', id: 'skills', icon: 'SquareCheck', lede: 'aciraSettings.lede.skills' }, // i18n-ignore: section key (aciraSettings.skills)
  { label: 'Memory', id: 'memory', icon: 'MessageSquare', lede: 'aciraSettings.lede.memory' }, // i18n-ignore: section key (aciraSettings.memory)
  { label: 'Phone', id: 'phone', icon: 'Smartphone', lede: 'aciraSettings.lede.phone' }, // i18n-ignore: section key (aciraSettings.phone)
  { label: 'Recordings & privacy', id: 'privacy', icon: 'Video', lede: 'aciraSettings.lede.privacy' }, // i18n-ignore: section key (aciraSettings.privacy)
  // The panel's own Import (bring a Chrome profile's sign-ins, passwords and history to Acira) and its Help & shortcuts (Quick Ask, help, about) live here too (98 D13).
  { label: 'Import', id: 'import', icon: 'Download', lede: 'aciraSettings.lede.import' }, // i18n-ignore: section key (aciraSettings.import)
  { label: 'Help & shortcuts', id: 'help', icon: 'CircleHelp', lede: 'aciraSettings.lede.help' }, // i18n-ignore: section key (aciraSettings.help)
  { label: 'Plans', id: 'plans', icon: 'Sparkles', lede: 'aciraSettings.lede.plans' }, // i18n-ignore: section key (aciraSettings.plans; PLANS 24 Dec: opened from the plan row on Your AI, Account and every "See plans")
];

const byLabel = new Map(aciraSettingsPages.map((page) => [page.label, page]));
/** The Acira page a nav label names, or undefined for the browser's own sections. */
export const aciraSettingsPage = (label: string): AciraSettingsPage | undefined => byLabel.get(label);
const byId = new Map(aciraSettingsPages.map((page) => [page.id, page]));
/** The Acira page a Settings target names: its nav label ("Rules") or its page id ("rules", what the agent view and main ask for). The id is
 *  matched as written: the browser's own sections are capitalised labels ("Privacy"), so a page id like `privacy` never captures one of them. */
export const aciraSettingsPageFor = (key: string): AciraSettingsPage | undefined => byLabel.get(key) ?? byId.get(key);

type SlotApi = { settingsSlot?: (request: SlotMessage | null) => Promise<unknown> };
const api = (): SlotApi | undefined => agentApi<SlotApi>(); // R101 UI-1: undefined while the agent is switched off
export { aciraSettingsAvailable }; // defined in ./aciraAvailable (no stylesheet, so the settings model can import it in node)

/** 99 SET-2 (one scrollbar): the agent view covers the WHOLE page area of the Settings column, from under the sticky search field to the bottom and the right edge of
 *  the window, and draws the page title, its lede and the rows itself (the same `.bs-main` / `.bs-page` rules, so column, title, scrollbar and gutter are the browser's own).
 *  The title and lede go with the request, translated here. Its place is reported whenever it moves. This node is only the hook (zero height). */
/** `hidden` while the person searches Settings: the results list opens over this column and must not sit under the agent view. */
export function AciraSettingsSlot({ page, hidden = false, title = '', lede = '', anchor = '' }: { page: AciraSettingsPage; hidden?: boolean; title?: string; lede?: string; anchor?: string }) {
  const slot = useRef<HTMLDivElement>(null);
  const [waiting, setWaiting] = useState(false); // main has not taken the slot yet (its view is not up): the quiet "Starting…" line shows then, and never over a drawn page (the view is transparent, the line would show through)
  const enabled = useAgentEnabled(); // HANDS-ON (23 Nov): the slot asks again when the switch flips on while this page is open (the bridge is read once per effect)
  useLayoutEffect(() => {
    const node = slot.current, bridge = api();
    if (!node || !bridge?.settingsSlot || hidden) return;
    const main = node.closest<HTMLElement>('.bs-main');
    // the ask and its retries (settingsSlotAsk.ts): once this page is left (the cleanup below) nothing it started is ever sent again, whatever main answers late
    const ask = askForSlot({
      send: (message) => bridge.settingsSlot!(message),
      waiting: setWaiting,
      words: () => {
        const m = (main ?? node).getBoundingClientRect();
        const bar = main?.querySelector<HTMLElement>('.st-toolbar')?.getBoundingClientRect();
        const top = Math.max(m.top, bar ? bar.bottom : m.top);
        const bottom = Math.min(m.bottom || window.innerHeight, window.innerHeight);
        const rect = { x: Math.round(m.left), y: Math.round(top), width: Math.round(m.width), height: Math.max(160, Math.round(bottom - top)) };
        return { section: page.id, title, lede, ...(anchor ? { anchor } : {}), rect };
      },
    });
    const report = ask.report;
    let frame = 0, settle = 0;
    // the page enters with the browser's content transition: follow it for a moment, then only on resize
    const follow = () => { report(); if (++settle < 40) frame = requestAnimationFrame(follow); };
    follow();
    const observer = new ResizeObserver(report);
    observer.observe(main ?? node);
    observer.observe(document.documentElement);
    window.addEventListener('resize', report);
    window.addEventListener('acira-layout-sent', report); // LAY-3: every layout the window sends (each frame of a sidebar glide), so the agent view never leads or lags the page
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      window.removeEventListener('resize', report);
      window.removeEventListener('acira-layout-sent', report);
      ask.stop(); // the quiet line goes, main is told the page let go, and a late answer can no longer ask again
    };
  }, [page.id, hidden, title, lede, anchor, enabled]);
  if (!aciraSettingsAvailable()) return <p className="bs-agent-slot" data-unavailable="">{t('aciraSettings.unavailable')}</p>;
  // The quiet line shows only while main refuses the slot (the agent is still starting); the agent view is transparent over this column, so it must never stay once the view is up.
  return <><div ref={slot} className="bs-agent-slot" data-agent-section={page.id} aria-hidden="true" />{waiting && <p className="bs-agent-starting" role="status">{t('aciraSettings.starting')}</p>}</>;
}
