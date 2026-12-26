// Ported in part from BrowserOS (https://github.com/browseros-ai/BrowserOS) packages/browser-core/src/core/screenshot*.ts (annotation
// geometry), AGPL-3.0-or-later; rewritten for Acira.
//
// Annotated screenshots, Acira style: the page is only READ. BrowserOS injected an overlay element into the page for the duration of
// the capture; here the capture is a plain CDP PNG and the boxes/labels are painted into its pixels in the main process
// (cdp/overlay-paint.ts), so the DOM is never mutated and the page cannot observe or interfere with the overlay. Password, card
// and one-time-code fields (and frames that cannot be inspected) are blacked out in the pixels BEFORE any label is drawn, because
// this path bypasses the host's own capture masking.

import { CdpToolError } from './errors'
import type { PageSession } from './page-sessions'
import { decodePng, encodePng } from './png'
import { type PaintLabel, type PaintRect, paintOverlay } from './overlay-paint'
import type { ProtocolApi } from './protocol'
import { classifyField, type RawElementInfo } from './target-facts'

const MAX_REFS = 2500
const REF_CHUNK = 200
const MIN_BOX = 4

export interface AnnotatedLabel {
  ref: string
  role: string
  name: string
}

export interface AnnotatedShot {
  png: Buffer
  labels: AnnotatedLabel[]
  /** Number of regions blacked out. */
  masked: number
  width: number
  height: number
  /** Where the pixels came from: the host's capturePage PNG, or Page.captureScreenshot. */
  source: 'host-png' | 'cdp'
  /** Refs of the snapshot that were not drawn (outside the viewport, zero-size, or over the cap). */
  skipped: number
}

type FieldAttrs = Pick<
  RawElementInfo,
  'tag' | 'type' | 'autocomplete' | 'id' | 'name' | 'placeholder' | 'ariaLabel' | 'labelsText' | 'roleAttr' | 'isEditable'
>

interface ScanResult {
  fields: Array<{ attrs: FieldAttrs; rect: PaintRect }>
  /** Frames whose document the page script could not read (cross-origin). */
  unscannable: PaintRect[]
}

/** Runs in each document world. Reads only. Rects are viewport CSS pixels of the scanned frame, same-origin iframes offset in. */
const SCAN_SCRIPT = `(function(){
  function visible(e){
    if(!e||!e.isConnected)return false;
    for(var p=e;p;p=p.parentElement||(p.getRootNode&&p.getRootNode().host)){
      var s=getComputedStyle(p);
      if(s.display==='none'||s.visibility==='hidden'||s.visibility==='collapse')return false;
    }
    var r=e.getBoundingClientRect();
    return r.width>0&&r.height>0;
  }
  function q(doc,sel){try{return Array.prototype.slice.call(doc.querySelectorAll(sel))}catch(e){return []}}
  function attr(el,n){return (el.getAttribute&&el.getAttribute(n))||''}
  var out={fields:[],unscannable:[]};
  function scan(doc,ox,oy,depth){
    q(doc,'input, textarea, [contenteditable="true"], [contenteditable=""], [role="textbox"], [role="combobox"], [role="spinbutton"]').forEach(function(el){
      if(out.fields.length>=400)return;
      var type=(attr(el,'type')||(typeof el.type==='string'?el.type:'')).toLowerCase();
      if(type==='hidden'||!visible(el))return;
      var lab='';
      try{if(el.labels&&el.labels.length)lab=Array.prototype.map.call(el.labels,function(l){return l.innerText||l.textContent||''}).join(' ')}catch(e){}
      var r=el.getBoundingClientRect();
      out.fields.push({attrs:{tag:(el.tagName||'').toLowerCase(),type:type,autocomplete:attr(el,'autocomplete').toLowerCase(),id:attr(el,'id'),name:attr(el,'name'),
        placeholder:attr(el,'placeholder'),ariaLabel:attr(el,'aria-label'),labelsText:lab.split(/\\s+/).join(' ').trim().slice(0,120),roleAttr:attr(el,'role'),isEditable:!!el.isContentEditable},
        rect:{x:r.left+ox,y:r.top+oy,width:r.width,height:r.height}});
    });
    q(doc,'iframe, frame').forEach(function(f){
      if(!visible(f))return;
      var r=f.getBoundingClientRect();
      var inner=null;
      try{inner=f.contentDocument}catch(e){}
      if(inner&&depth<3){scan(inner,ox+r.left+(f.clientLeft||0),oy+r.top+(f.clientTop||0),depth+1)}
      else out.unscannable.push({x:r.left+ox,y:r.top+oy,width:r.width,height:r.height});
    });
  }
  scan(document,0,0,0);
  return out;
})()`

