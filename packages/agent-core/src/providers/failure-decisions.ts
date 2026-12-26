// SPDX-License-Identifier: AGPL-3.0-or-later
// HERMES-DATA. One small table: what a Hermes failure category (providers/failure-classifier.ts, whose patterns come from the generated Hermes data) means for THIS product.
// The classifier says WHAT happened; this table says what our runtime does about it, with the card the person sees. One row, one comment.
//
// The actions are the decisions the runtime already has:
//   retry_backoff   wait (runtime/resume.ts backoffMs) and resume the run from its recorded step; a configured fallback model takes over (providers/fallback.ts)
//   compress_retry  shorten old tool results and retry (runtime/resume.ts overflow ladder, at most 2 times)
//   repair_request  repeat the SAME model request once with one setting removed or one limit lowered (providers/request-repair.ts); no tool is ever re-run
//   next_model      the next model of the person's own fallback chain, when there is one
//   fail            end the task with the card and one plain sentence; the person may press Continue
// Nothing in this table asks the person anything. A row never widens what the model may do, never drops a message, never touches a tool call.
import type { ChatErrorCode } from './chat-error'
import type { FailureReason } from './failure-classifier'

export type RecoveryAction = 'retry_backoff' | 'compress_retry' | 'repair_request' | 'next_model' | 'fail'

export interface FailureDecision {
  action: RecoveryAction
  code: ChatErrorCode
  title: string
  /** One plain sentence; no provider text, no vendor name. */
  message: string
  retryable: boolean
}

const TOO_LONG = 'This conversation exceeded the model context window. Start a new chat or pick a model with a larger window.'

