// Ported from BrowserOS (https://github.com/browseros-ai/BrowserOS) packages/browser-mcp/src/tools/screenshot.ts, AGPL-3.0-or-later; modified for Acira.
//
// Plain screenshots go through host.captureTab (spike S-2: wc.capturePage is the fast, fresh path on hidden-but-attached tabs,
// with a capped CDP fallback inside the host); the host masks password/card/one-time-code fields. `annotate: true` is the one
// exception: it captures a PNG over CDP and paints ref labels into the pixels (cdp/annotate.ts) after blacking out the same field
// classes itself. The page is only read, never modified; if the annotated image cannot be produced safely the tool falls back to
// the host's masked capture.

import { z } from 'zod'
import { captureAnnotatedScreenshot } from '../cdp/annotate'
import type { AciraTool } from '../contracts'
import { baseFacts, err, ok, requirePage, requireTab, toToolErr } from './common'
import { hasFilledValues, pageShowsFilledValue } from './secrets'

/** VAULT2: said instead of a picture of a page that shows something the vault typed (fixed words, never the value). */
export const NO_PICTURE_TEXT = 'No picture was taken: this page is showing something your vault typed for you, and a picture could show it to the AI. Use the page text (snapshot or read) instead.'

const schema = z
  .object({
    tab: z.string().optional().describe('Tab id from the tabs tool. Optional when the task has exactly one tab.'),
    annotate: z
      .boolean()
      .optional()
      .describe('Draw each interactive element\'s ref (e12) on the image, so you can match what you see to refs for act. Refs come from a fresh snapshot and are valid immediately. Only the image is drawn on, never the page.'),
    quality: z.number().int().min(20).max(90).optional().describe('JPEG quality (default 60; ignored when annotate is true).'),
  })
  .strict()

const MAX_LISTED = 120

/**
 * wc.capturePage on a hidden-but-attached tab can return the frame BEFORE the latest DOM change (harness: text typed 300 ms
 * earlier was missing from the first capture and present in the next). A throwaway capture first makes the real one fresh;
 * it costs ~50-90 ms and is only done for background tabs.
 */
async function capture(
  ctx: { host: { captureTab: (id: string, o?: any) => Promise<Uint8Array> } },
  tabId: string,
  visible: boolean,
  opts: Record<string, unknown>,
): Promise<Uint8Array> {
  if (!visible) await withTimeout(ctx.host.captureTab(tabId, opts), 12_000).catch(() => undefined)
  return withTimeout(ctx.host.captureTab(tabId, opts), 12_000)
}

export const screenshotTool: AciraTool<z.infer<typeof schema>> = {
  name: 'screenshot',
  description:
    "Screenshot of the tab's current viewport (password, card and one-time-code fields are masked). Use when the snapshot is not enough: visual layout, images, charts. With annotate:true every interactive element in view is boxed and labelled with its ref. Works on background tabs.",
  inputSchema: schema,
  effect: 'read',
  async facts(ctx, args) {
    const tab = await requireTab(ctx, args.tab)
    return baseFacts('screenshot', 'screenshot', 'read', tab)
  },
  async run(ctx, args) {
    try {
      const tab = await requireTab(ctx, args.tab)
      let note = ''
      // VAULT2: the field blanking below only knows password / card / code boxes; a page that copied a filled value anywhere else gets no picture at all
      if (hasFilledValues(ctx.host)) {
        try {
          const { page } = await requirePage(ctx, args.tab)
          if (await pageShowsFilledValue(ctx.host, page as never)) return ok({ text: NO_PICTURE_TEXT, tab: tab.tabId, withheld: true })
        } catch {
          /* no page session: the host's masked capture below is the only path */
        }
      }
      if (args.annotate) {
        try {
          const { page } = await requirePage(ctx, args.tab)
          const shot = await captureAnnotatedScreenshot(page, {
            signal: ctx.signal,
            // The host may not support PNG (older hosts ignore `format`); annotate checks the signature and falls back to CDP.
            capturePng: () => capture(ctx, tab.tabId, tab.visible, { format: 'png', mask: true }),
          })
          const listed = shot.labels.slice(0, MAX_LISTED).map((l) => `${l.ref} ${l.role}${l.name ? ` ${JSON.stringify(l.name.slice(0, 60))}` : ''}`)
          const more = shot.labels.length > MAX_LISTED ? `\n... and ${shot.labels.length - MAX_LISTED} more labelled elements` : ''
          return ok({
            text: [
              `Screenshot of tab ${tab.tabId} with ${shot.labels.length} elements labelled by ref (valid for act right now).`,
              'Box colours: blue = buttons/links/tabs, red = text fields, green = checkboxes/options, purple = other.',
              shot.masked > 0 ? `${shot.masked} password/card/code region(s) are blacked out.` : '',
              listed.join('\n') + more,
            ]
              .filter(Boolean)
              .join('\n'),
            image: { mediaType: 'image/png', base64: shot.png.toString('base64') },
            tab: tab.tabId,
            annotated: true,
            source: shot.source,
            labelled: shot.labels.length,
            masked: shot.masked,
          })
        } catch (error) {
          if (ctx.signal.aborted) return toToolErr(error, { effect: 'read' })
          note = ` (Labels unavailable: ${error instanceof Error ? error.message : String(error)}. Plain screenshot instead.)`
        }
      }
      const bytes = await capture(ctx, tab.tabId, tab.visible, { quality: args.quality ?? 60, mask: true })
      if (bytes.byteLength === 0) {
        return err('internal', 'The screenshot came back empty (the tab may be frozen or not painted yet). Try again.', 'not_sent', true)
      }
      return ok({
        text: `Screenshot of tab ${tab.tabId}.${note}`,
        image: { mediaType: 'image/jpeg', base64: Buffer.from(bytes).toString('base64') },
        tab: tab.tabId,
      })
    } catch (error) {
      return toToolErr(error, { effect: 'read' })
    }
  },
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`screenshot timed out after ${ms} ms`)), ms)
    }),
  ]).finally(() => timer && clearTimeout(timer))
}
