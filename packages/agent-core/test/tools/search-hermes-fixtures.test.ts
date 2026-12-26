// SPDX-License-Identifier: MIT
// HERMES-DATA: the keyless web-search fixtures of Hermes Agent (https://github.com/NousResearch/hermes-agent, MIT, Copyright (c) 2025 Nous Research) as tables against OUR parsers in src/tools/search.ts
// (read-only use of the parser; the three free endpoints our search tier uses are the three Hermes ships fixtures for: Exa, Parallel, Keenable).
//   tests/tools/test_web_keyless_fallback.py   TestParseMcpBody, TestExaTextParsing, TestKeylessCalls (parallel_search_keyless shapes)
//   plugins/web/keyless_mcp.py                 `_parse_mcp_body`, `_parse_exa_search_text`, `parallel_search_keyless`, `keenable_search_keyless` (the code those tests drive)
// Where Hermes' result keeps a row with an empty title or a non-web address, ours drops it on purpose (a result with no title or a `javascript:` address is not shown to the model); those rows say so.
import { describe, expect, it } from 'vitest'
import { parseExaMcpText, parseKeenableJson, parseMcpBody, parseParallelMcpText } from '../../src/tools/search'

const rpc = (text: string) => JSON.stringify({ result: { content: [{ type: 'text', text }] } })

describe('hermes fixtures: MCP answer body (TestParseMcpBody)', () => {
  const ok: ReadonlyArray<readonly [string, string, string]> = [
    ['test_sse_body', `event: message\ndata: ${rpc('hello')}\n\n`, 'hello'],
    ['test_plain_json_body', rpc('hi'), 'hi'],
    ['test_cjk_sse_body_survives_charset_less_event_stream', `event: message\ndata: ${JSON.stringify({ result: { content: [{ type: 'text', text: 'Title: 光伏发电站组件清洗与性能监测规范\nURL: https://x.example' }] } })}\n\n`, 'Title: 光伏发电站组件清洗与性能监测规范\nURL: https://x.example'],
    ['test_sse_frames_split_on_every_spec_line_terminator[CR]', `event: message\rdata: ${rpc('Title: hello')}\r\r`, 'Title: hello'],
    ['test_sse_frames_split_on_every_spec_line_terminator[CRLF]', `event: message\r\ndata: ${rpc('Title: hello')}\r\n\r\n`, 'Title: hello'],
    ['an empty frame first, the text frame second', `data: {"result":{"content":[]}}\n\ndata: ${rpc('second')}\n\n`, 'second'],
    ['a keep-alive comment line before the frame', `: ping\nevent: message\ndata: ${rpc('after ping')}\n\n`, 'after ping'],
    ['first text item wins over the second', JSON.stringify({ result: { content: [{ type: 'text', text: 'one' }, { type: 'text', text: 'two' }] } }), 'one'],
  ]
  it.each(ok)('%s', (_id, body, expected) => {
    expect(parseMcpBody(body)).toBe(expected)
  })

  const bad: ReadonlyArray<readonly [string, string, RegExp]> = [
    ['test_jsonrpc_error_raises', JSON.stringify({ error: { code: -32000, message: 'rate limit' } }), /rate limit/],
    ['test_is_error_result_raises (the tool\'s own text is not shown: ours says "MCP tool error")', JSON.stringify({ result: { isError: true, content: [{ type: 'text', text: 'boom' }] } }), /MCP tool error/],
    ['test_is_error_result_raises: a rate-limit text is a pause (HTTP-429-like), not a tool error', JSON.stringify({ result: { isError: true, content: [{ type: 'text', text: 'free MCP rate limit' }] } }), /rate limited/],
    ['test_garbage_raises', '<html>nope</html>', /unrecognized MCP answer/],
    ['test_parsed_envelope_without_text_names_the_condition', JSON.stringify({ result: { content: [] } }), /had no text/],
  ]
  it.each(bad)('%s', (_id, body, re) => {
    expect(() => parseMcpBody(body)).toThrow(re)
  })
})

