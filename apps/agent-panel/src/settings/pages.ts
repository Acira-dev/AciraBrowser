// SPDX-License-Identifier: AGPL-3.0-only
// Which page of the browser's Settings › Acira shows a settings section (98 D13). Every "Settings ›" link in the chat names a SECTION
// ("plan", "websearch", "quick-ask" ...); the browser draws PAGES (model, rules, accounts, vault, connectors, schedules, skills, memory,
// phone, privacy, import, help), and one page can hold several sections (BROWSER_PAGES in SettingsSheet.tsx lists them). This is the
// reverse lookup, kept free of imports so the state layer and tests can use it without pulling the settings view in.
// settings.test.ts keeps it equal to BROWSER_PAGES.

const SECTION_PAGE: Readonly<Record<string, string>> = {
  behaviour: 'behaviour',
  model: 'model', agents: 'model', plan: 'model',
  plans: 'plans',
  rules: 'rules',
  activity: 'activity',
  auditlog: 'auditlog',
  backtest: 'backtest',
  accounts: 'accounts',
  vault: 'vault',
  connectors: 'connectors', websearch: 'connectors', integrations: 'connectors',
  schedules: 'schedules',
  skills: 'skills',
  memory: 'memory',
  phone: 'phone',
  privacy: 'privacy', leaves: 'privacy', enterprise: 'privacy', files: 'privacy',
  import: 'import',
  'quick-ask': 'help', help: 'help', safety: 'help', about: 'help',
}

/** The Settings › Acira page that holds this section, or `undefined` when the id is not one of Acira's. A page id maps to itself. */
export function pageForSection(section: string | undefined): string | undefined {
  return section ? SECTION_PAGE[section] : undefined
}

/** Every section id Acira's settings know, for tests. */
export const SETTINGS_SECTION_IDS: readonly string[] = Object.keys(SECTION_PAGE)
