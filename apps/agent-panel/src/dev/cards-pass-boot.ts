// SPDX-License-Identifier: AGPL-3.0-only
// Dev-only: the language first (?lang=de|ar|ja ...), then the page, so the panel's module-level word tables are built in that language as in the real panel (main.tsx does the same).
import { setAiName, setLocale } from '@browser/i18n'
import { applyDocumentLocale } from '@browser/i18n/direction'
import { resolveLocale } from '@browser/i18n/locales'
const lang = new URLSearchParams(location.search).get('lang') || 'en'
const code = resolveLocale(lang, 'en')
await setLocale(code)
// ?ai=Claude: the connected AI the sentences name (main.tsx follows the chat's AI; a page of cards has no chat)
const ai = new URLSearchParams(location.search).get('ai')
if (ai) setAiName(ai)
applyDocumentLocale(document.documentElement, code)
await import('./cards-pass')