export const DECISION_BY_REASON: Readonly<Record<FailureReason, FailureDecision>> = {
  // 401 / bad key: the person fixes the key; another model would only hide it. (Hermes also tries the next provider after a failed key refresh: not taken.)
  auth: { action: 'fail', code: 'auth_failed', title: 'Authentication failed', message: 'The provider rejected your credentials. Check your API key in AI settings.', retryable: false },
  // out of credit / plan wall: not cured by waiting; the existing card names it, a fallback chain still switches (rate_limited code)
  billing: { action: 'fail', code: 'rate_limited', title: 'Out of credit', message: 'The model provider says your credit or plan limit is used up. Switch to another model, or try again later.', retryable: false },
  // 429 throttle: wait the provider's own time, then resume
  rate_limit: { action: 'retry_backoff', code: 'rate_limited', title: 'Rate limited', message: 'The provider is rate limiting requests. Wait a moment and try again.', retryable: true },
  // a 429 for the aggregator's upstream model: our key is fine, the next model of the chain is the cure
  upstream_rate_limit: { action: 'next_model', code: 'rate_limited', title: 'Rate limited', message: 'The model behind your provider is rate limiting requests. Wait a moment and try again.', retryable: true },
  // a firewall in front of the provider answered, not the provider: not a key problem, another route may work
  upstream_blocked: { action: 'next_model', code: 'connection_failed', title: 'Blocked on the way', message: 'A security service in front of the model provider refused the request. This is not a problem with your key.', retryable: false },
  // 503 / 529 / capacity: temporary
  overloaded: { action: 'retry_backoff', code: 'provider_unavailable', title: 'Provider unavailable', message: 'The model provider is busy or unavailable. This is usually temporary.', retryable: true },
  // 500 / 502 / empty provider reply: temporary
  server_error: { action: 'retry_backoff', code: 'provider_unavailable', title: 'Provider unavailable', message: 'The model provider returned a server error. This is usually temporary.', retryable: true },
  // timeout, dropped connection, refused connection, name lookup: retried like any dropped connection
  timeout: { action: 'retry_backoff', code: 'connection_failed', title: 'Connection failed', message: 'Could not reach the model provider. Check your network connection and any local provider URL.', retryable: true },
  // a certificate that does not verify never gets better by waiting
  ssl_cert_verification: { action: 'next_model', code: 'connection_failed', title: 'Connection not trusted', message: "The provider's security certificate could not be verified, so nothing was sent. Check the provider address and any network filter.", retryable: false },
  // the request does not fit the window: shorten old tool results and retry (never the person's own messages)
  context_overflow: { action: 'compress_retry', code: 'context_length', title: 'Conversation too long', message: TOO_LONG, retryable: false },
  // a request body over the provider's byte cap (413, a large image history): same cure as overflow
  payload_too_large: { action: 'compress_retry', code: 'context_length', title: 'Conversation too long', message: TOO_LONG, retryable: false },
  // an extra-usage tier gate on long contexts: shorter history is the cure
  long_context_tier: { action: 'compress_retry', code: 'context_length', title: 'Conversation too long', message: TOO_LONG, retryable: false },
  // a picture too big for the provider: our screenshots are already scaled; the shrink pass of Hermes is not taken (see notes)
  image_too_large: { action: 'fail', code: 'unknown', title: 'Picture too large', message: 'The model provider refused a picture because it is too large. Try again with a smaller page or another model.', retryable: false },
  // an undecodable picture: Hermes strips images from the retry; we do not blind the agent on a guess
  image_corrupt: { action: 'fail', code: 'unknown', title: 'Picture not readable', message: 'The model provider could not read a picture it was sent. Try again, or pick another model.', retryable: false },
  // a provider that takes only text in tool results: stripping the screenshots is not taken (the agent would act blind)
  multimodal_tool_content_unsupported: { action: 'fail', code: 'unknown', title: 'Not supported by this model', message: 'This model cannot take pictures inside tool results. Pick a model that can see pictures.', retryable: false },
  // 404 model unknown to the provider: the chain's next model, else the person picks another
  model_not_found: { action: 'next_model', code: 'provider_config', title: 'Model not available', message: 'This model is not available from the provider. Pick another model in AI settings.', retryable: false },
  // "model X is not supported for this account": same
  model_entitlement: { action: 'next_model', code: 'provider_config', title: 'Model not available', message: 'Your account cannot use this model. Pick another model in AI settings.', retryable: false },
  // the provider's account data / privacy rules exclude every endpoint: only the person's settings change that
  provider_policy_blocked: { action: 'fail', code: 'provider_config', title: 'Blocked by account settings', message: "The provider's account settings rule out every endpoint for this model. Change that setting at the provider, or pick another model.", retryable: false },
  // a data policy: deterministic, no retry and no other model (the data stays where it is)
  data_policy_denied: { action: 'fail', code: 'content_filter', title: 'Blocked by a data policy', message: 'The provider refused to process this content under its data policy.', retryable: false },
  // the provider's safety filter refused this exact request; the same text sent to another provider is the person's choice, not ours
  content_policy_blocked: { action: 'fail', code: 'content_filter', title: 'Content was rejected', message: 'The provider rejected the content being sent or generated. Try rephrasing and send it again.', retryable: false },
  // an aggregator's prompt-injection guard refused the payload: an account setting, not the key
  guardrail_blocked: { action: 'fail', code: 'content_filter', title: 'Content was rejected', message: "The provider's safety guard refused this request. That is an account setting at the provider, not a problem with your key.", retryable: false },
  // a malformed 400: Hermes fails fast; the REPAIRS (a rejected setting, a too-large output cap) are decided in request-repair.ts BEFORE this row is reached
  format_error: { action: 'fail', code: 'unknown', title: 'Request refused', message: 'The model provider did not accept the request.', retryable: false },
  // strict chat templates that refuse two messages of one role in a row: merged and resent once by request-repair.ts; this row is the card when that did not help
  role_alternation: { action: 'repair_request', code: 'unknown', title: 'Request refused', message: 'This model needs the messages to alternate between you and the assistant, and it refused the request.', retryable: false },
  // a replayed reasoning blob the provider cannot open (another model's sealed reasoning): we cannot cut it out of the stored history safely
  invalid_encrypted_content: { action: 'fail', code: 'unknown', title: 'Earlier reasoning refused', message: 'The model refused the earlier reasoning steps of this conversation. Start a new chat or pick another model.', retryable: false },
  // same, Anthropic-style signed thinking blocks
  thinking_signature: { action: 'fail', code: 'unknown', title: 'Earlier reasoning refused', message: 'The model refused the earlier reasoning steps of this conversation. Start a new chat or pick another model.', retryable: false },
  // the route refuses the thinking setting: effort-fallback.ts already repeats the request once without it; this is the card when that was not enough
  reasoning_mandatory: { action: 'repair_request', code: 'unknown', title: 'Thinking setting refused', message: 'This model does not accept the thinking level that was chosen. Pick another level in the model menu.', retryable: false },
  // an OAuth-only 1M-context beta header: not ours
  oauth_long_context_beta_forbidden: { action: 'fail', code: 'unknown', title: 'Request refused', message: 'The model provider did not accept the request.', retryable: false },
  // a local engine that cannot read a regex in a tool schema: request-repair.ts removes the pattern / format keywords and resends once
  grammar_pattern: { action: 'repair_request', code: 'unknown', title: 'Request refused', message: "This model's server could not read the tool descriptions and refused the request.", retryable: false },
  // nothing recognised: one plain sentence with the provider's own short words (chat-error.ts), logged with its shape under the QA switch so this table can grow
  unknown: { action: 'fail', code: 'unknown', title: 'Something went wrong', message: 'The model request failed.', retryable: true },
}

/** The sentence for a model that wrote an invalid tool call a provider proxy refused (Hermes format_error + malformed_tool_args): the person can press Continue; nothing is retried blindly. */
export const MALFORMED_TOOL_CALL: FailureDecision = {
  action: 'fail',
  code: 'unknown',
  title: 'Invalid tool call',
  message: 'The model wrote a tool call the provider could not read. Press Continue to let it try again, or pick another model.',
  retryable: true,
}
