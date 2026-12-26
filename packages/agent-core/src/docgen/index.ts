// SPDX-License-Identifier: AGPL-3.0-only
// D2: document generation and reading. The heavy libraries (docx, pptxgenjs, exceljs, jszip) are only loaded when a file is made or read:
// import the generators lazily (`await import('../docgen/docx')`), never from the eager part of the bundle.
export * from './spec'
export { PALETTES, paletteFor } from './themes'
export { markdownToBlocks, parseInline, stripInline, safeFileName, safeHttpUrl, scrubStrings, collectText, imageInfo } from './text'
