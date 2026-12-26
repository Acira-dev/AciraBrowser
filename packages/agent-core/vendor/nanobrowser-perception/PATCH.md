# Patch

No line of any vendored file is changed. Every file is byte for byte the upstream file (commit `6c4c0802a3967cb25e82f1249fcd68e79614c75f`); `PROVENANCE.json` holds the SHA256 and git blob id of each, and the test `packages/agent-core/test/vendor/nanobrowser-perception.test.ts` compares them.

Why no patch was needed:

- The code has no npm imports except `zod` (only `protocol/schemas.ts`, which Acira already depends on) and `vitest` (the tests).
- Upstream's relative imports (`../ports`, `../refs`, `../../protocol/errors`) all resolve inside this folder, because upstream's layout is kept.
- The Chrome-extension APIs (`chrome.*`, Puppeteer) are not called by this code at all: it works through the interfaces of `core/ports.ts` (`CdpPort.send(sessionId, method, params)`, `TopologyPort.frames()`, `TopologyPort.mainFrameId()`). Acira implements those two interfaces in `src/cdp/windowed/cdp-port.ts`. The CDP methods the perception code calls through them: `DOM.enable`, `Accessibility.enable`, `DOM.getFrameOwner`, `DOM.getBoxModel`, `DOM.describeNode`, `Accessibility.getFullAXTree`, `DOMSnapshot.captureSnapshot`, `Page.getLayoutMetrics`.

`PATCH.json` is the machine-readable form (an empty edit list). Skipped original tests: none.
