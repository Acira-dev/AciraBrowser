// SPDX-License-Identifier: AGPL-3.0-only
// Builds the AI SDK model for a provider row that carries a preset (presets.ts). Mirrors BrowserOS provider-factory.ts @ a7e536e
// (AGPL-3.0-or-later; createAzureFactory / createBedrockFactory ideas) but uses the official @ai-sdk/* packages for every vendor that has one.
// Like factory.ts it never falls back to process.env: the SDK packages read AZURE_API_KEY, AWS_*, GOOGLE_VERTEX_*, MISTRAL_API_KEY... when a
// setting is undefined, so every credential is passed explicitly and a missing one throws a plain-words ProviderConfigError instead.

import { createAmazonBedrock } from '@ai-sdk/amazon-bedrock'
import { createAnthropic } from '@ai-sdk/anthropic'
import { createAzure } from '@ai-sdk/azure'
import { createBaseten } from '@ai-sdk/baseten'
import { createCerebras } from '@ai-sdk/cerebras'
import { createDeepSeek } from '@ai-sdk/deepseek'
import { createFireworks } from '@ai-sdk/fireworks'
import { createGateway } from '@ai-sdk/gateway'
import { createVertex } from '@ai-sdk/google-vertex'
import { createVertexAnthropic } from '@ai-sdk/google-vertex/anthropic'
import { createGroq } from '@ai-sdk/groq'
import { createMistral } from '@ai-sdk/mistral'
import { createOpenAICompatible } from '@ai-sdk/openai-compatible'
import { createTogetherAI } from '@ai-sdk/togetherai'
import { createXai } from '@ai-sdk/xai'
import type { LanguageModel } from 'ai'
import { JWT } from 'google-auth-library'
import type { ResolvedProvider } from '../contracts'
import { ProviderConfigError } from './factory'
import { applicableFields, isSecretField, presetById, requestHeadersFor, resolvePresetBaseUrl, unpackSecrets } from './presets'

export interface PresetModelOptions {
  fetch?: typeof fetch
}

/** Vertex: a pasted service-account key, checked for the two fields the auth library needs. Never echoes the key. */
export function parseServiceAccount(json: string): { client_email: string; private_key: string; [k: string]: unknown } {
  let parsed: unknown
  try {
    parsed = JSON.parse(json)
  } catch {
    throw new Error('The service account key is not valid JSON. Paste the whole key file.')
  }
  const o = parsed as Record<string, unknown>
  if (!o || typeof o !== 'object' || typeof o.client_email !== 'string' || typeof o.private_key !== 'string') {
    throw new Error('That does not look like a service account key (it needs client_email and private_key).')
  }
  return o as { client_email: string; private_key: string }
}

/** The models of the Anthropic publisher on Vertex are named claude-*; everything else is a Gemini (Google publisher) model. */
export const isVertexClaude = (modelId: string): boolean => /(^|\/)claude/i.test(modelId)

