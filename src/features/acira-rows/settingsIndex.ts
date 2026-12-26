// SPDX-License-Identifier: AGPL-3.0-only
/* Settings search for Settings > Acira (audit 99 SETP-4, builder B8). The agent view draws the rows, so the browser's own search index (settings/registry.ts) never knew them: "spending limit",
 * "record" or "shortcut" found nothing of Acira's. This is the index of every Acira page: one entry per row or group a person would look for, with the page as its place ("Model › Spending limits").
 * Choosing a result opens that page and the agent view scrolls to the anchor (a Behaviour row's own id, else the section's `settings-section-<id>`).
 * English like the pages themselves; the Behaviour rows come from behaviourRows.ts so the two never drift. */
import { t } from '../../i18n';
import { behaviourSearchEntries } from './behaviourRows';

export interface AciraIndexEntry {
  /** The nav label of the page this lives on ("Rules", "Recordings & privacy"). */
  page: string;
  group: string;
  title: string;
  description: string;
  aliases: readonly string[];
  /** The id the agent view scrolls to. */
  anchor: string;
}

const section = (id: string) => `settings-section-${id}`;
const row = (page: string, group: string, title: string, description: string, anchor: string, aliases: readonly string[] = []): AciraIndexEntry => ({ page, group, title, description, anchor, aliases });

