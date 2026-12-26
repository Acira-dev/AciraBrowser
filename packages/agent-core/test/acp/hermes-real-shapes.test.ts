// SPDX-License-Identifier: AGPL-3.0-only
// R101 INT-REAL: the shapes a REAL Hermes Agent 0.21.3 answered on 21 Nov 2026 (`hermes acp` over stdio, protocol 1), pinned. Observed with a free handshake: no
// model request was made. The first one is the reason Hermes "did not work" from Acira: its `initialize` result has no `mcpCapabilities` block at all, so the
// old check (`mcpCapabilities.http` must be true) refused it with "cannot use Acira's browser tools" before a session was opened.
import { describe, expect, it } from 'vitest'
import { AcpError } from '../../src/acp/client'
import { acceptsHttpMcp, agentWords } from '../../src/acp/host'

// verbatim (agent version, capabilities, auth methods) from the real `initialize` answer
const HERMES_INITIALIZE = {
  agentCapabilities: { loadSession: true, promptCapabilities: { image: true }, sessionCapabilities: { fork: {}, list: {}, resume: {} } },
  agentInfo: { name: 'hermes-agent', version: '0.21.3' },
  authMethods: [
    { description: 'Authenticate Hermes using the currently configured custom runtime credentials.', id: 'custom', name: 'custom runtime credentials' },
    { args: ['--setup'], description: "Open Hermes' interactive model/provider setup in a terminal. Use this when Hermes has not been configured on this machine yet.", id: 'hermes-setup', name: 'Configure Hermes provider', type: 'terminal' },
  ],
  protocolVersion: 1,
}

// the real `session/new` error of a local model with a 40,960-token window (Hermes needs 64,000)
const HERMES_WINDOW_ERROR = new AcpError(-32603, 'Internal error', {
  details:
    'Model qwen3:8b has a context window of 40,960 tokens, which is below the minimum 64,000 required by Hermes Agent.  Your local server is serving a 40,960-token window.  Start it with at least 64K context (llama.cpp: -c 64000; vLLM: --max-model-len; Ollama: OLLAMA_CONTEXT_LENGTH=64000 or a Modelfile num_ctx), or set model.ollama_num_ctx in config.yaml to the window it really serves (at least 64K).',
})

describe('Hermes: the real initialize answer is accepted', () => {
  it('a missing mcpCapabilities block is trusted for Hermes (its server takes HTTP MCP servers in session/new)', () => {
    expect(acceptsHttpMcp('hermes', HERMES_INITIALIZE)).toBe(true)
  })
  it('a block that says http: false still refuses, for Hermes too', () => {
    expect(acceptsHttpMcp('hermes', { agentCapabilities: { mcpCapabilities: { http: false } } })).toBe(false)
    expect(acceptsHttpMcp('hermes', { agentCapabilities: { mcpCapabilities: {} } })).toBe(false)
  })
  it('every other agent still needs the block with http: true (the Claude, Codex and Gemini answers)', () => {
    for (const id of ['claude', 'codex', 'gemini', 'opencode'] as const) {
      expect(acceptsHttpMcp(id, HERMES_INITIALIZE)).toBe(false)
      expect(acceptsHttpMcp(id, { agentCapabilities: { mcpCapabilities: { http: true, sse: false } } })).toBe(true)
      expect(acceptsHttpMcp(id, {})).toBe(false)
    }
  })
})

describe('what the agent itself said, in one line', () => {
  it("the real Hermes window error comes through in its own words (cut at 200), not 'Internal error'", () => {
    const words = agentWords(HERMES_WINDOW_ERROR, '')
    expect(words).toMatch(/^Model qwen3:8b has a context window of 40,960 tokens, which is below the minimum 64,000 required by Hermes Agent/)
    expect(words.length).toBeLessThanOrEqual(200)
    expect(words).not.toMatch(/Internal error/)
  })
  it('a process that died says its last error line from stderr, with the log timestamp removed', () => {
    const stderr = ['2026-11-21 21:57:27 [INFO] acp_adapter.entry: Starting hermes-agent ACP adapter', '2026-11-21 21:58:11 [ERROR] hermes_cli.main: Provider custom failed: connection refused', ''].join('\n')
    expect(agentWords(new AcpError('exit', 'The agent process ended (exit code 1).'), stderr)).toBe('[ERROR] hermes_cli.main: Provider custom failed: connection refused')
  })
  it('control characters go, a scrubber is applied and a scrubber that throws leaves nothing rather than the raw text', () => {
    expect(agentWords(new AcpError(-32603, 'x', { details: 'bad\u0007 key sk-abcdef0123456789' }), '', (t) => t.replace(/sk-\w+/g, '[key]'))).toBe('bad key [key]')
    expect(
      agentWords(new AcpError(-32603, 'x', { details: 'secret' }), '', () => {
        throw new Error('boom')
      }),
    ).toBe('')
  })
  it('nothing to say gives an empty string (the generic sentence is shown)', () => {
    expect(agentWords(new AcpError(-32603, 'Internal error'), '')).toBe('')
    expect(agentWords(new Error('plain'), '')).toBe('')
  })
})
