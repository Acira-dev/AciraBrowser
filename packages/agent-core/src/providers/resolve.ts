// SPDX-License-Identifier: AGPL-3.0-only
// Role -> model resolution. Storage of provider configs and keys belongs to the store/main
// (safeStorage); this module only takes a callback that returns the resolved config for a role.

import type { LanguageModel } from 'ai'
import type { ModelRole, ResolvedProvider } from '../contracts'
import { toChatError } from './chat-error'
import { createLanguageModel, type CreateModelOptions } from './factory'
import { buildChain, type ChainCandidate, createFallbackModel, type FallbackModel, type FallbackOptions } from './fallback'

/**
 * Returns the provider the user configured for a role (with its API key already decrypted), or
 * undefined when none is configured. May be async (key decryption).
 */
export type ProviderResolver = (role: ModelRole) => ResolvedProvider | undefined | Promise<ResolvedProvider | undefined>

export type ResolvedModel =
  | {
      ok: true
      model: LanguageModel
      provider: ResolvedProvider
      /** The role that was asked for. */
      role: ModelRole
      /** True when the investigator had no dedicated config and the actor's provider was used. */
      fellBackToActor: boolean
    }
  | { ok: false; role: ModelRole; code: 'no_provider' | 'provider_config'; reason: string }

/**
 * resolveModel('actor') uses the user's chosen model. resolveModel('investigator') uses the
 * user's chosen investigator config, else the actor's provider. Never throws.
 */
export async function resolveModel(role: ModelRole, getProvider: ProviderResolver, options: Omit<CreateModelOptions, 'role'> = {}): Promise<ResolvedModel> {
  let provider: ResolvedProvider | undefined
  let fellBackToActor = false
  try {
    provider = await getProvider(role)
    if (!provider && role === 'investigator') {
      provider = await getProvider('actor')
      fellBackToActor = !!provider
    }
  } catch (error) {
    return { ok: false, role, code: 'provider_config', reason: toChatError(error).message }
  }
  if (!provider) {
    return { ok: false, role, code: 'no_provider', reason: `No model is configured for the ${role} role. Add a provider in AI settings.` }
  }
  try {
    const model = createLanguageModel(provider, { ...options, role })
    return { ok: true, model, provider, role, fellBackToActor }
  } catch (error) {
    return { ok: false, role, code: 'provider_config', reason: toChatError(error, { provider: provider.kind, secrets: [provider.apiKey] }).message }
  }
}

// ---------------------------------------------------------------------------------------------
// Fallback chains (parity audit #9)
// ---------------------------------------------------------------------------------------------


/** The ordered providers the person configured for a role (first = preferred). Only configured providers: never invented. */
export type ChainResolver = (role: ModelRole) => ReadonlyArray<ResolvedProvider> | undefined | Promise<ReadonlyArray<ResolvedProvider> | undefined>

export type ResolvedModelChain =
  | {
      ok: true
      /** A plain model when the chain has one member, else a fail-over wrapper (`.acira` has the handle). */
      model: LanguageModel | FallbackModel
      providers: ResolvedProvider[]
      labels: string[]
      role: ModelRole
      fellBackToActor: boolean
      /** Remote candidates dropped because Local-only mode is on. */
      droppedForLocalOnly: number
    }
  | { ok: false; role: ModelRole; code: 'no_provider' | 'provider_config'; reason: string }

export interface ResolveChainOptions extends Omit<FallbackOptions, 'role' | 'createModel'> {
  /** Local-only mode: only local providers are used; a remote one is never added. */
  localOnly?: boolean
  fetch?: typeof fetch
  env?: Record<string, string | undefined>
}

/**
 * Builds the model for a role from its configured chain. investigator with no chain of its own uses the actor's chain.
 * Never throws.
 */
export async function resolveModelChain(role: ModelRole, getChain: ChainResolver, options: ResolveChainOptions = {}): Promise<ResolvedModelChain> {
  let configured: ReadonlyArray<ResolvedProvider> | undefined
  let fellBackToActor = false
  try {
    configured = await getChain(role)
    if ((!configured || configured.length === 0) && role === 'investigator') {
      configured = await getChain('actor')
      fellBackToActor = !!configured && configured.length > 0
    }
  } catch (error) {
    return { ok: false, role, code: 'provider_config', reason: toChatError(error).message }
  }
  if (!configured || configured.length === 0) {
    return { ok: false, role, code: 'no_provider', reason: `No model is configured for the ${role} role. Add a provider in AI settings.` }
  }
  const chain: ChainCandidate[] = buildChain(configured, { localOnly: options.localOnly })
  const dropped = configured.length - chain.length
  if (chain.length === 0) {
    return {
      ok: false,
      role,
      code: 'no_provider',
      reason: 'Local-only mode is on and no local model is configured for this role. Add an Ollama or LM Studio model, or turn Local-only off.',
    }
  }
  const create = (p: ResolvedProvider) => createLanguageModel(p, { fetch: options.fetch, env: options.env, role })
  try {
    const { localOnly: _l, fetch: _f, env: _e, ...fallbackOptions } = options
    const model: LanguageModel | FallbackModel = chain.length === 1 ? create(chain[0].provider) : createFallbackModel(chain, { ...fallbackOptions, role, createModel: create })
    return { ok: true, model, providers: chain.map((c) => c.provider), labels: chain.map((c) => c.label ?? `${c.provider.kind}/${c.provider.model}`), role, fellBackToActor, droppedForLocalOnly: dropped }
  } catch (error) {
    return { ok: false, role, code: 'provider_config', reason: toChatError(error, { secrets: chain.map((c) => c.provider.apiKey) }).message }
  }
}
