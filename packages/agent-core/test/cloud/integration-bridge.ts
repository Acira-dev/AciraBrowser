// SPDX-License-Identifier: AGPL-3.0-only
// Re-exports for services/acira-cloud/integration (which has no node_modules): the AI SDK, B's model factory and the cloud client,
// resolved from agent-core where they are installed.
export { generateText, streamText } from 'ai'
export { createLanguageModel } from '../../src/providers/factory'
export * from '../../src/cloud'
