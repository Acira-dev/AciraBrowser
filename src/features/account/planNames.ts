/** A plan's name, the ONE place it is written: the agent panel's Plans page (apps/agent-panel model.ts PLAN_NAME, through @browser), the plan card in Settings (AgentPlanCard) and the
 *  Account page's two-accounts row all read it here, so a plan never has two names. The same in every language. */
export const PLAN_NAME: Readonly<Record<'free' | 'plus' | 'pro' | 'team', string>> = Object.freeze({ free: 'Free', plus: 'Plus', pro: 'Pro', team: 'Team' }); // i18n-ignore: plan names are not translated
