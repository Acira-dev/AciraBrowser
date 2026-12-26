// Ported from BrowserOS (https://github.com/browseros-ai/BrowserOS) packages/browser-mcp/src/tools/{upload,download}.ts, AGPL-3.0-or-later; modified for Acira.
//
// upload: facts list the file paths; run uses DOM.setFileInputFiles on a file input resolved from a ref.
// download: facts carry the destination URL; run clicks the ref (or navigates to the URL) and reports whether the
// page announced a download. Saving the file is the browser's job (Acira's download manager), not CDP's.

import { promises as fs } from 'node:fs'
import path from 'node:path'
import { z } from 'zod'
import { CdpToolError } from '../cdp/errors'
import { describeUploadTarget, dropFiles, locateUploadTarget, setInputFiles } from '../cdp/upload-target'
import type { ActionFacts, AciraTool } from '../contracts'
import { baseFacts, delay, err, makeGate, ok, requirePage, toToolErr } from './common'
import { assertTargetUnchanged, targetDrift, targetFor } from './facts'
import { lenientAbsoluteUrl, parseWebUrl } from './url'
import { DownloadEvidence } from './download-evidence'

/** How long the download tool waits for an item that is still being saved (Skyvern files.py waits up to 600 s; a step must not hold the run that long). */
const DOWNLOAD_END_WAIT_MS = 15_000

/** DL2: the answer of a question, or 'stopped' when the tool's own signal aborts first (Stop). */
function raceAbort<T extends string>(p: Promise<T>, signal: AbortSignal | undefined): Promise<T | 'stopped'> {
  if (!signal) return p
  if (signal.aborted) return Promise.resolve('stopped')
  return new Promise((resolve) => {
    const on = (): void => resolve('stopped')
    signal.addEventListener('abort', on, { once: true })
    void p.then(
      (v) => (signal.removeEventListener('abort', on), resolve(v)),
      () => (signal.removeEventListener('abort', on), resolve('stopped')),
    )
  })
}

const REF = z.string().regex(/^e\d+$/, 'refs look like e12 (from the snapshot)')
const tabArg = z.string().optional().describe('Tab id from the tabs tool. Optional when the task has exactly one tab.')

// ---------------------------------------------------------------------------------------------
// upload
// ---------------------------------------------------------------------------------------------

const uploadSchema = z
  .object({
    tab: tabArg,
    ref: REF.describe('Ref of what opens the file picker: the <input type="file"> itself, or the visible label / "Upload" / "Attach" button / drop zone that goes with it (the real input is usually hidden; do NOT click the button, the native file dialog would open). Acira finds the file input behind it, or drops the files onto the drop zone.'),
    files: z.array(z.string().min(1).max(1024)).min(1).max(10).describe('Absolute local file paths.'),
  })
  .strict()

function normalizeFiles(files: string[]): string[] {
  return files.map((file) => {
    if (file.includes('\0') || !path.isAbsolute(file)) {
      throw new CdpToolError('invalid_args', `upload: "${file.slice(0, 120)}" is not an absolute file path.`)
    }
    return path.normalize(file)
  })
}