const COLORS = {
  action: [26, 115, 232] as const, // button, link, tab, menu
  input: [217, 48, 37] as const, // text entry
  toggle: [24, 128, 56] as const, // checkbox, radio, switch, option
  other: [147, 52, 230] as const,
}

function colorFor(role: string): readonly [number, number, number] {
  if (/^(textbox|searchbox|textarea|combobox|spinbutton|Date|DateTime|InputTime|slider)$/.test(role)) return COLORS.input
  if (/^(checkbox|radio|switch|option|listbox|treeitem)$/.test(role)) return COLORS.toggle
  if (/^(button|link|tab|menuitem|menuitemcheckbox|menuitemradio|DisclosureTriangle)$/.test(role)) return COLORS.action
  return COLORS.other
}

function bbox(quads: number[][]): PaintRect | undefined {
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const q of quads) {
    for (let i = 0; i + 1 < q.length; i += 2) {
      minX = Math.min(minX, q[i] as number)
      maxX = Math.max(maxX, q[i] as number)
      minY = Math.min(minY, q[i + 1] as number)
      maxY = Math.max(maxY, q[i + 1] as number)
    }
  }
  if (!Number.isFinite(minX)) return undefined
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY }
}

async function nodeRect(session: ProtocolApi, backendNodeId: number): Promise<PaintRect | undefined> {
  try {
    const result = await session.DOM.getContentQuads({ backendNodeId })
    return bbox((result?.quads as number[][]) ?? [])
  } catch {
    return undefined
  }
}

/**
 * Top-left of a frame owner's CONTENT box (viewport CSS px): where the child frame's own viewport begins. getContentQuads reports the
 * border box, so an iframe with a border or padding would shift every rect inside it (NG-1); the box model's content quad does not.
 */
async function contentOrigin(session: ProtocolApi, backendNodeId: number): Promise<PaintRect | undefined> {
  try {
    const model = (await session.DOM.getBoxModel({ backendNodeId }))?.model as { content?: number[] } | undefined
    const box = model?.content && model.content.length >= 8 ? bbox([model.content]) : undefined
    if (box) return box
  } catch {
    /* fall back to the border box */
  }
  return nodeRect(session, backendNodeId)
}

const near = (a: PaintRect, b: PaintRect): boolean =>
  Math.abs(a.x - b.x) <= 3 && Math.abs(a.y - b.y) <= 3 && Math.abs(a.width - b.width) <= 3 && Math.abs(a.height - b.height) <= 3

async function scanFrame(session: ProtocolApi): Promise<ScanResult> {
  const result = await session.Runtime.evaluate({ expression: SCAN_SCRIPT, returnByValue: true })
  if (result.exceptionDetails || !result.result?.value) throw new Error('frame scan failed')
  return result.result.value as ScanResult
}

