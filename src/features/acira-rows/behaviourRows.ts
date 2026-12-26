// SPDX-License-Identifier: AGPL-3.0-only
/* Settings > Acira > Behaviour: what each row says (audit 99 SET-1 as amended by 26.6, BOX-3, STP-1, SIDE-5; builder B8). ONE module for the words, so the page the agent view
 * draws (agent-panel features/behaviour/BehaviourSection.tsx) and the Settings search index (settingsIndex.ts) can never disagree. The keys, defaults and the choices a row
 * offers are in desktop/agent/behaviour-keys.json (behaviour.ts reads them); this file is only title, words and grouping. English, like every other Acira page's rows. */
import type { BehaviourKey } from '../settings/behaviour';
import { t, type MessageId } from '../../i18n';

export interface BehaviourChoiceText {
  /** The stored value (a bool row offers true/false). */
  value: string | number | boolean;
  label: string;
  /** What this choice does, shown under the row while it is the chosen one. */
  desc?: string;
}
export interface BehaviourRowText {
  key: BehaviourKey;
  kind: 'switch' | 'choice';
  title: string;
  /** Shown under the row; a choice's own `desc` replaces it while that choice is chosen. */
  desc?: string;
  choices?: BehaviourChoiceText[];
  /** The row only matters while this switch is on (shown disabled otherwise). */
  needs?: BehaviourKey;
  /** One line shown under the row while it is OFF (a switch that removes a protection). */
  warnWhenOff?: string;
  /** Extra words the Settings search matches besides the title. */
  keywords?: string;
}
export interface BehaviourGroupText { id: string; title: string; rows: BehaviourRowText[]; /** Fine tuning: shown after the everyday groups, under one quiet heading. */ fine?: boolean }
export interface BehaviourLinkText { title: string; desc: string; page: string; button: string; keywords?: string }

