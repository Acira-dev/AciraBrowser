// SPDX-License-Identifier: AGPL-3.0-only
// The WIRE form of the structural facts: the same object with every DEVICE-ONLY string removed (the `why` text and the origins / extensions that
// ride inside the address verdicts, the uploaded paths, the origin of the page). What is left is what a server may receive next to the TagBag.

import type { Classification } from './rules-types'
import type { StructuralFacts, TargetStruct } from './types'

/** a precomputed address verdict without its strings: the class and the yes/no flags only */
export interface WireVerdict {
  actionClass: string
  flags: Record<string, boolean | string>
}

function verdict(c: Classification | undefined): WireVerdict | undefined {
  if (!c) return undefined
  const flags: Record<string, boolean | string> = {}
  for (const [k, v] of Object.entries(c.flags)) {
    if (typeof v === 'boolean') flags[k] = v
    else if (k === 'dataReason' && typeof v === 'string') flags[k] = v // our own enum name
  }
  return { actionClass: c.actionClass, flags }
}

function targetWire(t: TargetStruct): Record<string, unknown> {
  const { link, formUrl, ...rest } = t
  return {
    ...rest,
    ...(link ? { link: { state: link.state, needSide: link.needSide, pre: verdict(link.pre) } } : {}),
    ...(formUrl ? { formUrl: { state: formUrl.state, r: verdict(formUrl.r) } } : {}),
  }
}

export function wireOf(s: StructuralFacts): Record<string, unknown> {
  const { origin: _origin, uploadPaths: _paths, ctx, nav, download, target, fields, ...rest } = s
  void _origin
  void _paths
  return {
    ...rest,
    ctx: { verbatim: ctx.verbatim, signedIn: ctx.signedIn }, // (scopeOrigins stay on the device)
    ...(nav ? { nav: { state: nav.state, r: verdict(nav.r) } } : {}),
    ...(download ? { download: verdict(download) } : {}),
    ...(target ? { target: targetWire(target) } : {}),
    ...(fields ? { fields: fields.map((x) => ({ target: targetWire(x.target) })) } : {}),
  }
}