export function createPresetModel(p: ResolvedProvider, opts: PresetModelOptions = {}): LanguageModel {
  const preset = presetById(p.preset?.id)
  if (!preset) throw new ProviderConfigError(p.kind, `Unknown provider "${String(p.preset?.id)}". Choose the provider again in AI settings.`)
  const fields = p.preset?.fields ?? {}
  const secrets = unpackSecrets(preset, p.apiKey)
  const fail = (message: string): never => {
    throw new ProviderConfigError(p.kind, `${preset.name}: ${message}`)
  }

  // O4: every single-line secret (an API key, an access key id, a secret access key, a session token, a gateway token) is trimmed, and said in plain words BEFORE anything is sent when it has a line break, a fancy dash or an
  // invisible character in it (a wrapped or copied paste): the network layer would refuse the header with words nobody can use. The multi-line secrets (a service account key file, extra headers) are left as they are.
  for (const f of preset.fields) {
    if (f.kind !== 'secret' || secrets[f.key] === undefined) continue
    const v = secrets[f.key]!.trim()
    if (/[^\x20-\x7e]/.test(v)) fail(`the ${f.label.replace(/\s*\(optional\)\s*$/i, '')} has a line break, a fancy dash or an invisible character in it (paste it again in AI settings).`)
    secrets[f.key] = v
  }
  // Required secrets (only the fields that apply to the chosen sign-in type)
  for (const f of applicableFields(preset, fields)) {
    if (isSecretField(f) && f.required && !secrets[f.key]) fail(`${f.label} is missing (add it in AI settings).`)
  }
  let baseURL: string | undefined
  try {
    baseURL = resolvePresetBaseUrl(preset, fields)
  } catch (error) {
    fail(error instanceof Error ? error.message : 'a required setting is missing.')
  }
  const fetchOpt = opts.fetch ? { fetch: opts.fetch } : {}
  const model = p.model

  switch (preset.sdk) {
    case 'azure': {
      const endpoint = fields.endpoint
      if (!endpoint) return fail('the endpoint is missing.')
      const apiKey = secrets.apiKey
      let base = endpoint.replace(/\/+$/, '')
      // Bare resource root -> the SDK adds /v1 (unversioned /openai) itself; a pasted .../openai/v1 is used as it is
      if (!/\/openai(\/v1)?$/i.test(base) && !/\/api\/projects\//i.test(base)) base = `${base}/openai`
      const legacyVersion = fields.apiVersion && fields.apiVersion !== 'v1' ? fields.apiVersion : undefined
      return createAzure({
        baseURL: base,
        apiKey,
        ...(legacyVersion ? { apiVersion: legacyVersion, useDeploymentBasedUrls: true } : {}),
        ...fetchOpt,
      }).chat(model)
    }

    case 'bedrock': {
      const region = fields.region
      if (!region) return fail('the region is missing.')
      const auth = fields.authType === 'accessKey'
      if (auth && (!secrets.accessKeyId || !secrets.secretAccessKey)) return fail('the access key ID and secret access key are both needed.')
      return createAmazonBedrock({
        region,
        ...(auth ? { accessKeyId: secrets.accessKeyId, secretAccessKey: secrets.secretAccessKey, ...(secrets.sessionToken ? { sessionToken: secrets.sessionToken } : {}) } : { apiKey: secrets.apiKey }),
        ...fetchOpt,
      })(model)
    }

    case 'vertex': {
      const project = fields.project
      const location = fields.location ?? 'us-central1'
      if (!project) return fail('the project id is missing.')
      const type = fields.authType ?? 'serviceAccount'
      // never leave the project to the library: asked for it, it runs `gcloud config config-helper` through a shell
      let googleAuthOptions: { authClient: JWT } | { projectId: string; scopes: string[] } | undefined = type === 'apiKey' ? undefined : { projectId: project, scopes: ['https://www.googleapis.com/auth/cloud-platform'] }
      if (type === 'serviceAccount') {
        try {
          // A JWT client built from the key (google-auth-library's current way: the `credentials` option is deprecated and warns)
          const sa = parseServiceAccount(secrets.serviceAccountJson ?? '')
          googleAuthOptions = { authClient: new JWT({ email: sa.client_email, key: sa.private_key, scopes: ['https://www.googleapis.com/auth/cloud-platform'] }) }
        } catch (error) {
          return fail(error instanceof Error ? error.message : 'the service account key is not valid.')
        }
      }
      if (isVertexClaude(model)) {
        if (type === 'apiKey') return fail('Claude on Vertex needs a service account or the Google login on this computer; an API key only works for Gemini.')
        return createVertexAnthropic({ project, location, ...(googleAuthOptions ? { googleAuthOptions } : {}), ...fetchOpt })(model)
      }
      return createVertex({
        project,
        location,
        ...(type === 'apiKey' ? { apiKey: secrets.apiKey } : {}),
        ...(googleAuthOptions ? { googleAuthOptions } : {}),
        ...fetchOpt,
      })(model)
    }

    case 'gateway':
      return createGateway({ apiKey: secrets.apiKey, ...(baseURL ? { baseURL } : {}), ...fetchOpt })(model)

    case 'anthropic':
      return createAnthropic({ apiKey: secrets.apiKey, ...(baseURL ? { baseURL } : {}), ...fetchOpt })(model)

    case 'mistral':
      return createMistral({ apiKey: secrets.apiKey, ...(baseURL ? { baseURL } : {}), ...fetchOpt })(model)
    case 'groq':
      return createGroq({ apiKey: secrets.apiKey, ...(baseURL ? { baseURL } : {}), ...fetchOpt })(model)
    case 'cerebras':
      return createCerebras({ apiKey: secrets.apiKey, ...(baseURL ? { baseURL } : {}), ...fetchOpt })(model)
    case 'togetherai':
      return createTogetherAI({ apiKey: secrets.apiKey, ...(baseURL ? { baseURL } : {}), ...fetchOpt })(model)
    case 'fireworks':
      return createFireworks({ apiKey: secrets.apiKey, ...(baseURL ? { baseURL } : {}), ...fetchOpt })(model)
    case 'baseten':
      return createBaseten({ apiKey: secrets.apiKey, ...(baseURL ? { baseURL } : {}), ...fetchOpt })(model)
    case 'deepseek':
      return createDeepSeek({ apiKey: secrets.apiKey, ...(baseURL ? { baseURL } : {}), ...fetchOpt })(model)
    case 'xai':
      return createXai({ apiKey: secrets.apiKey, ...(baseURL ? { baseURL } : {}), ...fetchOpt })(model)

    case 'openai-compatible': {
      if (!baseURL) return fail('the address is missing.')
      const headers = requestHeadersFor(preset, secrets)
      return createOpenAICompatible({
        name: preset.id,
        baseURL,
        // token accounting for the budget needs usage in streamed responses
        includeUsage: true,
        ...(secrets.apiKey ? { apiKey: secrets.apiKey } : {}),
        ...(Object.keys(headers).length > 0 ? { headers } : {}),
        ...fetchOpt,
      })(model)
    }

    default: {
      const exhaustive: never = preset.sdk
      return fail(`unsupported implementation ${String(exhaustive)}.`)
    }
  }
}