export const BEHAVIOUR_GROUPS: BehaviourGroupText[] = [
  {
    id: 'box',
    title: 'Search box',
    rows: [
      { key: 'behaviour.detectIntent', kind: 'switch', title: 'Detect questions and tasks as I type', desc: 'In the New Tab box and the address field, Acira reads what you type and picks Search, Ask or Agent. Off: the box stays on Search; press Tab to switch yourself.', keywords: 'intent classify mode ask search tab' },
      { key: 'behaviour.questionsGoTo', kind: 'choice', title: 'When I type a question', desc: 'What pressing Enter does with a question.', needs: 'behaviour.detectIntent', choices: [{ value: 'ask', label: 'Ask Acira' }, { value: 'search', label: 'Search the web' }], keywords: 'question answer web search' },
      { key: 'behaviour.unsureGoesTo', kind: 'choice', title: 'When Acira can’t tell', desc: 'What pressing Enter does when the box is not sure if you want an answer or a search.', needs: 'behaviour.detectIntent', choices: [{ value: 'search', label: 'Search the web' }, { value: 'ask', label: 'Ask Acira' }], keywords: 'unsure guess default' },
      { key: 'behaviour.trySuggestions', kind: 'switch', title: 'Show ideas to try in the empty box', keywords: 'starters examples ideas new tab' },
      {
        key: 'skipRuleReviewWhenCovered', kind: 'choice', title: 'When I give Acira a task', desc: 'Payments, passwords, deletes and sensitive sites always ask, either way.', keywords: 'review plan rules card skip start tasks',
        choices: [
          { value: false, label: 'Show me the plan first', desc: 'Acira shows what it plans to do and the rules for it, and starts when you press Run. Payments, passwords, deletes and sensitive sites always ask.' },
          { value: true, label: 'Start right away when my saved rules cover it', desc: 'Acira skips the plan card when your saved website rules already decide everything the task needs. Payments, passwords, deletes and sensitive sites always ask.' },
        ],
      },
      {
        key: 'defaultPosture', kind: 'choice', title: 'How careful, for new chats', keywords: 'posture careful read only ask first act freely default new chat plan',
        choices: [
          { value: 'ask_first', label: 'Ask first', desc: 'Shows you the plan and its rules before it acts. Chats you already have keep their own choice.' },
          { value: 'read_only', label: 'Read only', desc: 'Reads and answers. Never clicks or types. Chats you already have keep their own choice.' },
          { value: 'skip_confirmations', label: 'Act freely', desc: 'Starts right away, no plan card. Payments and passwords still ask you. Chats you already have keep their own choice.' },
        ],
      },
    ],
  },
  {
    id: 'where',
    title: 'Tabs and chats',
    rows: [
      {
        key: 'behaviour.layout', kind: 'choice', title: 'Acira’s tab', keywords: 'layout tab pinned window chats',
        choices: [
          { value: 'oneTab', label: 'One Acira tab', desc: 'Acira opens a tab only when you ask and reuses it for every chat. Pages it opens stay folded under one Acira chip.' },
          { value: 'pinned', label: 'Acira pinned beside your pages', desc: 'Acira keeps a pinned tab with your chats, and shows the page it’s working on beside the chat.' },
        ],
      },
      { key: 'behaviour.pageQuestionsOpenIn', kind: 'choice', title: 'Questions about the page I’m on open in', keywords: 'ask this page side panel tab', choices: [{ value: 'side', label: 'Side panel' }, { value: 'tab', label: 'Acira tab' }] },
      { key: 'behaviour.quickAskOpens', kind: 'choice', title: 'The Ask Acira shortcut (Ctrl+Shift+Space) opens', keywords: 'quick ask shortcut anywhere', choices: [{ value: 'side', label: 'Side panel' }, { value: 'page', label: 'Chat page' }] },
      { key: 'behaviour.chatsInSidebar', kind: 'switch', title: 'Show Chats in the sidebar', desc: 'Only once you have a chat, and only when the sidebar is on.', keywords: 'chats list history sidebar' },
      { key: 'behaviour.recentChats', kind: 'choice', title: 'Recent chats in the sidebar', desc: 'Chats that are running or need you are always shown.', needs: 'behaviour.chatsInSidebar', choices: [{ value: 3, label: '3' }, { value: 5, label: '5' }, { value: 10, label: '10' }], keywords: 'chats how many' },
      {
        key: 'behaviour.pagesAfterTask', kind: 'choice', title: 'Acira’s pages when a task ends', keywords: 'close tabs cleanup keep pages',
        choices: [
          { value: 'closeUnopened', label: 'Close the ones I never opened', desc: 'Pages Acira opened and you never looked at close an hour after you’ve read the answer.' },
          { value: 'closeAll', label: 'Close every page I didn’t keep', desc: 'Every page Acira opened that you didn’t keep closes an hour after you’ve read the answer.' },
          { value: 'keep', label: 'Keep them until I close them', desc: 'Acira’s pages stay folded under one Acira chip until you close them.' },
        ],
      },
    ],
  },
  {
    id: 'side',
    title: 'Side panel',
    fine: true,
    rows: [
      { key: 'behaviour.sidePanelAutoOpen', kind: 'switch', title: 'Open the side panel when a task on this tab needs me', desc: 'Once per task, only while you are looking at the page Acira is working on.', keywords: 'auto open approval question panel' },
      { key: 'behaviour.sidePanelKeepOpen', kind: 'switch', title: 'Keep the side panel open when I switch tabs', keywords: 'stay panel tabs' },
      { key: 'behaviour.sidePanelWidth', kind: 'choice', title: 'Side panel width', keywords: 'narrow wide size', choices: [{ value: 'narrow', label: 'Narrow' }, { value: 'standard', label: 'Standard' }, { value: 'wide', label: 'Wide' }] },
    ],
  },
  {
    id: 'works',
    title: 'While Acira works',
    fine: true,
    rows: [
      { key: 'behaviour.glow', kind: 'choice', title: 'Glow around the page Acira controls', keywords: 'glow border highlight', choices: [{ value: 'off', label: 'Off' }, { value: 'subtle', label: 'Subtle' }, { value: 'full', label: 'Full' }] },
      { key: 'behaviour.controlledBar', kind: 'switch', title: 'Show a “Controlled by agent” note on the page', keywords: 'banner indicator pill' }, // founder, 17 Dec: the bar says "Controlled by agent"
      { key: 'behaviour.pointer', kind: 'switch', title: 'Show Acira’s pointer', keywords: 'cursor mouse' },
      { key: 'behaviour.holdInput', kind: 'switch', title: 'Hold my clicks and typing on a page Acira is using', desc: 'So a stray click doesn’t change what Acira is doing. You can take over any time.', warnWhenOff: 'Off: your clicks and typing reach the page while Acira works on it, which can disturb the task. Acira’s own checks and approvals do not change.', keywords: 'input guard block shield' },
      { key: 'behaviour.switchOnTakeOver', kind: 'choice', title: 'Switch to Acira’s tab when it needs me to take over', keywords: 'focus tab take over', choices: [{ value: 'ownTask', label: 'Only if I’m on that task' }, { value: 'always', label: 'Always' }, { value: 'never', label: 'Never' }] },
    ],
  },
  {
    id: 'notify',
    title: 'Notifications',
    rows: [
      { key: 'behaviour.notifyNeedsMe', kind: 'switch', title: 'Tell me when a task needs me', keywords: 'notification alert approval' },
      { key: 'behaviour.notifyFinished', kind: 'switch', title: 'Tell me when a task finishes', keywords: 'notification done complete' },
      { key: 'behaviour.sound', kind: 'switch', title: 'Play a sound', keywords: 'audio chime notification' },
      { key: 'behaviour.flashTaskbar', kind: 'switch', title: 'Flash the taskbar or Dock icon', keywords: 'taskbar dock attention' },
    ],
  },
  {
    id: 'chat',
    title: 'Chat',
    fine: true,
    rows: [
      { key: 'behaviour.stepsExpanded', kind: 'choice', title: 'Show steps while Acira works', keywords: 'work log details collapse', choices: [{ value: 'expanded', label: 'Expanded' }, { value: 'collapsed', label: 'Collapsed' }] },
      { key: 'behaviour.textSize', kind: 'choice', title: 'Text size', keywords: 'font larger smaller zoom', choices: [{ value: 'small', label: 'Small' }, { value: 'standard', label: 'Standard' }, { value: 'large', label: 'Large' }] },
      {
        key: 'behaviour.escStops', kind: 'choice', title: 'Esc stops the task', keywords: 'escape stop key',
        choices: [
          { value: 'once', label: 'Press once', desc: 'One Esc stops the task. If a menu is open, Esc closes the menu first. The Stop button and Ctrl+Shift+. always stop at once.' },
          { value: 'twice', label: 'Press twice', desc: 'The first Esc shows a hint, and a second one within 2 seconds stops the task. If a menu is open, Esc closes the menu first. The Stop button and Ctrl+Shift+. always stop at once.' },
          { value: 'off', label: 'Off', desc: 'Esc never stops a task. Use the Stop button or Ctrl+Shift+. to stop at once.' },
        ],
      },
    ],
  },
  {
    id: 'toolbar',
    title: 'Toolbar',
    rows: [{ key: 'behaviour.showToolbarButton', kind: 'switch', title: 'Show the Acira button in the toolbar', desc: 'Off: Ctrl+Shift+Space and the New Tab box still open Acira.', keywords: 'toolbar icon button hide' }],
  },
  {
    id: 'background',
    title: 'Background',
    rows: [{ key: 'behaviour.runInBackground', kind: 'switch', title: 'Keep Acira running in the background for scheduled tasks', desc: 'Off: closing the last window quits Acira, so scheduled tasks run only while Acira is open. On, with a schedule switched on: closing the last window keeps Acira running out of sight so the schedule can run; quit it from its icon in the tray or menu bar. A running task never keeps Acira open.', keywords: 'schedule tray quit close window background startup' }],
  },
];