const STATIC: readonly AciraIndexEntry[] = [
  row('Rules', 'Rules', 'Rules for what Acira may do', 'Allow, ask or block each kind of action.', section('rules'), ['permissions', 'allow', 'ask first', 'block', 'actions', 'safety rules']),
  row('Rules', 'Rules', 'Website rules', 'Rules for one site: what Acira may do there.', section('rules'), ['site rules', 'per site', 'domain']),
  row('Rules', 'Rules', 'Element rules', 'Always ask before one button, or never let Acira click it.', section('rules'), ['button', 'pick element', 'never click']),
  row('Rules', 'Rules', 'Pick an element on a page', 'Choose a button or field on a page to make a rule for it.', section('rules'), ['select element', 'picker']),
  row('Rules', 'Rules', 'Learn from my answers', 'When you allow an ordinary step on a site, Acira does not ask again there. Payments, passwords and deleting are always asked.', section('rules-learn'), ['learned', 'remember my answers', 'forget answers', 'ask less', 'auto allow']),
  row('Rules', 'Rules', 'Reset rules to defaults', 'Back to Acira’s defaults; you can undo it.', section('rules'), ['restore defaults', 'reset']),
  row('Rules', 'Rules', 'Skip rule review when my saved rules already cover the task', 'Start right away when your saved website rules decide everything the task needs.', section('rules'), ['review plan', 'rules card']),
  row('Rules', 'Rules', 'Questions wait for', 'How long an unanswered question stays open: 5, 10 or 30 minutes.', section('rules'), ['approval expire', 'timeout', 'minutes']),
  row('Activity', 'Activity', 'Activity: what Acira did, and why', 'Every decision across your tasks, day by day, with the rule that made it.', section('activity'), ['decisions', 'approvals', 'blocked', 'what happened', 'history of actions']),
  row('Step history', 'Step history', 'Step history: every step Acira took', 'Every click, page, question and decision, session by session, with the recording at that moment.', section('auditlog'), ['history', 'log', 'audit log', 'steps', 'what did acira do', 'watch recording', 'export']),
  row('Step history', 'Recordings', 'Recordings: watch and delete them', 'Every recorded run of every chat in one place: watch it again, open its chat, or delete it.', 'settings-section-auditlog-recordings', ['recordings', 'videos', 'replay', 'watch replay', 'review recordings', 'delete recordings', 'delete videos', 'screen recording']),
  row('Test my rules', 'Test my rules', 'Test my rules: would they have done differently?', 'Re-check a past session against your rules, or against a change you try. Nothing is run again.', section('backtest'), ['test rules', 'backtest', 'what if', 'try a rule', 'past sessions', 'dry run']),
  row('Model', 'AI', 'Add an AI model or provider', 'Connect Claude, OpenAI, Gemini, OpenRouter, a local model or an AI plan.', section('model'), ['api key', 'openai', 'claude', 'anthropic', 'gemini', 'openrouter', 'ollama', 'local model', 'sign in', 'subscription']),
  row('Model', 'AI', 'Spending limits', 'Stop a task, or the day, at a cost you set.', section('model-spending'), ['cost', 'budget', 'cap', 'money', 'limit']),
  row('Model', 'AI', 'Local only', 'Use only models on this computer.', section('model-local'), ['private', 'offline', 'ollama']),
  row('Model', 'AI', 'Safety checker model', 'The model that checks risky actions (the investigator).', section('model-checker'), ['investigator', 'quarantine']),
  row('Model', 'AI', 'If a model fails', 'Which model takes over when one fails.', section('model-fallback'), ['fallback', 'backup model']),
  row('Model', 'AI', 'Helper model', 'A smaller model for quick jobs such as titles.', section('model-helper'), ['titles', 'small model']),
  row('Model', 'Coding agent', 'Use Claude Code or another coding agent', 'Let a coding agent you already have run your tasks.', section('agents'), ['claude code', 'codex', 'gemini cli', 'acp']),
  row('Model', 'Other agents', 'Let other AI agents connect to Acira', 'Allow Claude Code, Cursor and others to use your browser under the same rules.', section('agents'), ['mcp server', 'external agent', 'connect agent']),
  row('Model', 'Plan', 'Plan and usage', 'Your plan and what you have used. Sign out of your Acira account here.', section('plan'), ['subscription', 'credits', 'billing', 'upgrade', 'account', 'acira account']),
  // ACCT-ID5: its own row for the three ways people ask for it: "sign out" and "log out" otherwise tied with the browser's "Sign back in to your sites" (whose title and synonyms share the words) and lost on order.
  row('Model', 'Plan', 'Sign out of Acira', 'End your Acira sign-in for your AI on this profile. Your plan and usage are on the same page.', section('plan'), ['sign out', 'log out', 'logout', 'sign off']),
  row('Accounts', 'Accounts', 'Profiles and accounts Acira may use', 'Which of your profiles Acira can work in, and for how long.', section('accounts'), ['delegation', 'cross profile', 'grant', 'sign in as']),
  row('Connectors', 'More apps', 'More apps and chat apps', 'Klavis, Pipedream, Composio, Zapier and the bots you can message.', section('integrations'), ['integrations', 'telegram', 'slack', 'discord', 'oauth', 'bot']),
  row('Passwords & cards', 'Passwords & cards', 'Saved logins and cards Acira can fill', 'Acira fills them after you verify it’s you and never sees them.', section('vault'), ['vault', 'password', 'credit card', 'autofill']),
  row('Passwords & cards', 'Passwords & cards', 'Password managers', 'Bitwarden and others you can connect.', section('vault'), ['bitwarden', '1password', 'lastpass']),
  row('Connectors', 'Connectors', 'Connectors for your apps', 'Tools from your apps and MCP servers.', section('connectors'), ['github', 'mcp', 'apps', 'tools']),
  row('Connectors', 'Web search', 'Web search', 'How Acira searches the web.', section('websearch'), ['search engine', 'brave', 'tavily']),
  row('Schedules', 'Schedules', 'Scheduled tasks', 'Tasks that run on their own, under the same rules.', section('schedules'), ['repeat', 'daily', 'weekly', 'timer', 'automation']),
  row('Skills', 'Skills', 'Skills and ready-made tasks', 'The tasks you saved or taught by showing.', section('skills'), ['saved tasks', 'workflows', 'teach by showing', 'record a task']),
  row('Memory', 'Memory', 'Memory: notes Acira keeps about you', 'Add, edit, pin or delete a note.', section('memory'), ['remember', 'notes', 'forget']),
  row('Phone', 'Phone', 'Approve from your phone', 'Allow, deny and Stop from your phone.', section('phone'), ['pair', 'qr', 'mobile', 'notifications']),
  row('Recordings & privacy', 'Recordings', 'Record what the agent does', 'Keep a recording of each run so you can watch it again.', section('privacy'), ['replay', 'recording', 'video', 'screenshots']),
  row('Recordings & privacy', 'Recordings', 'Sites that are never recorded', 'Acira stops recording on these sites.', section('privacy'), ['excluded sites', 'protected sites', 'private sites']),
  row('Recordings & privacy', 'Recordings', 'How long recordings are kept', 'Delete recordings after 7, 30 or 90 days.', section('privacy'), ['retention', 'delete recordings', 'days']),
  row('Recordings & privacy', 'Privacy', 'Let the agent search my history and bookmarks', 'Lets Acira find a page you mention.', section('privacy'), ['history', 'bookmarks', 'agent data']),
  row('Recordings & privacy', 'Privacy', 'Delete every chat', 'Removes chats, recordings and notes. This cannot be undone.', section('privacy'), ['clear history', 'erase', 'wipe']),
  row('Recordings & privacy', 'What leaves this computer', 'What leaves this computer', 'Where Acira connects and what it sends.', section('leaves'), ['network', 'telemetry', 'data sent', 'servers']),
  row('Recordings & privacy', 'Files', 'Files and folders Acira may use', 'Folders Acira can read from and save to.', section('files'), ['documents', 'downloads', 'folder']),
  row('Import', 'Import', 'Bring your data from another browser', 'Bookmarks, history and saved logins from Chrome, Edge, Firefox or Safari.', section('import'), ['import chrome', 'transfer', 'migrate']),
  row('Help & shortcuts', 'Shortcuts', 'Ask Acira from anywhere', 'The shortcut that opens a small box to ask Acira from any app.', section('quick-ask'), ['quick ask', 'global shortcut', 'ctrl shift space']),
  row('Help & shortcuts', 'Shortcuts', 'Acira keyboard shortcuts', 'Open the side panel, Stop all tasks, the shortcuts list.', section('quick-ask'), ['hotkey', 'keys', 'ctrl shift y', 'stop all']),
  row('Help & shortcuts', 'Help', 'Send feedback or report a problem', 'Tell us what happened.', section('help'), ['bug', 'support', 'contact']),
  row('Help & shortcuts', 'Help', 'Anonymous crash reports', 'Off unless you turn it on.', section('help'), ['crash', 'diagnostics']),
  row('Help & shortcuts', 'Security checks', 'Security checks', 'How Acira holds up against pages with hidden instructions.', section('safety'), ['injection', 'test report', 'prompt injection']),
  row('Help & shortcuts', 'Security checks', 'Export diagnostics', 'Save a redacted file to attach to a bug report.', section('safety'), ['diagnostics zip', 'logs']),
  row('Help & shortcuts', 'About', 'About Acira: version, license and source', 'Version, build, license, source code and legal pages.', section('about'), ['version', 'build', 'license', 'licence', 'open source']),
];

