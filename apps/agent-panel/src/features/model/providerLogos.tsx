// SPDX-License-Identifier: AGPL-3.0-only
// Provider logos (100-agent-design-language §3.5, 105 §2.3). R101 UI-2: the marks now live with the shared Connect component (src/features/connect-ai:
// marks.tsx draws them, markPaths.ts holds the path data of about 40 monochrome marks vendored from @lobehub/icons, MIT, Copyright (c) 2023 LobeHub; the licence text and the
// list of marks are in THIRD_PARTY_NOTICES.md). This file keeps the panel's old import path. A provider with no mark of its own draws the browser's neutral
// glyph, never a letter and never a dashed placeholder. The marks are the brands' trademarks: shown unmodified, nominative use only.
export { BrandMark, hasMark, markIdFor, markOfId } from '@browser/features/connect-ai'
export type { MarkId } from '@browser/features/connect-ai'
