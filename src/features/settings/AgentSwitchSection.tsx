// SPDX-License-Identifier: AGPL-3.0-only
/* Settings > Acira's agent (founder, 4 Dec: "a unique button, only when you activate it it starts to show these things in Settings"; option A, picked 4 Dec).
 *
 *   Off:  "Acira is AI-free until you turn this on."  one switch row, then three plain rows: what turning it on does.
 *   On:   the same switch row, "Next step: Connect your AI" while no AI is connected, and the agent's pages as a short list on THIS page (Model, Behaviour, Rules, Activity and, under "More", the rest).
 *
 * Settings keeps ONE entry for the agent: its sixteen pages are no longer rows of the sidebar, they open from this list (and from every link and search result that names one; BrowserSettings
 * titles such a page "Acira's agent › Rules" and keeps this entry lit). Turning the agent on keeps the person here (no jump to Model). Turning it off stops every running task, hides the agent
 * everywhere (agentSwitch.ts), keeps its chats, rules and connections, and says so in one line until the page is left. It never touches AI-free mode: that is a separate setting (Privacy).
 * Every part is the browser's own: SettingRow, SettingGroup (and its fold), Switch, the outlined button. The words are catalog messages of the base bundle (agentSwitch.*): a person who never
 * turns the agent on reads them with the agent's own words not loaded. */
import { useState } from 'react';
import { t, translateText } from '../../i18n';
import { SettingAct, SettingGroup, SettingRow, Switch } from './controls';
import { Behind, Front, Hero, Inside } from './look/Look';
import { YourAiFront } from './YourAiFront';
import { AgentPlanCard } from './AgentPlanCard';
import { chooseAgent, useAgentEnabled, usePolicyMissing } from './agentSwitch';
import { useModelKnown } from './modelKnown';
import { aciraSettingsPage, aciraSettingsPages } from './AciraAgentSettings';
import './agent-switch-page.css';

/** The section's key in Settings: English as the browser's own section names (translateText finds its aciraSettings.agent message). */
export const AGENT_SETTINGS_LABEL = 'Your AI'; // i18n-ignore: section key (aciraSettings.agent; renamed 10 Dec: Acira has no AI of its own, the person brings theirs)

/** The pages a person uses first, as drawn (22 Dec): the AI itself (Model) stands in the box under the switch; Behaviour, Rules and Memory are the rows under it; the rest sit under "More". */
export const AGENT_FIRST_PAGES = ['Behavior', 'Rules', 'Memory'] as const; // i18n-ignore: section keys (aciraSettings.*)
const MODEL = 'Model'; // i18n-ignore: section key (aciraSettings.model) // i18n-ignore: section keys (aciraSettings.*)
const PLANS = 'Plans'; // i18n-ignore: section key (aciraSettings.plans)

/** The line under the page title: what the agent is while off (the promise), what it does while on. */
export const agentSwitchLede = (on: boolean): string => (on ? t('agentSwitch.ledeOn') : t('agentSwitch.ledeOff'));

/** One press opens the page in this same frame (the agent view draws it where this page stood); the whole row is the press, as every row of Settings. */
function PageRow({ label, open, value }: { label: string; open: (label: string) => void; value?: string }) {
  const page = aciraSettingsPage(label);
  if (!page) return null;
  return <SettingAct id={`agent-page-${page.id}`} title={translateText(label)} detail={t(page.lede)} value={value} onPress={() => open(label)} />;
}

export function AgentSwitchSection({ noModel: noModelTold, open, profileId = '' }: { /** main found no connected AI */ noModel?: boolean; /** go to one of the agent's pages */ open: (label: string) => void; /** PLANS: whose agent plan the plan row shows */ profileId?: string }) {
  const noModel = useModelKnown(noModelTold); // A3-04: unknown draws neither row for 2 s, then the Model row (a way in always stands there)
  const on = useAgentEnabled();
  const missing = usePolicyMissing(); // the organisation holds it off: the switch cannot change that, the line under it says what does
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [justOff, setJustOff] = useState(false);
  const [pending, setPending] = useState<boolean | null>(null); // the switch answers the press at once; turning on waits for the agent's words and code (agentUiState.ts), a moment
  const toggle = async (next: boolean) => {
    setBusy(true);
    setPending(next);
    setFailed(false);
    setJustOff(!next); // the line about what was kept is ready before the switch flips, so it comes in the same frame (nothing below it moves afterwards)
    const answer = await chooseAgent(next);
    setBusy(false);
    setPending(null);
    if (!answer.ok) { setJustOff(false); return setFailed(true); }
  };
  // 22 Dec, as drawn (and the design notes: the on/off switch stays at the top): the box holds the switch and, while it is on, the AI it works with; the pages a person uses first are the rows under it
  return (
    <>
      <Hero id="agent-switch" label={t('agentSwitch.title')}><Inside><SettingGroup>
        <SettingRow id="agent-switch-row" title={t('agentSwitch.title')} detail={failed ? t('agentSwitch.failed') : on ? t('agentSwitch.on') : t('agentSwitch.off')}>
          <Switch checked={pending ?? on} disabled={busy || !!missing} label={t('agentSwitch.title')} onChange={(next) => void toggle(next)} />
        </SettingRow>
        {on && noModel === true && (
          <SettingRow id="agent-switch-next" title={t('nt.boxConnect')} detail={t('setup.agent.connect.line1')}>
              <button type="button" className="st-button primary" onClick={() => open(MODEL)}>{t('agentSwitch.connectButton')}</button>
            </SettingRow>
          )}
      </SettingGroup></Inside></Hero>
      {missing && !on && <p className="sx-line" role="status" data-policy-missing={missing}>{missing === 'missing_strict' ? t('agentSwitch.policyMissingStrict') : t('agentSwitch.policyMissing')}</p>}
      {justOff && !on && !failed && !missing && <p className="sx-line" role="status">{t('agentSwitch.offNote')}</p>}
      {!on && (
        <Front><SettingGroup id="agent-switch-if-on" title={t('agentSwitch.ifOn')}>
          <SettingRow title={t('agentSwitch.if1')} detail={t('agentSwitch.if1d')} />
          <SettingRow title={t('agentSwitch.if2')} detail={t('agentSwitch.if2d')} />
          <SettingRow title={t('agentSwitch.if3')} detail={t('agentSwitch.if3d')} />
         </SettingGroup></Front>
      )}
      {on && <>
        {/* the AI it works with: the agent's own box, under the switch (the agent-settings line, joined 22 Dec) */}
        {noModel === false && <YourAiFront open={open} />}
        {/* PLANS (the team, 24 Dec): a third way in for people who never open Account: the plan, near the switch */}
        {profileId && <AgentPlanCard profileId={profileId} id="agent-switch-plan" open={() => open(PLANS)} />}
        <Front><SettingGroup id="agent-switch-pages">
          {(noModel === false ? [MODEL, ...AGENT_FIRST_PAGES] : AGENT_FIRST_PAGES).map((label) => <PageRow key={label} label={label} open={open} />)}
        </SettingGroup></Front>
        <Behind><SettingGroup id="agent-switch-more" title={t('agentSwitch.more')} foldDetail={t('agentSwitch.moreDetail')}>
          {aciraSettingsPages.filter((page) => page.label !== MODEL && page.label !== PLANS && !(AGENT_FIRST_PAGES as readonly string[]).includes(page.label)).map((page) => <PageRow key={page.label} label={page.label} open={open} />)}
        </SettingGroup></Behind>
      </>}
    </>
  );
}
