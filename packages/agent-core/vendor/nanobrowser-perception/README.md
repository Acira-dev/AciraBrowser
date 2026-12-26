# Nanobrowser page perception (vendored)

Source: https://github.com/nanobrowser/nanobrowser, commit `6c4c0802a3967cb25e82f1249fcd68e79614c75f`, license Apache-2.0 (see `LICENSE`). Acira's own agent code is AGPL-3.0-only; Apache-2.0 code may be included in it.

Everything here is **byte for byte the upstream file** (SHA256 in `PROVENANCE.json`, checked by `packages/agent-core/test/vendor/nanobrowser-perception.test.ts`). `PATCH.md` / `PATCH.json` list the changes: none. Upstream's folder layout is kept (`src/browser-control/...`), so the original relative imports and the original tests work as they are.

What is here (upstream paths under `src/browser-control/`):

- `core/perception/`: `capture.ts` (Accessibility.getFullAXTree per frame plus DOMSnapshot.captureSnapshot, frame limits), `outline.ts` (tree builder, frame stitching, ref assignment, line rendering), `layout.ts` + `enrich.ts` (layout decode; click listeners, scrollable containers, hidden checkbox / radio promoted to their label), `window.ts` (viewport window, distance based cut, position header numbers), `masking.ts` (sensitive field values, card numbers), `observe.ts` (the observation: header, notices for every omission), `diff.ts` (outline diff and its fallback), `read.ts`, `ax.ts`.
- `core/`: `refs.ts`, `hash.ts`, `site.ts`, `text.ts`, `ports.ts` (the interfaces the code works through: `CdpPort`, `TopologyPort`; no Chrome extension API is called by the perception code), `redact.ts`, `geometry.ts`, `probe-client.ts`.
- Support that the original tests import and that the perception code does not use at run time: `core/interaction/{resolve,gate,classify,evidence,preflight}.ts`, `core/tools/{observe,labels}.ts`, `protocol/{errors,results,schemas}.ts`, `probe/{index,source}.ts`. These files are present only so the 73 original tests run unmodified. Nothing in `src/` of Acira imports them; they send no input and Acira never calls them.
- `core/__tests__/` (7 original test files, 73 tests) and `core/__tests__/payloads/*.json` (the recorded page captures they run on).

Acira's side (not in this folder): `packages/agent-core/src/cdp/windowed/` supplies the `CdpPort` / `TopologyPort` over Acira's own CDP session, masks every value with Acira's own rules before the code builds the outline, and turns the result into Acira's own outline text and ref table. The switch is off by default.

Run the original tests: `npx vitest run vendor/nanobrowser-perception` in `packages/agent-core`.
