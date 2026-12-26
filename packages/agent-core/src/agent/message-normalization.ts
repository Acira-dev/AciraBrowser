// SPDX-License-Identifier: AGPL-3.0-or-later
// Ported from BrowserOS (https://github.com/browseros-ai/BrowserOS) packages/browseros-agent/apps/server/src/agent/message-normalization.ts, AGPL-3.0-or-later; modified for Acira.

import type {
  FilePart,
  ImagePart,
  ModelMessage,
  ToolModelMessage,
  ToolResultPart,
  UserContent,
  UserModelMessage,
} from 'ai'
import type { ProviderKind } from '../contracts'
import { stripToolResultOutput } from './compaction-content'

type ToolResultOutput = ToolResultPart['output']
type ToolResultContentPart = Extract<ToolResultOutput, { type: 'content' }>['value'][number]
type UserMessagePart = Exclude<UserContent, string>[number]
type UserMediaPart = Extract<UserMessagePart, ImagePart | FilePart>

export interface MessageNormalizationOptions {
  /** The model can see images at all. When false, media is dropped (text placeholder only). */
  supportsImages: boolean
  /** The provider carries media inside tool results. When false, media moves to a follow-up user message. */
  supportsMediaInToolResults: boolean
}

/** Which providers reliably serialize image/file content inside a tool result. */
export function supportsToolResultMediaTransport(kind: ProviderKind, modelId: string): boolean {
  switch (kind) {
    case 'anthropic':
    case 'openai':
      return true
    case 'google': {
      const id = modelId.toLowerCase()
      return id.includes('gemini-3') || /gemini-[4-9]/.test(id)
    }
    default:
      // openrouter (unknown upstream), ollama, lmstudio, openai-compatible: chat-completions
      // serializers drop or reject media in tool messages.
      return false
  }
}

export function getMessageNormalizationOptions(
  kind: ProviderKind,
  modelId: string,
  supportsImages: boolean,
): MessageNormalizationOptions {
  return { supportsImages, supportsMediaInToolResults: supportsToolResultMediaTransport(kind, modelId) }
}

function buildToolResultMediaLabel(parts: UserMediaPart[]): string {
  const imageCount = parts.filter(
    (part) => part.type === 'image' || (part.type === 'file' && part.mediaType.startsWith('image/')),
  ).length
  if (imageCount === parts.length) return 'Attached image(s) from tool result:'
  if (imageCount === 0) return 'Attached file(s) from tool result:'
  return 'Attached files from tool result:'
}

function toolResultContentPartToUserMedia(part: ToolResultContentPart): UserMediaPart | null {
  switch (part.type) {
    // The canonical AI SDK v7 file part. Only the inline `data` variant carries bytes we can re-attach.
    case 'file': {
      if (part.data.type !== 'data') return null
      if (part.mediaType.startsWith('image/')) {
        return { type: 'image', image: part.data.data, mediaType: part.mediaType }
      }
      return { type: 'file', data: part.data.data, mediaType: part.mediaType, filename: part.filename }
    }
    case 'image-data':
      if (part.mediaType.startsWith('image/')) return { type: 'image', image: part.data, mediaType: part.mediaType }
      return { type: 'file', data: part.data, mediaType: part.mediaType }
    case 'file-data':
      if (part.mediaType.startsWith('image/')) return { type: 'image', image: part.data, mediaType: part.mediaType }
      return { type: 'file', data: part.data, mediaType: part.mediaType, filename: part.filename }
    default:
      return null
  }
}

function normalizeToolMessageForModel(message: ToolModelMessage, supportsImages: boolean): ModelMessage[] {
  let extractedMedia: UserMediaPart[] = []
  let changed = false

  const content = message.content.map((part) => {
    if (part.type !== 'tool-result' || part.output.type !== 'content') return part
    changed = true
    if (supportsImages) {
      extractedMedia = [
        ...extractedMedia,
        ...part.output.value
          .map(toolResultContentPartToUserMedia)
          .filter((mediaPart): mediaPart is UserMediaPart => mediaPart !== null),
      ]
    }
    return { ...part, output: stripToolResultOutput(part.output) }
  })

  if (!changed) return [message]

  const normalizedToolMessage: ToolModelMessage = { ...message, content }
  if (extractedMedia.length === 0) return [normalizedToolMessage]

  const mediaMessage: UserModelMessage = {
    role: 'user',
    content: [{ type: 'text', text: buildToolResultMediaLabel(extractedMedia) }, ...extractedMedia],
  }
  return [normalizedToolMessage, mediaMessage]
}

/**
 * Providers that cannot carry media inside a tool result get it moved to a follow-up user
 * message. Runs on model messages before each step (prepareStep), not inside the screenshot tool.
 */
export function normalizeMessagesForModel(messages: ModelMessage[], options: MessageNormalizationOptions): ModelMessage[] {
  if (options.supportsMediaInToolResults && options.supportsImages) return messages

  let changed = false
  const normalized: ModelMessage[] = []

  for (const message of messages) {
    if (message.role !== 'tool') {
      normalized.push(message)
      continue
    }
    // Native-media providers with a non-vision model still need images stripped from tool results.
    const replacement = options.supportsMediaInToolResults
      ? stripMediaOnly(message)
      : normalizeToolMessageForModel(message, options.supportsImages)
    if (replacement.length !== 1 || replacement[0] !== message) changed = true
    normalized.push(...replacement)
  }
  return changed ? normalized : messages
}

function stripMediaOnly(message: ToolModelMessage): ModelMessage[] {
  let changed = false
  const content = message.content.map((part) => {
    if (part.type !== 'tool-result' || part.output.type !== 'content') return part
    changed = true
    return { ...part, output: stripToolResultOutput(part.output) }
  })
  return changed ? [{ ...message, content }] : [message]
}

/**
 * @ai-sdk/openai-compatible re-emits an assistant reasoning part as a top-level
 * `reasoning_content` request field, which is response-only; strict gateways reject a replayed
 * one with 400/422. The assistant turn a multi-step loop generates mid-run is replayed from the
 * running steps, so it is stripped here at the model-message boundary (every step).
 */
export function stripReasoningFromModelMessages(messages: ModelMessage[]): ModelMessage[] {
  let changed = false
  const result: ModelMessage[] = []

  for (const message of messages) {
    if (message.role !== 'assistant' || typeof message.content === 'string') {
      result.push(message)
      continue
    }
    const content = message.content.filter((part) => part.type !== 'reasoning')
    if (content.length === message.content.length) {
      result.push(message)
      continue
    }
    changed = true
    // A reasoning-only assistant turn would serialize to an empty message, which strict providers reject.
    if (content.length === 0) continue
    result.push({ ...message, content })
  }
  return changed ? result : messages
}