export const uploadTool: AciraTool<z.infer<typeof uploadSchema>> = {
  name: 'upload',
  description:
    'Attach local files to a page. Pass the ref of the <input type="file"> OR of the visible control that goes with a hidden one: its label, an "Upload" / "Attach" / "Browse" button, or a drag-and-drop zone (the files are dropped onto it). Never click such a control to upload (that opens the native file dialog). Only files the user picked or named can be uploaded; other paths are blocked by policy.',
  inputSchema: uploadSchema,
  effect: 'write',
  async facts(ctx, args) {
    const { tab, page } = await requirePage(ctx, args.tab)
    const found = await locateUploadTarget(page, args.ref)
    // What receives the files (the real input behind a label/button, or the drop zone) is what the approval is bound to; a ref that
    // leads nowhere is described as itself and run() answers invalid_args.
    const target = found ? await describeUploadTarget(found.target, args.ref, found.documentId) : await targetFor(page, args.ref)
    return { ...baseFacts('upload', 'upload', 'write', tab), target, files: normalizeFiles(args.files) }
  },
  async run(ctx, args, facts) {
    const { gate, writes } = makeGate(ctx.signal)
    try {
      const files = normalizeFiles(args.files)
      const { tab, page } = await requirePage(ctx, args.tab)
      const found = await locateUploadTarget(page, args.ref)
      if (!found) {
        const now = await targetFor(page, args.ref)
        return err(
          'invalid_args',
          `Ref ${args.ref} is not a file input and no file input or drop zone is attached to it (it is ${now.role}${now.name ? ` "${now.name.slice(0, 40)}"` : ''}). Pass the ref of the upload button, label or drop zone for the file you want to add.`,
        )
      }
      // The element that receives the files must still be exactly what was approved (the page may swap it between approval and now).
      const now = await describeUploadTarget(found.target, args.ref, found.documentId)
      const drift = facts.target ? targetDrift(facts.target, now) : []
      if (drift.length > 0) {
        return err('target_changed', `The upload target for ${args.ref} changed after it was approved (${drift.join(', ')}). Take a new snapshot and decide again; nothing was sent.`)
      }
      for (const file of files) {
        const stat = await fs.stat(file).catch(() => undefined)
        if (!stat?.isFile()) return err('element_not_found', `File not found: ${path.basename(file)}`)
      }
      if (found.target.kind === 'input') {
        const done = await setInputFiles(found.target, files, gate)
        const names = done.names.length ? done.names.join(', ') : files.map((f) => path.basename(f)).join(', ')
        return ok(
          {
            text: `Attached ${files.length} file(s) (${names}) to the file input${found.target.how === 'self' ? '' : ` behind ${args.ref}`}. Check the page shows them (snapshot or diff) before submitting anything.`,
            tab: tab.tabId,
            via: 'file_input',
          },
          'done',
        )
      }
      await dropFiles(found.target, files, gate)
      return ok(
        {
          text: `Dropped ${files.length} file(s) (${files.map((f) => path.basename(f)).join(', ')}) onto the drop zone ${args.ref}. The page decides what to do with them: take a snapshot to check it shows the file(s) before continuing.`,
          tab: tab.tabId,
          via: 'drop',
        },
        'done',
      )
    } catch (error) {
      return toToolErr(error, { writes: writes() })
    }
  },
}

// ---------------------------------------------------------------------------------------------
// download
// ---------------------------------------------------------------------------------------------

const downloadSchema = z
  .object({
    tab: tabArg,
    ref: REF.optional().describe('Ref of the link/button that starts the download.'),
    url: z.string().max(4096).optional().describe('http(s) URL to download directly (when there is no element to click).'),
  })
  .strict()
  .refine((v) => Boolean(v.ref) !== Boolean(v.url), { message: 'Pass exactly one of "ref" or "url".' })