/** Every Acira row and group a person could search for: the Behaviour page's rows first, then the other pages. */
export function aciraIndexEntries(): AciraIndexEntry[] {
  const behaviour = behaviourSearchEntries().map((entry): AciraIndexEntry => ({
    page: 'Behavior',
    group: entry.group,
    title: entry.title,
    description: entry.desc.length > 110 ? `${entry.desc.slice(0, 107).trimEnd()}…` : entry.desc || entry.group,
    aliases: entry.keywords.toLowerCase().split(/[^a-z0-9]+/).filter((word) => word.length > 2),
    anchor: entry.anchor,
  }));
  // PLANS (24 Dec 2026): the Plans page, in the person's language: its words are in the catalog already, and what people type for it there ("Abo", "suscripción") is `settingsalias.acira-plans-0` (model.ts).
  // No price and no task number: those are the server's, and the page reads them.
  const plans = row('Plans', t('pn.plans.title'), t('pn.plans.cardOut'), t('aciraSettings.lede.plans'), section('plans'), ['plans', 'subscription', 'upgrade', 'plus', 'pro', 'pricing', 'buy', t('pn.plans.title'), t('pn.plans.cancel'), t('pn.account.PlanSection.manageBilling')]);
  return [...behaviour, ...STATIC, plans];
}
