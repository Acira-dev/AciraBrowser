import { tr } from '../../ui/tr'
// SPDX-License-Identifier: AGPL-3.0-only
// Built-in starter tasks, used when no gallery (stream G) is registered. They read public pages, so a first run needs
// no sign-in and no approvals: the value shows before any trust question. Keep in sync with the New Tab composer's row
// (src/features/newtab/AgentNewTabComposer.tsx).
export interface BuiltinStarter { id: string; title: string; hint: string; prompt: string }

export const BUILTIN_STARTERS: BuiltinStarter[] = [
  { id: 'headphones', title: tr("setup.starter.headphones"), hint: tr("setup.starter.headphonesHint"), prompt: tr("pn.onboarding.starters.findThe3BestReviewed") },
  { id: 'news', title: tr("setup.starter.news"), hint: tr("setup.starter.newsHint"), prompt: tr("pn.onboarding.starters.summarizeTheTop5Stories") },
  { id: 'trip', title: tr("setup.starter.rainy"), hint: tr("setup.starter.rainyHint"), prompt: tr("pn.onboarding.starters.lookUpWhatToDo") },
]

/** When the person is on a page, "this page" comes first (it needs no search at all). */
export function starterTasks(site: string | undefined): BuiltinStarter[] {
  if (!site) return BUILTIN_STARTERS
  return [
    { id: 'this-page', title: tr("pn.onboarding.starters.summarizeThisPage"), hint: tr("pn.onboarding.starters.readsNothingToApprove", { site: site }), prompt: tr("pn.onboarding.starters.summarizeThisPageIn5") },
    ...BUILTIN_STARTERS.slice(0, 2),
  ]
}
