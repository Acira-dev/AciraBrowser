// SPDX-License-Identifier: AGPL-3.0-only
// Maps the dispatcher's ToolResult onto MCP CallToolResult. Page text arrives already enveloped
// ([UNTRUSTED ...]) by R/C; this layer never reads it, never adds secrets, never rewords policy messages.

import type { ToolErrorCode, ToolResult } from '../contracts'

export type McpContent =
  | { type: 'text'; text: string }
  | { type: 'image'; data: string; mimeType: string }

export interface McpToolResult {
  content: McpContent[]
  isError?: boolean
  [k: string]: unknown
}

function text(t: string): McpContent {
  return { type: 'text', text: t }
}

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

/** String, `{text,...}`, `{image:{mediaType,base64},...}`, MCP-style content blocks, or JSON. */
export function contentFromData(data: unknown): McpContent[] {
  if (typeof data === 'string') return [text(data)]
  if (Array.isArray(data) && data.every((b) => isObj(b) && (b.type === 'text' || b.type === 'image'))) {
    return data.map((b: any) =>
      b.type === 'image' ? { type: 'image', data: String(b.data), mimeType: String(b.mimeType ?? 'image/jpeg') } : text(String(b.text)),
    )
  }
  if (isObj(data)) {
    const out: McpContent[] = []
    const rest: Record<string, unknown> = { ...data }
    const img = data.image
    if (isObj(img) && typeof img.base64 === 'string') {
      out.push({ type: 'image', data: img.base64, mimeType: String(img.mediaType ?? 'image/jpeg') })
      delete rest.image
    }
    if (typeof data.text === 'string') {
      const { text: body, ...meta } = rest
      const header = Object.keys(meta).length ? `${JSON.stringify(meta)}\n` : ''
      out.unshift(text(`${header}${String(body)}`))
      return out
    }
    if (Object.keys(rest).length > 0 || out.length === 0) out.unshift(text(JSON.stringify(rest)))
    return out
  }
  return [text(data === undefined ? 'ok' : JSON.stringify(data))]
}

export function toMcpResult(r: ToolResult): McpToolResult {
  if (r.ok) return { content: contentFromData(r.data) }
  return {
    isError: true,
    content: [text(JSON.stringify({ status: 'error', code: r.code, message: r.message, delivery: r.delivery, retryable: r.retryable }))],
  }
}

/** A tool error built by the MCP layer itself (lease, scope, rate limit). Nothing was sent to the page. */
export function mcpError(code: ToolErrorCode, message: string): McpToolResult {
  return toMcpResult({ ok: false, delivery: 'not_sent', code, message, retryable: false })
}

/** Non-error status the agent is expected to act on (retry, or call acira_await_approval). */
export function mcpStatus(status: string, fields: Record<string, unknown> = {}): McpToolResult {
  return { content: [text(JSON.stringify({ status, ...fields }))] }
}