describe('hermes fixtures: Exa text blocks (TestExaTextParsing and the CJK / edge shapes of _parse_exa_search_text)', () => {
  const two = 'Title: First\nURL: https://a.example\nPublished: N/A\nHighlights:\nsome highlight\nmore\n\n---\nTitle: Second\nURL: https://b.example\nHighlights:\nother\n'
  it('test_parses_blocks: urls in order and the highlight lines joined', () => {
    const r = parseExaMcpText(two, 5)
    expect(r.map((x) => x.url)).toEqual(['https://a.example/', 'https://b.example/'])
    expect(r[0]!.snippet).toBe('some highlight more')
    expect(r[1]!.snippet).toBe('other')
  })
  it('test_limit_respected: 6 blocks, limit 2', () => {
    const six = Array.from({ length: 6 }, (_v, i) => `Title: T${i}\nURL: https://x${i}.example`).join('\n---\n')
    expect(parseExaMcpText(six, 2)).toHaveLength(2)
  })
  it('a CJK title survives', () => {
    expect(parseExaMcpText('Title: 光伏发电站\nURL: https://x.example', 5)[0]!.title).toBe('光伏发电站')
  })
  it('Highlights run until the next labelled field (Published / Author stop them)', () => {
    const r = parseExaMcpText('Title: T\nURL: https://a.example\nHighlights:\nkept line\nPublished: 2024\nnot a highlight', 5)
    expect(r[0]!.snippet).toBe('kept line')
  })
  it('a block without a URL is skipped', () => {
    expect(parseExaMcpText('Title: no url here\nHighlights:\nx', 5)).toEqual([])
  })
  it('ours drops a block with no title (Hermes keeps the row with an empty title)', () => {
    expect(parseExaMcpText('URL: https://a.example\nHighlights:\nx', 5)).toEqual([])
  })
  it('a javascript: address is never a result (Hermes keeps any non-empty URL)', () => {
    expect(parseExaMcpText('Title: bad\nURL: javascript:alert(1)\nHighlights:\nx', 5)).toEqual([])
  })
  it('blocks separated by CRLF lines still split (the original splits on LF only)', () => {
    const crlf = 'Title: One\r\nURL: https://one.example\r\n---\r\nTitle: Two\r\nURL: https://two.example\r\n'
    expect(parseExaMcpText(crlf, 5).map((x) => x.title)).toEqual(['One', 'Two'])
  })
})

describe('hermes fixtures: Parallel JSON text (parallel_search_keyless)', () => {
  const payload = JSON.stringify({ results: [{ url: 'https://a.example', title: 'A', excerpts: ['x', 'y'] }, { url: 'https://b.example', title: 'B', excerpts: [] }] })
  it('test_parallel_search_shapes_results: url, title, excerpts joined, order kept', () => {
    const r = parseParallelMcpText(payload, 5)
    expect(r).toEqual([
      { title: 'A', url: 'https://a.example/', snippet: 'x y' },
      { title: 'B', url: 'https://b.example/', snippet: '' },
    ])
  })
  it('limit', () => {
    expect(parseParallelMcpText(payload, 1)).toHaveLength(1)
  })
  it('no results key is an empty answer, not a crash', () => {
    expect(parseParallelMcpText('{}', 5)).toEqual([])
  })
  it('a payload that is not JSON throws (Hermes: "returned an unexpected payload")', () => {
    expect(() => parseParallelMcpText('not json', 5)).toThrow()
  })
  it('a row with no address is dropped; a non-string excerpt is ignored', () => {
    const r = parseParallelMcpText(JSON.stringify({ results: [{ title: 'No url', excerpts: ['x'] }, { url: 'https://c.example', title: 'C', excerpts: ['ok', 7, null] }] }), 5)
    expect(r).toEqual([{ title: 'C', url: 'https://c.example/', snippet: 'ok' }])
  })
})

describe('hermes fixtures: Keenable JSON (keenable_search_keyless)', () => {
  it('snippet field', () => {
    expect(parseKeenableJson({ results: [{ title: 'K', url: 'https://k.example', snippet: 's' }] }, 5)).toEqual([{ title: 'K', url: 'https://k.example/', snippet: 's' }])
  })
  it('description field when there is no snippet', () => {
    expect(parseKeenableJson({ results: [{ title: 'K', url: 'https://k.example', description: 'd' }] }, 5)[0]!.snippet).toBe('d')
  })
  it('null / missing results', () => {
    expect(parseKeenableJson(null, 5)).toEqual([])
    expect(parseKeenableJson({}, 5)).toEqual([])
  })
  it('limit and a dropped row without a web address', () => {
    const rows = [{ title: 'a', url: 'ftp://nope' }, { title: 'b', url: 'https://b.example' }, { title: 'c', url: 'https://c.example' }]
    expect(parseKeenableJson({ results: rows }, 1).map((r) => r.title)).toEqual(['b'])
  })
})
