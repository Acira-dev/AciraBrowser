// Bundle entry for the live eval (esbuild -> .build/eval-bundle.cjs, loaded by eval-main.cjs in Electron main).
export { createBrowserTools, disposePageSessions, toToolErr } from '../../../src/tools/index'
export { buildSystemPrompt, createAciraAgent, BudgetTracker, planAgent, looksLikePageQuestion } from '../../../src/agent'
export { createLanguageModel, createScriptedModel, defaultModelFor, detectLocalProviders, redactText } from '../../../src/providers'