/** Rectangles (viewport CSS px) that must be blacked out: secret fields, plus any frame we could not inspect. */
export async function collectMaskRects(page: PageSession): Promise<PaintRect[]> {
  const { session } = await page.getSession()
  const masks: PaintRect[] = []
  const main = await scanFrame(session)
  const secret = (f: ScanResult['fields'][number]): boolean => {
    const cls = classifyField(f.attrs)
    return cls.isCredentialField || cls.isPaymentField || cls.isOtpField
  }
  for (const field of main.fields) if (secret(field)) masks.push(field.rect)

  // Cross-origin iframes that are separate CDP targets (Stripe-style payment frames): scan each in its own session, offset by its owner.
  const scannedOwners: PaintRect[] = []
  for (const frameId of page.frames.oopifFrames()) {
    let ownerRect: PaintRect | undefined
    let origin: PaintRect | undefined
    try {
      const owner = await session.DOM.getFrameOwner({ frameId })
      ownerRect = await nodeRect(session, owner.backendNodeId as number)
      origin = (await contentOrigin(session, owner.backendNodeId as number)) ?? ownerRect
    } catch {
      ownerRect = undefined
    }
    if (!ownerRect || !origin) continue
    try {
      const inner = await scanFrame(page.frames.resolveFrameTarget(frameId).session)
      for (const field of inner.fields) {
        if (secret(field)) masks.push({ ...field.rect, x: field.rect.x + origin.x, y: field.rect.y + origin.y })
      }
      for (const blind of inner.unscannable) {
        masks.push({ ...blind, x: blind.x + origin.x, y: blind.y + origin.y })
      }
      scannedOwners.push(ownerRect)
    } catch {
      masks.push(ownerRect) // could not inspect it: black the whole frame out
    }
  }
  // A frame the main script could not read is only acceptable when its own session scan succeeded above.
  for (const blind of main.unscannable) {
    if (!scannedOwners.some((owner) => near(owner, blind))) masks.push(blind)
  }
  return masks.map((r) => ({ x: r.x - 2, y: r.y - 2, width: r.width + 4, height: r.height + 4 }))
}

/** Rects (viewport CSS px) for refs of the current snapshot, keyed by ref. Same-process frames report main-frame coordinates; OOPIF rects get their owner's offset. */
async function collectRefRects(
  page: PageSession,
  refs: Array<{ ref: string; backendNodeId: number; frameId: string | undefined }>,
  viewport: { width: number; height: number },
): Promise<Map<string, PaintRect>> {
  const { session: root } = await page.getSession()
  const offsets = new Map<string, PaintRect | null>()
  const offsetFor = async (frameId: string): Promise<PaintRect | null> => {
    const cached = offsets.get(frameId)
    if (cached !== undefined) return cached
    let rect: PaintRect | null = null
    try {
      const owner = await root.DOM.getFrameOwner({ frameId })
      rect = (await contentOrigin(root, owner.backendNodeId as number)) ?? null
    } catch {
      rect = null
    }
    offsets.set(frameId, rect)
    return rect
  }
  const out = new Map<string, PaintRect>()
  for (let i = 0; i < refs.length; i += REF_CHUNK) {
    await Promise.all(
      refs.slice(i, i + REF_CHUNK).map(async (entry) => {
        const oopif = entry.frameId !== undefined && page.frames.isOopif(entry.frameId)
        const session = oopif ? page.frames.resolveFrameTarget(entry.frameId).session : root
        let rect = await nodeRect(session, entry.backendNodeId)
        if (!rect) return
        if (oopif) {
          const owner = await offsetFor(entry.frameId as string)
          if (!owner) return
          rect = { ...rect, x: rect.x + owner.x, y: rect.y + owner.y }
        }
        if (rect.width < MIN_BOX || rect.height < MIN_BOX) return
        if (rect.x + rect.width <= 0 || rect.y + rect.height <= 0 || rect.x >= viewport.width || rect.y >= viewport.height) return
        out.set(entry.ref, rect)
      }),
    )
  }
  return out
}