export const downloadTool: AciraTool<z.infer<typeof downloadSchema>> = {
  name: 'download',
  description:
    'Start a file download by opening a URL, or by a link/button (ref). To save a file, call this tool with the link\'s address (url) instead of pressing the link: pressing a link that starts a file makes the person answer a question. The file is saved by the browser into the downloads folder; executables and installers are blocked by policy.',
  inputSchema: downloadSchema,
  effect: 'write',
  async facts(ctx, args): Promise<ActionFacts> {
    const { tab, page } = await requirePage(ctx, args.tab)
    const facts = baseFacts('download', 'download', 'write', tab)
    if (args.ref) {
      const target = await targetFor(page, args.ref)
      return { ...facts, target, destinationUrl: target.href ?? target.formAction }
    }
    if (!args.url) throw new CdpToolError('invalid_args', 'download: pass "ref" or "url".')
    return { ...facts, destinationUrl: lenientAbsoluteUrl(args.url, tab.url) }
  },
  async run(ctx, args, facts) {
    const { gate, writes } = makeGate(ctx.signal)
    let evidence: DownloadEvidence | undefined
    try {
      const { tab, page } = await requirePage(ctx, args.tab)
      const before = page.downloads.length
      evidence = await DownloadEvidence.arm(ctx, tab, page, { strict: true, ...(facts.destinationUrl ? { expectUrl: facts.destinationUrl } : {}) }) // DL3: the click's own file is the agent's, nothing else the page starts meanwhile; EXEC5a 5: armed before the click / address, and the result says how it ENDED (finished / failed / blocked), not only "started"
      if (args.ref) {
        await assertTargetUnchanged(page, args.ref, facts.target)
        await page.input.click(args.ref, { gate })
      } else {
        const url = parseWebUrl(args.url ?? '', tab.url).href
        gate()
        // R1-WEBLANG: opening the address of a PDF / image shows it in the tab, nothing is downloaded (the person asked for a file in Downloads): the browser's own download of that address.
        if (ctx.host.downloadUrl) {
          let r = await ctx.host.downloadUrl(tab.tabId, url)
          // DL2: a question about THIS file (asked at the download event) is a flow: the call waits for the person's answer (the runtime's own approval wait: its time-out, its Stop), and on Allow the same address is
          // started once more under the one-time pass the answer left. At most two such rounds (a file that changed after the answer is judged again and may ask again).
          for (let round = 0; !r.ok && r.why === 'asked' && round < 2; round++) {
            const outcome = await raceAbort(r.ask, ctx.signal)
            if (outcome === 'denied') throw new CdpToolError('denied_by_user', 'The person said no, so nothing was saved. Tell them plainly that the file was not downloaded. Do not ask again or look for another way.')
            if (outcome === 'timeout') throw new CdpToolError('denied_by_user', 'The question about this file was not answered in time, so nothing was saved. Tell the person plainly; ask again only if they want the file.')
            if (outcome !== 'allowed') throw new CdpToolError('cancelled', 'The run was stopped before the person answered, so nothing was saved.')
            evidence.dispose()
            evidence = await DownloadEvidence.arm(ctx, tab, page) // the first, cancelled attempt is not this file's result
            r = await ctx.host.downloadUrl(tab.tabId, url, { noAsk: round === 1 }) // DL4 (F5): the last start never raises another card (the gate blocks it instead): no orphan card
            if (!r.ok && r.why === 'blocked' && round === 1) throw new CdpToolError('blocked_by_policy', 'The file changed twice between the question and the download, so nothing was saved. Tell the person plainly that nothing was saved and why. Do not try again.')
          }
          if (!r.ok) {
            throw new CdpToolError(
              r.why === 'blocked' || r.why === 'asked' ? 'blocked_by_policy' : 'navigation_failed',
              r.why === 'blocked' || r.why === 'asked'
                ? 'That file was not saved: the person\'s rules or the browser do not let that kind of file or that place through (programs, installers and scripts need their own OK). Tell the person plainly that nothing was saved and why, in everyday words (not "policy"); do not look for another way.'
                : r.why === 'not_started'
                  ? 'The address did not start a download within 8 s (it may not be a file). Say so; do not click around the page to force it.'
                  : 'That address could not be downloaded.',
            )
          }
          const ended = await evidence.finish(DOWNLOAD_END_WAIT_MS)
          return ok(
            {
              ...(ended?.data ?? {}),
              text: `${ended ? `${ended.text} ` : ''}Download started${r.filename ? `: ${r.filename}` : ''}. The browser saves it in the person's Downloads folder (they can open it from the browser's Downloads list). Tell the person the file name${r.filename ? '' : ' (the browser chose it)'} and that it is in Downloads.`,
              tab: tab.tabId,
              started: true,
              ...(r.filename ? { filename: r.filename } : {}),
            },
            'done',
          )
        }
        // A download answers Page.navigate with ERR_ABORTED: that is success here, not a failed navigation.
        await page.api.Page.navigate({ url })
      }
      for (let i = 0; i < 10 && page.downloads.length === before; i++) {
        await delay(300, ctx.signal)
      }
      const started = page.downloads.slice(before)
      // DL3: a file the browser held for a question about it: wait for the answer, start the same address once on Allow (never press the control a second time)
      const ended = started.length || args.ref ? await evidence.finishResolved(DOWNLOAD_END_WAIT_MS) : await evidence.finish(600)
      if (ended?.end === 'declined' || ended?.end === 'timed_out') throw new CdpToolError('denied_by_user', ended.text)
      if (ended?.end === 'stopped') throw new CdpToolError('cancelled', ended.text)
      // REVIEW C1: a link to a file the browser shows in the tab (a PDF, an image) moves the tab to it and saves nothing: say so, and give the normal way on (the address through the url form)
      const movedTo = !started.length && !ended && args.ref ? await ctx.host.getTab(tab.tabId).then((t) => (t?.url && t.url !== tab.url && /^https?:/i.test(t.url) ? t.url : undefined), () => undefined) : undefined
      return ok(
        {
          ...(ended?.data ?? {}),
          text: ended
            ? ended.text
            : started.length
              ? `Download started: ${started.map((d) => d.filename ?? d.url).join(', ')}.`
              : movedTo
                ? `The click opened ${movedTo.slice(0, 300)} in the tab; nothing was saved. If that address is the file the person asked for, call download again with url set to that address: the browser then saves it into Downloads.`
                : 'The action was performed; the page did not announce a download within 3 s (it may still be starting, or the click navigated instead).',
          tab: tab.tabId,
          started: started.length > 0 || Boolean(ended),
        },
        'done',
      )
    } catch (error) {
      return toToolErr(error, { writes: writes() })
    } finally {
      evidence?.dispose()
    }
  },
}
