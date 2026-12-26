// SPDX-License-Identifier: AGPL-3.0-only
// Browser tool surface for the Acira agent: framework-agnostic AciraTools (two-phase facts()/run()), executed only
// through the dispatcher. There is deliberately NO evaluate/run-JS tool, NO raw CDP tool and NO coordinate-only input.

import type { AciraTool } from '../contracts'
import { actTool } from './act'
import { bookmarksSearchTool, configureBrowserDataAccess, historySearchTool } from './browser-data'
import { dismissConsentTool } from './consent'
import { gridReadTool, gridWriteTool } from './grid'
import { navigateTool } from './navigate'
import { handleDialogTool } from './dialog'
import { findElementsTool } from './find-elements'
import { diffTool, grepTool, readTool, snapshotTool, waitTool } from './observe'
import { screenshotTool } from './screenshot'
import { searchTool } from './search'
import { tabsTool } from './tabs'
import { downloadTool, uploadTool } from './transfer'

/** Fresh array of the browser tools (tabs, navigate, snapshot, diff, act, read, grep, find_elements, screenshot, wait, upload, download, handle_dialog). */
export function createBrowserTools(): AciraTool[] {
  return [
    tabsTool,
    navigateTool,
    snapshotTool,
    diffTool,
    actTool,
    readTool,
    grepTool,
    findElementsTool,
    screenshotTool,
    waitTool,
    uploadTool,
    downloadTool,
    handleDialogTool,
    searchTool,
    dismissConsentTool,
    historySearchTool,
    bookmarksSearchTool,
    gridReadTool,
    gridWriteTool,
  ]
}

export const browserTools: AciraTool[] = createBrowserTools()

export { collectEvidence } from '../cdp/evidence'
export {
  classifyHumanCheck,
  detectHumanCheck,
  type HumanCheck,
  type HumanCheckFinding,
  type HumanCheckKind,
  type HumanCheckState,
} from '../cdp/human-check'
export {
  classifyLoginWall,
  detectLoginWall,
  type LoginWall,
  type LoginWallKind,
} from '../cdp/login-wall'
export { CdpToolError, isCdpToolError } from '../cdp/errors'
export {
  disposePageSessions,
  type PageSession,
  type PageSessions,
  pageSessionsFor,
} from '../cdp/page-sessions'
export { classifyField, tokenize } from '../cdp/target-facts'
// D2: files. createDocumentTools() = create_file (docx / pptx / xlsx / pdf / csv / tsv / md) + file_spec_help; readFileTool = read_file.
// They are NOT in createBrowserTools(): compose.ts adds them next to the other non-browser tools, and the run manager offers them only on file intent.
export { createDocumentTools, createFileTool, fileSpecHelpTool, parseFileSpec } from './documents'
export { readFileTool } from './read-file'
export { err, ok, toToolErr } from './common'
export { resolveTargetFacts } from './facts'
export { setTextScrubber, setFilledValuesProbe, pageShowsFilledValue, type TextScrubber } from './secrets'
export { configureBrowserDataAccess }
export { configureSearch, searchConfigFromSettings, testSearchProvider, setSearchFetch, searchTool, type SearchConfig, type SearchResult } from './search'
export * from './batch'
export { resolveTarget, targetCandidates, type TargetSpec } from './target-match'