export interface AnnotateOptions {
  signal?: AbortSignal
  /**
   * Preferred pixel source: the host's own PNG capture (wc.capturePage: ~86 ms even on a hidden tab, versus 2.6 s for the first
   * Page.captureScreenshot there). Returns undefined/non-PNG bytes when the host cannot supply one, then CDP is used.
   */
  capturePng?: () => Promise<Uint8Array | undefined>
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47]
const isPng = (bytes: Uint8Array | undefined): bytes is Uint8Array =>
  !!bytes && bytes.byteLength > 8 && PNG_SIGNATURE.every((b, i) => bytes[i] === b)

/**
 * Takes a fresh snapshot (so the drawn refs are exactly the refs `act` accepts), captures the viewport as PNG through CDP, and
 * paints masks + ref labels into the pixels. Never mutates the page. Throws CdpToolError('internal') when the image cannot be
 * produced safely (unsupported PNG, mask scan failed); the screenshot tool then falls back to the host's masked capture.
 */
export async function captureAnnotatedScreenshot(page: PageSession, opts: AnnotateOptions = {}): Promise<AnnotatedShot> {
  const snapshot = await page.retryRead(() => page.observer.snapshot())
  const { session } = await page.getSession()
  // window.innerWidth/innerHeight (scrollbars included, page zoom applied) is what both capture paths cover: capturePage
  // returns the whole view, CDP the layout viewport. image width / innerWidth is therefore the exact css-px -> pixel scale.
  const size = await session.Runtime.evaluate({
    expression: '({ width: window.innerWidth, height: window.innerHeight })',
    returnByValue: true,
  }).then((r: any) => r?.result?.value as { width?: number; height?: number } | undefined)
  const viewport = { width: Number(size?.width), height: Number(size?.height) }
  if (!(viewport.width > 0 && viewport.height > 0)) throw new CdpToolError('internal', 'The tab has no visible viewport to capture.', true)

  // Capture first, then read geometry immediately: the boxes describe the page as it was in the image.
  let source: 'host-png' | 'cdp' = 'cdp'
  let pngBytes: Uint8Array | undefined
  if (opts.capturePng) {
    pngBytes = await opts.capturePng().catch(() => undefined)
    if (isPng(pngBytes)) source = 'host-png'
    else pngBytes = undefined
  }
  if (!pngBytes) {
    const shot = await session.Page.captureScreenshot({ format: 'png', fromSurface: true })
    pngBytes = Buffer.from(String(shot.data), 'base64')
  }
  const [rects, masks] = await Promise.all([
    collectRefRects(
      page,
      [...snapshot.refs.byRef.values()]
        .sort((a, b) => Number(a.ref.slice(1)) - Number(b.ref.slice(1)))
        .slice(0, MAX_REFS)
        .map((e) => ({ ref: e.ref, backendNodeId: e.backendNodeId, frameId: e.frameId })),
      viewport,
    ),
    collectMaskRects(page),
  ])

  let image: ReturnType<typeof decodePng>
  try {
    image = decodePng(pngBytes)
  } catch (error) {
    throw new CdpToolError('internal', `Could not annotate the screenshot: ${error instanceof Error ? error.message : String(error)}`)
  }
  const scale = image.width / viewport.width
  const toPixels = (r: PaintRect): PaintRect => ({ x: r.x * scale, y: r.y * scale, width: r.width * scale, height: r.height * scale })

  const labels: PaintLabel[] = []
  const described: AnnotatedLabel[] = []
  for (const [ref, rect] of rects) {
    const entry = snapshot.refs.get(ref)
    if (!entry) continue
    labels.push({ text: ref, rect: toPixels(rect), color: colorFor(entry.role) })
    described.push({ ref, role: entry.role, name: entry.name })
  }
  paintOverlay(image, { masks: masks.map(toPixels), labels, fontScale: scale >= 1.5 ? 3 : 2 })

  return {
    png: encodePng(image),
    labels: described,
    masked: masks.length,
    width: image.width,
    height: image.height,
    source,
    skipped: snapshot.refs.size - described.length,
  }
}
