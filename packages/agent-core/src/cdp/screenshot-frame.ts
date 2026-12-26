// Ported from BrowserOS (https://github.com/browseros-ai/BrowserOS) packages/browser-core/src/core/screenshot-frame.ts, AGPL-3.0-or-later; modified for Acira.
import type { ProtocolApi } from './protocol'

interface FrameTreeNode {
  frame: { id: string }
  childFrames?: FrameTreeNode[]
}

/** Finds a frame's depth in the page tree so annotation projection only handles safe frame cases. */
export async function frameDepth(
  pageSession: ProtocolApi,
  frameId: string,
): Promise<number | undefined> {
  const result = await pageSession.Page.getFrameTree()

  function visit(node: FrameTreeNode): number | undefined {
    if (node.frame.id === frameId) return 0
    for (const child of node.childFrames ?? []) {
      const depth = visit(child)
      if (depth !== undefined) return depth + 1
    }
    return undefined
  }

  return visit(result.frameTree as FrameTreeNode)
}
