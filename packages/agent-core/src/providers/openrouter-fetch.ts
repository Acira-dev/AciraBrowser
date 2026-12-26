// SPDX-License-Identifier: AGPL-3.0-or-later
// Ported from BrowserOS (https://github.com/browseros-ai/BrowserOS) packages/browseros-agent/apps/server/src/lib/openrouter-fetch.ts, AGPL-3.0-or-later; modified for Acira.

import { APICallError } from '@ai-sdk/provider'

/** Retry-After and rate-limit headers only reach the SDK via responseHeaders. */
function headersToRecord(headers: Headers): Record<string, string> {
  const record: Record<string, string> = {}
  headers.forEach((value, key) => {
    record[key] = value
  })
  return record
}

/**
 * Creates a fetch that extracts detailed error messages from OpenRouter-style APIs. OpenRouter
 * wraps provider errors in a generic "Provider returned error" message with the real reason in
 * `metadata.raw`; this intercepts HTTP errors and surfaces it.
 *
 * Throws APICallError (not a plain Error) so the AI SDK's retry mechanism and our chat-error
 * classifier work: `isRetryable` is derived from the status code (408, 409, 429, 500+).
 */
export function createOpenRouterCompatibleFetch(baseFetch: typeof fetch = globalThis.fetch): typeof fetch {
  return (async (url: RequestInfo | URL, options?: RequestInit) => {
    const response = await baseFetch(url, options)

    if (!response.ok) {
      const statusCode = response.status
      let errorMessage = `HTTP ${statusCode}: ${response.statusText}`
      let responseBody: string | undefined
      // `data` keeps the upstream code structured so the classifier branches on a field.
      let data: { code: string; raw?: unknown } | undefined

      try {
        responseBody = await response.clone().text()
        const parsed = JSON.parse(responseBody)
        if (parsed.error?.code) {
          data = { code: parsed.error.code, raw: parsed.error.metadata?.raw }
        }
        if (parsed.error?.message) {
          errorMessage = parsed.error.message
          if (parsed.error.code) errorMessage = `[${parsed.error.code}] ${errorMessage}`
          if (parsed.error.metadata?.raw) errorMessage += ` (${JSON.stringify(parsed.error.metadata.raw)})`
        }
      } catch {
        // Keep the default error message if parsing fails.
      }

      throw new APICallError({
        message: errorMessage,
        url: typeof url === 'string' ? url : url.toString(),
        requestBodyValues: {},
        statusCode,
        responseBody,
        responseHeaders: headersToRecord(response.headers),
        data,
      })
    }

    return response
  }) as typeof fetch
}