/** Settings that change behaviour but live on another page: shown here as one row each with a button, so nobody has to know where they are. */
export const BEHAVIOUR_LINKS: BehaviourLinkText[] = [
  { title: 'Questions wait for 5, 10 or 30 minutes', desc: 'How long an unanswered question stays open before Acira asks again.', page: 'rules', button: 'Open Rules', keywords: 'approval expire wait timeout' },
  { title: 'Record what the agent does', desc: 'Whether runs are recorded so you can watch them again.', page: 'privacy', button: 'Open Recordings & privacy', keywords: 'recording replay' },
  { title: 'Ask from anywhere (Ctrl+Shift+Space)', desc: 'Turn the shortcut on or off, and see Acira’s other shortcuts.', page: 'help', button: 'Open Help & shortcuts', keywords: 'quick ask shortcut keyboard' },
];

/* Settings > Acira > Behaviour in the person's language. The rows above stay English in the code (the model, the tests and the node side read them); what a person SEES is looked up by
   its English text in the catalogs (pn.behaviour.rows.*, all 13 languages), at call time, so a language switch shows at once. A text with no id stays as written. */
const WORD_IDS: Record<string, MessageId> = {
  "Search box": 'pn.behaviour.rows.searchBox',
  "Detect questions and tasks as I type": 'pn.behaviour.rows.detectQuestionsAndTasksAs',
  "In the New Tab box and the address field, Acira reads what you type and picks Search, Ask or Agent. Off: the box stays on Search; press Tab to switch yourself.": 'pn.behaviour.rows.inTheNewTabBox',
  "When I type a question": 'pn.behaviour.rows.whenITypeAQuestion',
  "What pressing Enter does with a question.": 'pn.behaviour.rows.whatPressingEnterDoesWith',
  "Ask Acira": 'pn.behaviour.rows.askAcira',
  "Search the web": 'pn.behaviour.rows.searchTheWeb',
  "When Acira can’t tell": 'pn.behaviour.rows.whenAciraCanTTell',
  "What pressing Enter does when the box is not sure if you want an answer or a search.": 'pn.behaviour.rows.whatPressingEnterDoesWhen',
  "Show ideas to try in the empty box": 'pn.behaviour.rows.showIdeasToTryIn',
  "When I give Acira a task": 'pn.behaviour.rows.whenIGiveAciraA',
  "Payments, passwords, deletes and sensitive sites always ask, either way.": 'pn.behaviour.rows.paymentsPasswordsDeletesAndSensitive',
  "Show me the plan first": 'pn.behaviour.rows.showMeThePlanFirst',
  "Acira shows what it plans to do and the rules for it, and starts when you press Run. Payments, passwords, deletes and sensitive sites always ask.": 'pn.behaviour.rows.aciraShowsWhatItPlans',
  "Start right away when my saved rules cover it": 'pn.behaviour.rows.startRightAwayWhenMy',
  "Acira skips the plan card when your saved website rules already decide everything the task needs. Payments, passwords, deletes and sensitive sites always ask.": 'pn.behaviour.rows.aciraSkipsThePlanCard',
  "Tabs and chats": 'pn.behaviour.rows.tabsAndChats',
  "Acira’s tab": 'pn.behaviour.rows.aciraSTab',
  "One Acira tab": 'pn.behaviour.rows.oneAciraTab',
  "Acira opens a tab only when you ask and reuses it for every chat. Pages it opens stay folded under one Acira chip.": 'pn.behaviour.rows.aciraOpensATabOnly',
  "Acira pinned beside your pages": 'pn.behaviour.rows.aciraPinnedBesideYourPages',
  "Acira keeps a pinned tab with your chats, and shows the page it’s working on beside the chat.": 'pn.behaviour.rows.aciraKeepsAPinnedTab',
  "Questions about the page I’m on open in": 'pn.behaviour.rows.questionsAboutThePageI',
  "Side panel": 'pn.behaviour.rows.sidePanel',
  "Acira tab": 'pn.behaviour.rows.aciraTab',
  "The Ask Acira shortcut (Ctrl+Shift+Space) opens": 'pn.behaviour.rows.theAskAciraShortcutCtrl',
  "Chat page": 'pn.behaviour.rows.chatPage',
  "Show Chats in the sidebar": 'pn.behaviour.rows.showChatsInTheSidebar',
  "Only once you have a chat, and only when the sidebar is on.": 'pn.behaviour.rows.onlyOnceYouHaveA',
  "Recent chats in the sidebar": 'pn.behaviour.rows.recentChatsInTheSidebar',
  "Chats that are running or need you are always shown.": 'pn.behaviour.rows.chatsThatAreRunningOr',
  "3": 'pn.behaviour.rows.3',
  "5": 'pn.behaviour.rows.5',
  "10": 'pn.behaviour.rows.10',
  "Acira’s pages when a task ends": 'pn.behaviour.rows.aciraSPagesWhenA',
  "Close the ones I never opened": 'pn.behaviour.rows.closeTheOnesINever',
  "Pages Acira opened and you never looked at close an hour after you’ve read the answer.": 'pn.behaviour.rows.pagesAciraOpenedAndYou',
  "Close every page I didn’t keep": 'pn.behaviour.rows.closeEveryPageIDidn',
  "Every page Acira opened that you didn’t keep closes an hour after you’ve read the answer.": 'pn.behaviour.rows.everyPageAciraOpenedThat',
  "Keep them until I close them": 'pn.behaviour.rows.keepThemUntilIClose',
  "Acira’s pages stay folded under one Acira chip until you close them.": 'pn.behaviour.rows.aciraSPagesStayFolded',
  "Open the side panel when a task on this tab needs me": 'pn.behaviour.rows.openTheSidePanelWhen',
  "Once per task, only while you are looking at the page Acira is working on.": 'pn.behaviour.rows.oncePerTaskOnlyWhile',
  "Keep the side panel open when I switch tabs": 'pn.behaviour.rows.keepTheSidePanelOpen',
  "Side panel width": 'pn.behaviour.rows.sidePanelWidth',
  "Narrow": 'pn.behaviour.rows.narrow',
  "Standard": 'pn.behaviour.rows.standard',
  "Wide": 'pn.behaviour.rows.wide',
  "While Acira works": 'pn.behaviour.rows.whileAciraWorks',
  "Glow around the page Acira controls": 'pn.behaviour.rows.glowAroundThePageAcira',
  "Off": 'pn.behaviour.rows.off',
  "Subtle": 'pn.behaviour.rows.subtle',
  "Full": 'pn.behaviour.rows.full',
  "Show a “Controlled by agent” note on the page": 'pn.behaviour.rows.showAControlledByAcira',
  "Show Acira’s pointer": 'pn.behaviour.rows.showAciraSPointer',
  "Hold my clicks and typing on a page Acira is using": 'pn.behaviour.rows.holdMyClicksAndTyping',
  "So a stray click doesn’t change what Acira is doing. You can take over any time.": 'pn.behaviour.rows.soAStrayClickDoesn',
  "Off: your clicks and typing reach the page while Acira works on it, which can disturb the task. Acira’s own checks and approvals do not change.": 'pn.behaviour.rows.offYourClicksAndTyping',
  "Switch to Acira’s tab when it needs me to take over": 'pn.behaviour.rows.switchToAciraSTab',
  "Only if I’m on that task": 'pn.behaviour.rows.onlyIfIMOn',
  "Always": 'pn.behaviour.rows.always',
  "Never": 'pn.behaviour.rows.never',
  "Notifications": 'pn.behaviour.rows.notifications',
  "Tell me when a task needs me": 'pn.behaviour.rows.tellMeWhenATask',
  "Tell me when a task finishes": 'pn.behaviour.rows.tellMeWhenATask2',
  "Play a sound": 'pn.behaviour.rows.playASound',
  "Flash the taskbar or Dock icon": 'pn.behaviour.rows.flashTheTaskbar',
  "Chat": 'pn.behaviour.rows.chat',
  "Show steps while Acira works": 'pn.behaviour.rows.showStepsWhileAciraWorks',
  "Expanded": 'pn.behaviour.rows.expanded',
  "Collapsed": 'pn.behaviour.rows.collapsed',
  "Text size": 'pn.behaviour.rows.textSize',
  "Small": 'pn.behaviour.rows.small',
  "Large": 'pn.behaviour.rows.large',
  "Esc stops the task": 'pn.behaviour.rows.escStopsTheTask',
  "Press once": 'pn.behaviour.rows.pressOnce',
  "One Esc stops the task. If a menu is open, Esc closes the menu first. The Stop button and Ctrl+Shift+. always stop at once.": 'pn.behaviour.rows.oneEscStopsTheTask',
  "Press twice": 'pn.behaviour.rows.pressTwice',
  "The first Esc shows a hint, and a second one within 2 seconds stops the task. If a menu is open, Esc closes the menu first. The Stop button and Ctrl+Shift+. always stop at once.": 'pn.behaviour.rows.theFirstEscShowsA',
  "Esc never stops a task. Use the Stop button or Ctrl+Shift+. to stop at once.": 'pn.behaviour.rows.escNeverStopsATask',
  "Toolbar": 'pn.behaviour.rows.toolbar',
  "Show the Acira button in the toolbar": 'pn.behaviour.rows.showTheAciraButtonIn',
  "Off: Ctrl+Shift+Space and the New Tab box still open Acira.": 'pn.behaviour.rows.offCtrlShiftSpaceAnd',
  "Background": 'pn.behaviour.rows.background',
  "Keep Acira running in the background for scheduled tasks": 'pn.behaviour.rows.keepAciraRunningInThe',
  "Off: closing the last window quits Acira, so scheduled tasks run only while Acira is open. On, with a schedule switched on: closing the last window keeps Acira running out of sight so the schedule can run; quit it from its icon in the tray or menu bar. A running task never keeps Acira open.": 'pn.behaviour.rows.offClosingTheLastWindow',
  "Questions wait for 5, 10 or 30 minutes": 'pn.behaviour.rows.questionsWaitFor510',
  "How long an unanswered question stays open before Acira asks again.": 'pn.behaviour.rows.howLongAnUnansweredQuestion',
  "Open Rules": 'pn.behaviour.rows.openRules',
  "Record what the agent does": 'pn.behaviour.rows.recordWhatAciraDoes',
  "Whether runs are recorded so you can watch them again.": 'pn.behaviour.rows.whetherRunsAreRecordedSo',
  "Open Recordings & privacy": 'pn.behaviour.rows.openRecordingsPrivacy',
  "Ask from anywhere (Ctrl+Shift+Space)": 'pn.behaviour.rows.askFromAnywhereCtrlShift',
  "Turn the shortcut on or off, and see Acira’s other shortcuts.": 'pn.behaviour.rows.turnTheShortcutOnOr',
  "Open Help & shortcuts": 'pn.behaviour.rows.openHelpShortcuts',
  "How careful, for new chats": 'pn.behaviour.rows.howCarefulForNewChats',
  "Ask first": 'pn.behaviour.rows.askFirst',
  "Shows you the plan and its rules before it acts. Chats you already have keep their own choice.": 'pn.behaviour.rows.showsYouThePlanAnd',
  "Read only": 'pn.behaviour.rows.readOnly',
  "Reads and answers. Never clicks or types. Chats you already have keep their own choice.": 'pn.behaviour.rows.readsAndAnswersNeverClicks',
  "Act freely": 'pn.behaviour.rows.actFreely',
  "Starts right away, no plan card. Payments and passwords still ask you. Chats you already have keep their own choice.": 'pn.behaviour.rows.startsRightAwayNoPlan',
};
const word = (english: string): string => { const id = WORD_IDS[english]; return id ? t(id) : english; };
const wordChoice = (choice: BehaviourChoiceText): BehaviourChoiceText => ({ ...choice, label: word(choice.label), ...(choice.desc ? { desc: word(choice.desc) } : {}) });
const wordRow = (row: BehaviourRowText): BehaviourRowText => ({ ...row, title: word(row.title), ...(row.desc ? { desc: word(row.desc) } : {}), ...(row.warnWhenOff ? { warnWhenOff: word(row.warnWhenOff) } : {}), ...(row.choices ? { choices: row.choices.map(wordChoice) } : {}) });
/** The groups as a person reads them now. */
export const behaviourGroups = (): BehaviourGroupText[] => BEHAVIOUR_GROUPS.map((group) => ({ ...group, title: word(group.title), rows: group.rows.map(wordRow) }));
/** The link rows as a person reads them now. */
export const behaviourLinks = (): BehaviourLinkText[] => BEHAVIOUR_LINKS.map((link) => ({ ...link, title: word(link.title), desc: word(link.desc), button: word(link.button) }));

/** Every row's title, for the Settings search: `Behaviour › <group> › <title>`. */
export function behaviourSearchEntries(): Array<{ group: string; title: string; desc: string; keywords: string; anchor: string }> {
  const rows = behaviourGroups().flatMap((group) => group.rows.map((row) => ({ group: group.title, title: row.title, desc: row.desc ?? row.choices?.map((choice) => choice.label).join(' · ') ?? '', keywords: row.keywords ?? '', anchor: `behaviour-row-${row.key}` })));
  const links = behaviourLinks().map((link) => ({ group: t('pn.app.more'), title: link.title, desc: link.desc, keywords: link.keywords ?? '', anchor: `behaviour-link-${link.page}` }));
  return [...rows, ...links];
}
