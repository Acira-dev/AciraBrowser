// SPDX-License-Identifier: AGPL-3.0-only
// 22 Dec 2026 (the drawing the founder approved on 21 Dec, and "why isnt it glassy in the app"): while a question about money waits, the page it was asked on lies large behind the glass of its card, as drawn
// (the drawing had the print itself; the app is told only the page, so the page it is). The picture is the one the question already carries (its frame, the page when Acira asked): nothing new is taken.
// None when the question has no picture or its picture is held back (a filled card, a password, something private). The thread is not taken away: it fades under the picture and comes back when the question is answered.
import { useEffect, useRef, useState } from 'react'
import { useFlagOn } from '../ui/stateFlags'
import { shapeOf } from '../approvals/shape'
import { frameUrl } from '../ipc/frames'
import { pendingApprovalIds, useActiveRun } from '../state/runs'
import { useApp } from '../state/app'
import { moves, pace } from '@browser/features/agent-ui/motion'

export function PayStage({ chatId }: { chatId: string }) {
  const run = useActiveRun(chatId)
  // join 5 (22 Dec 2026): in full screen the live page window at the top right already shows the page, and the card stands on the plain panel; the soft picture is the side panel's only
  const side = useApp(s => s.surface !== 'page')
  const id = run ? pendingApprovalIds(run)[0] : undefined
  const a = id ? run!.approvals[id]?.request : undefined
  const src = side && a && ['pay', 'money'].includes(shapeOf(a.actionClass) ?? '') && a.frameSeq !== undefined && !a.frameNote ? frameUrl(a.runId, a.frameSeq) : undefined
  const soft = useSoftPicture(src)
  // build 37: the stage is there / is on, for the chat's sheet (ui/look.css .ap-chat[data-stage]); it was .ap-chat:has(> .ap-stage[data-on])
  // B15: when the question is answered the picture does not vanish in the first frame: it is the SAME element for the length of the fade (it only loses data-on, so it fades out over look.css's 460 ms), and the chat has the
  // same fade back (.ap-chat[data-stage] keeps the flag while it leaves). `leaving` is worked out in the render, so there is no frame in between in which the element is gone.
  // The held picture belongs to the chat it was shown in: another chat never shows it (the person switched chats, or answered and opened another within the fade). With reduced motion or the browser's Off there is no fade to wait for.
  const held = useRef<{ chatId: string; url: string } | null>(null)
  if (src && soft) held.current = { chatId, url: soft }
  if (held.current && held.current.chatId !== chatId) held.current = null
  const [, again] = useState(0)
  const leaving = !src && held.current !== null && moves()
  if (!src && held.current && !moves()) held.current = null
  useEffect(() => {
    if (src || held.current === null) return undefined
    const t = setTimeout(() => { held.current = null; again(n => n + 1) }, stageLeaveMs())
    return () => clearTimeout(t)
  }, [src, chatId])
  const stage = useRef<HTMLDivElement>(null); useFlagOn(stage, '.ap-chat', 'data-stage', src ? (soft ? 'on' : true) : leaving ? true : false)
  if (!src && !leaving) return null
  const pic = src ? soft : held.current?.url ?? null
  return (
    <div ref={stage} className="ap-stage" aria-hidden="true" data-on={src && soft ? true : undefined} data-leaving={leaving || undefined} data-testid="pay-stage">
      {pic && <img src={pic} alt="" draggable={false} />}
    </div>
  )
}
/** How long the picture stays while it leaves: the fade of .ap-stage (look.css, 460 ms times the browser's speed, --motion-scale) plus a frame. */
export const STAGE_FADE_MS = 460
export const stageLeaveMs = (): number => Math.round(STAGE_FADE_MS * pace()) + 40

/** the design notes (22 Dec 2026): the tab's picture, soft, never the page itself showing through. The picture is drawn once into a canvas a few dozen pixels wide; shown at the panel's size it is soft
 *  (the browser smooths it up), with no blur filter and nothing kept running. Null until it is ready, and when it cannot be drawn. */
export const SOFT_WIDTH = 36
function useSoftPicture(src: string | undefined): string | null {
  const [soft, setSoft] = useState<{ src: string; url: string } | null>(null)
  useEffect(() => {
    if (!src) return undefined
    let live = true
    const img = new Image()
    img.crossOrigin = 'anonymous' // the frames host answers the panel's origin (desktop/agent/protocol.cjs), so the canvas can be read back
    img.onload = () => {
      if (!live || !img.naturalWidth) return
      const w = SOFT_WIDTH, h = Math.max(1, Math.round(img.naturalHeight * w / img.naturalWidth))
      const c = document.createElement('canvas'); c.width = w; c.height = h
      const g = c.getContext('2d'); if (!g) return
      g.imageSmoothingQuality = 'high'; g.drawImage(img, 0, 0, w, h)
      try { setSoft({ src, url: c.toDataURL('image/png') }) } catch { /* a picture the panel may not read back: none */ }
    }
    img.src = src
    return () => { live = false }
  }, [src])
  return soft && soft.src === src ? soft.url : null
}
