// SPDX-License-Identifier: AGPL-3.0-only
// Canvas-rendered editors (AC-20): Google Sheets / Docs / Slides, Figma, Miro and any page that draws its content on a <canvas>. They have
// no cells, paragraphs or shapes in the accessibility tree, so snapshot / act see almost nothing and a model flails. Two things here:
//   1. detection: snapshot / navigate carry `canvasEditor: "<kind>"` (an identifier, never page text) so the model knows WHY the outline
//      is empty and which route works (the prompt carries the per-kind guidance);
//   2. reading: Google's own export endpoints (csv for a sheet tab, txt for a document or deck) fetched through the page (the tab's
//      session, read-only) give the real content, which no DOM walk can.
// Writing is not attempted here; the guidance is to drive the editor through its real inputs (Name box / formula bar / keyboard).

import type { PageSession } from './page-sessions'

export type CanvasEditorKind = 'google-sheets' | 'google-docs' | 'google-slides' | 'figma' | 'miro' | 'canvas'

/** Kinds that are known from the address alone. */
export function canvasEditorFromUrl(url: string | undefined): CanvasEditorKind | undefined {
  if (!url) return undefined
  try {
    const u = new URL(url)
    if (u.hostname === 'docs.google.com') {
      if (/^\/spreadsheets\/d\//.test(u.pathname)) return 'google-sheets'
      if (/^\/document\/d\//.test(u.pathname)) return 'google-docs'
      if (/^\/presentation\/d\//.test(u.pathname)) return 'google-slides'
    }
    if (/(^|\.)figma\.com$/.test(u.hostname) && /^\/(file|design|board|proto)\//.test(u.pathname)) return 'figma'
    if (/(^|\.)miro\.com$/.test(u.hostname) && /^\/app\/board\//.test(u.pathname)) return 'miro'
  } catch {
    /* not a URL */
  }
  return undefined
}

/** A canvas that covers most of the viewport is the page's real content (a game, a chart app, a whiteboard, a canvas-drawn editor). */
const BIG_CANVAS_JS = `(function(){
  var vw = Math.max(1, innerWidth), vh = Math.max(1, innerHeight), best = 0;
  var list = document.querySelectorAll('canvas');
  for (var i = 0; i < list.length && i < 40; i++) {
    var r = list[i].getBoundingClientRect();
    var w = Math.max(0, Math.min(r.right, vw) - Math.max(r.left, 0)), h = Math.max(0, Math.min(r.bottom, vh) - Math.max(r.top, 0));
    best = Math.max(best, (w * h) / (vw * vh));
  }
  var interactive = document.querySelectorAll('a[href],button,input,textarea,select,[role="button"],[role="textbox"],[contenteditable="true"]').length;
  return JSON.stringify({cover: best, interactive: interactive});
})()`

/** The kind of canvas editor the tab shows, or undefined for an ordinary page. One cheap read; never throws. */
export async function detectCanvasEditor(page: PageSession, url: string | undefined): Promise<CanvasEditorKind | undefined> {
  const known = canvasEditorFromUrl(url)
  if (known) return known
  try {
    const r = await page.api.Runtime.evaluate({ expression: BIG_CANVAS_JS, returnByValue: true })
    const v = typeof r?.result?.value === 'string' ? (JSON.parse(r.result.value) as { cover: number; interactive: number }) : undefined
    // Mostly canvas and almost nothing to click: an app drawn on a canvas. (A page with a hero canvas and a normal UI has plenty of controls.)
    if (v && v.cover >= 0.55 && v.interactive <= 12) return 'canvas'
  } catch {
    /* ignore */
  }
  return undefined
}

/** `https://docs.google.com/.../export?...` for the open Sheets / Docs / Slides file (what its own File > Download does). */
export function googleExportUrl(url: string, kind: CanvasEditorKind): string | undefined {
  try {
    const u = new URL(url)
    const id = /\/(?:spreadsheets|document|presentation)\/d\/([\w-]{10,})/.exec(u.pathname)?.[1]
    if (!id) return undefined
    if (kind === 'google-sheets') {
      const gid = /(?:^|[#&?])gid=(\d+)/.exec(u.hash)?.[1] ?? u.searchParams.get('gid') ?? '0'
      return `https://docs.google.com/spreadsheets/d/${id}/export?format=csv&gid=${gid}`
    }
    if (kind === 'google-docs') return `https://docs.google.com/document/d/${id}/export?format=txt`
    if (kind === 'google-slides') return `https://docs.google.com/presentation/d/${id}/export?format=txt`
  } catch {
    /* not a URL */
  }
  return undefined
}

export type ExportRead = { ok: true; text: string } | { ok: false; reason: string }

const EXPORT_CAP = 2_000_000

/**
 * OFFICE-A cause 2: Google answers `/export?format=txt` (and the sheet's csv) with a 302 to a signed `doc-XX-XX-docstext.googleusercontent.com` address. A `fetch` made BY THE PAGE
 * follows that redirect as a cross-origin credentialed request and Chromium blocks it (no CORS answer): in the live editors every read failed that way ("text export failed", 5 of 6
 * editor runs) and the page's own failed request even raised a new-endpoint question. The browser's own network stack does not have that rule (it is what the developer tools use to
 * load a resource): `Network.loadNetworkResource` for the tab's main frame with the tab's cookies follows the redirect and hands the body back as a stream. Same site, GET, read-only,
 * the tab's own session; the text is untrusted page content like any other read (the caller wraps it the same way).
 * Returns undefined when this route is not available (an older engine, a refused CDP call): the caller falls back to the page's own fetch.
 */
async function readViaNetwork(page: PageSession, exportUrl: string): Promise<ExportRead | undefined> {
  const api = page.api
  let handle: string | undefined
  try {
    const tree = await api.Page.getFrameTree({})
    const frameId = tree?.frameTree?.frame?.id
    if (typeof frameId !== 'string') return undefined
    const loaded = await api.Network.loadNetworkResource({ frameId, url: exportUrl, options: { disableCache: true, includeCredentials: true } })
    const res = loaded?.resource as { success?: boolean; httpStatusCode?: number; netErrorName?: string; stream?: string; headers?: Record<string, string> } | undefined
    if (!res || typeof res.success !== 'boolean') return undefined
    handle = typeof res.stream === 'string' ? res.stream : undefined
    if (!res.success) {
      const status = res.httpStatusCode
      if (typeof status === 'number' && status >= 400) return { ok: false, reason: `HTTP ${status}` }
      return undefined
    }
    const headers = res.headers ?? {}
    const contentType = Object.keys(headers).filter((k) => k.toLowerCase() === 'content-type').map((k) => String(headers[k]))[0] ?? ''
    if (/text\/html/i.test(contentType)) return { ok: false, reason: 'sign-in or access page instead of the file' }
    if (!handle) return { ok: true, text: '' }
    const chunks: Buffer[] = []
    let bytes = 0
    for (let i = 0; i < 400; i++) {
      const part = await api.IO.read({ handle, size: 262_144 })
      if (!part || typeof part.data !== 'string') break
      const buf = part.base64Encoded ? Buffer.from(part.data, 'base64') : Buffer.from(part.data, 'utf8')
      chunks.push(buf)
      bytes += buf.length
      if (part.eof || bytes > EXPORT_CAP * 3) break
    }
    let text = Buffer.concat(chunks).toString('utf8')
    if (text.charCodeAt(0) === 0xfeff) text = text.slice(1)
    return { ok: true, text: text.length > EXPORT_CAP ? text.slice(0, EXPORT_CAP) : text }
  } catch {
    return undefined
  } finally {
    if (handle) void Promise.resolve(api.IO.close({ handle })).catch(() => undefined)
  }
}

/** Reads the open Google file's own export in the tab's session. Read-only; capped at 2 MB of text. The browser's network route first, the page's own fetch as the fallback. */
export async function readGoogleExport(page: PageSession, exportUrl: string): Promise<ExportRead> {
  const viaNetwork = await readViaNetwork(page, exportUrl)
  if (viaNetwork) return viaNetwork
  return readViaPage(page, exportUrl)
}

/** The page's own fetch (same Google session as the tab): works when the export answers on the same origin; the fallback of the route above. */
async function readViaPage(page: PageSession, exportUrl: string): Promise<ExportRead> {
  const expr = `(async function(u){
    try {
      var r = await fetch(u, {credentials:'include'});
      if (!r.ok) return {error:'HTTP ' + r.status};
      var ct = r.headers.get('content-type') || '';
      if (/text\\/html/i.test(ct)) return {error:'sign-in or access page instead of the file'};
      var t = await r.text();
      return {text: t.length > 2000000 ? t.slice(0, 2000000) : t};
    } catch (e) { return {error: String(e && e.message || e)}; }
  })(${JSON.stringify(exportUrl)})`
  const r = await page.api.Runtime.evaluate({ expression: expr, awaitPromise: true, returnByValue: true })
  const v = r?.result?.value as { text?: string; error?: string } | undefined
  if (v && typeof v.text === 'string') return { ok: true, text: v.text }
  return { ok: false, reason: v?.error ?? 'no answer from the page' }
}

/**
 * Per-editor recipes for WRITING (OFFICE-A cause 3). The editors draw on a canvas, and keyboard chords (Ctrl+Alt+1, Ctrl+End) are not a way in, so every recipe uses typing, the
 * Name box, plain keys (Enter, Tab) and menu clicks. Returned with the snapshot / navigate result as `canvasEditorGuide`: constant text in plain words for the model, never page
 * content. Reading is separate (`read` returns the file's exported text), so a write is checked by reading again.
 */
export function canvasEditorGuide(kind: CanvasEditorKind): string | undefined {
  switch (kind) {
    case 'google-sheets':
      return [
        'Google Sheets: use grid_read (the sheet as rows of values, the active cell, the formula bar, the sheet names) and grid_write (a whole block in ONE step; it reads the block back and lists the cells that differ). Never type cell by cell; trust the read-back, not the click. read still returns the saved tab as CSV; check every write by reading again.',
        'grid_write also renames the file (op rename_file), adds or renames a sheet tab (add_sheet, rename_sheet) and sorts rows (op sort); a CSV given as text goes in with "csv".',
        'By hand (only when grid_write fails): to go to a cell click the textbox named "Name box", type the address (B2, or A1:C4 for a range), press Enter.',
        'To fill a cell: select it, type the value, press Enter (moves down) or Tab (moves right). A formula is typed starting with "=" (=SUM(B2:B6)) and Enter commits it.',
        'A whole table at once: grid_write with "at" and "rows" (one step, read back); by hand only: select the top-left cell, then act type with the rows joined by a new line and the cells by a tab character, and read it back to confirm.',
        'Menus are clicked, never opened with keys: click "Insert" then "Chart", "Data" then "Sort sheet", "Format" then "Number". Never use Ctrl or Alt chords.',
        'If the page shows "Trying to connect", wait until it says saved before the next write.',
      ].join(' ')
    case 'google-docs':
      return [
        'Google Docs: read returns the document as plain text; check every write by reading again.',
        'To write: click the textbox named "Document content", then act type the text (a new line starts a new paragraph).',
        'A heading: put the cursor on the line, click the styles drop-down in the toolbar (it shows "Normal text") and click "Heading 1" (or 2, 3); do this before typing the heading, then press Enter to go back to normal text.',
        'A table (the size grid is drawn on the canvas and cannot be clicked): click the toolbar button named "Search the menus", type "Insert table" and click the option "Insert Table: 3 columns x 4 rows" (pick the size you need); add a missing row or column the same way ("Insert column right", "Insert row below"). Type in a cell, press Tab to go to the next cell (Tab in the last cell adds a row).',
        'To reach the end of the document click into the text and scroll or press ArrowDown; never use Ctrl+End or any Ctrl or Alt chord.',
      ].join(' ')
    case 'google-slides':
      return 'Google Slides: read returns the text of the deck; check every write by reading again. Click a text box on the slide, then act type; add a slide with the toolbar "+" button or the "Slide" menu, never with keyboard chords.'
    default:
      return undefined
  }
}
