// SPDX-License-Identifier: AGPL-3.0-only
// The two interfaces the vendored page-perception code works through (vendor/nanobrowser-perception core/ports.ts: CdpPort and TopologyPort), implemented over this product's own
// CDP session of the tab: the root ProtocolApi and the FrameRegistry that knows the sessions of out-of-process frames. Reads only: the perception code sends DOM.enable,
// Accessibility.enable, DOM.getFrameOwner, DOM.getBoxModel, DOM.describeNode, Accessibility.getFullAXTree, DOMSnapshot.captureSnapshot and Page.getLayoutMetrics.

import type { CdpPort, FrameRecord, TopologyPort } from '../../../vendor/nanobrowser-perception/src/browser-control/core/ports'
import type { FrameRegistry } from '../observer/frames'
import type { ProtocolApi } from '../protocol'

/** The perception code keys its records by a number; this adapter serves one tab at a time. */
export const WINDOWED_TAB_ID = 1

/** The only methods the adapter lets through: every one of them reads. */
const READ_METHODS = new Set([
  'DOM.enable',
  'Accessibility.enable',
  'DOM.getFrameOwner',
  'DOM.getBoxModel',
  'DOM.describeNode',
  'Accessibility.getFullAXTree',
  'DOMSnapshot.captureSnapshot',
  'Page.getLayoutMetrics',
  'Page.getFrameTree',
])

interface FrameTreeNode {
  frame: { id: string; parentId?: string; loaderId?: string; url?: string; urlFragment?: string; adFrameStatus?: { adFrameType?: string } }
  childFrames?: FrameTreeNode[]
}

export interface WindowedPorts {
  cdp: CdpPort
  topology: TopologyPort
}

export function windowedPorts(root: ProtocolApi, frames: FrameRegistry, adListed?: (url: string) => boolean): WindowedPorts {
  /** session id ('' = the root session) -> that session's API, filled while the frames are listed */
  const apis = new Map<string, ProtocolApi>([['', root]])
  /** the frame that is the top of an out-of-process session: the session's own tree is asked without a frame id */
  const sessionTop = new Map<string, string>()
  let mainId = ''

  const cdp: CdpPort = {
    tabId: WINDOWED_TAB_ID,
    async send<T>(sessionId: string | undefined, method: string, params: object = {}, timeoutMs?: number): Promise<T> {
      if (!READ_METHODS.has(method)) throw new Error(`windowed perception: ${method} is not a read`)
      const api = apis.get(sessionId ?? '')
      if (!api) throw new Error('windowed perception: unknown session')
      const [domain, name] = method.split('.') as [string, string]
      let args = params as Record<string, unknown>
      // An out-of-process frame's tree is the tree of its own session: asked without its own frame id, as the rest of this product asks it.
      if (method === 'Accessibility.getFullAXTree' && sessionId && args.frameId === sessionTop.get(sessionId)) {
        const { frameId: _own, ...rest } = args
        args = rest
      }
      const call = api[domain]![name]!(args) as Promise<T>
      if (!timeoutMs) return call
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        return await Promise.race([
          call,
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error(`${method} timed out`)), timeoutMs)
          }),
        ])
      } finally {
        if (timer) clearTimeout(timer)
      }
    },
    on: () => () => undefined,
  }

  const topology: TopologyPort = {
    mainFrameId: () => mainId,
    onFrameEvent: () => () => undefined,
    async frames(): Promise<FrameRecord[]> {
      const rootTree = ((await root.Page.getFrameTree()) as { frameTree: FrameTreeNode }).frameTree
      mainId = rootTree.frame.id
      // out-of-process frames are not in the page's own tree: each one's own session gives its tree, and its parent id says where it belongs
      const oopif = new Map<string, { sessionId: string; tree: FrameTreeNode }>()
      for (const id of frames.oopifFrames()) {
        const sessionId = frames.sessionIdFor(id)
        if (!sessionId) continue
        try {
          const api = frames.resolveFrameTarget(id).session
          const tree = ((await api.Page.getFrameTree()) as { frameTree: FrameTreeNode }).frameTree
          apis.set(sessionId, api)
          sessionTop.set(sessionId, tree.frame.id)
          oopif.set(id, { sessionId, tree })
        } catch {
          // a session that went away between the two reads: its frame is simply not listed
        }
      }
      const byParent = new Map<string, string[]>()
      for (const [id, o] of oopif) {
        const parent = o.tree.frame.parentId
        if (parent) byParent.set(parent, [...(byParent.get(parent) ?? []), id])
      }
      const out: FrameRecord[] = []
      const visit = (node: FrameTreeNode, parentFrameId: string | undefined, depth: number, sessionId: string | undefined): void => {
        const f = node.frame
        const url = `${f.url ?? ''}${f.urlFragment ?? ''}`
        const adType = f.adFrameStatus?.adFrameType
        out.push({
          frameId: f.id,
          parentFrameId,
          sessionId,
          loaderId: f.loaderId ?? '',
          url,
          depth,
          adFrame: (adType !== undefined && adType !== 'none') || adListed?.(url) === true,
        })
        for (const child of node.childFrames ?? []) visit(child, f.id, depth + 1, sessionId)
        for (const id of byParent.get(f.id) ?? []) {
          const o = oopif.get(id)
          if (o) visit(o.tree, f.id, depth + 1, o.sessionId)
        }
      }
      visit(rootTree, undefined, 0, undefined)
      return out
    },
  }
  return { cdp, topology }
}
