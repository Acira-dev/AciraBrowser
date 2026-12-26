// SPDX-License-Identifier: AGPL-3.0-only
// B6 (One Acira tab) owns P/features/pages. This thread code feature-detects it (no static import), so nothing breaks before it lands:
// PagesUsed draws in the run block, openPage(tabId) is the primary button of the "Acira needs you on the page" state.
import type { ComponentType } from 'react'

export type PagesModule = {
  PagesUsed?: ComponentType<{ runId: string }>
  openPage?: (tabId: string) => void | Promise<unknown>
}

export const pagesFeature: PagesModule = Object.values(import.meta.glob('../features/pages/index.{ts,tsx}', { eager: true }) as Record<string, PagesModule>)[0] ?? {}
