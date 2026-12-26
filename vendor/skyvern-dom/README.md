# Skyvern page-side DOM script (vendored)

Source: https://github.com/Skyvern-AI/skyvern, commit `716b256437bce90b3c83c52a8a401dff6779b33e`, license AGPL-3.0 (see `LICENSE`). Acira's own agent code is AGPL-3.0-only; the two are compatible.

What is here, in Skyvern's own folder layout (the original tests read `../../skyvern/webeye/scraper/domUtils.js` by relative path, so the layout is kept):

- `skyvern/webeye/scraper/domUtils.js`: the plain JavaScript page script (4,201 lines upstream): the interactable rules (`isInteractable` and the widget detectors), the element tree builder, the dropdown / new-element observer (`startGlobalIncrementalObserver`, `getIncrementElements`, `stopGlobalIncrementalObserver`), the select-option reader. Patched in 26 lines, see `PATCH.md`.
- `skyvern/webeye/utils/loadingIndicatorProbe.js`: the loading-indicator probe, extracted from a Python string in `skyvern/webeye/utils/page.py`.
- `tests/unit/*.js`: the 12 original Node test scripts for it, byte for byte. Run them with `node tests/unit/<name>.js` from this folder (exit 0 = pass); `test_domutils_injection_scope.js` takes two arguments (see `packages/agent-core/test/vendor/skyvern-dom.test.ts`). `packages/agent-core/test/vendor/skyvern-dom.test.ts` runs all of them.
- `PROVENANCE.json`: URL, commit, SHA256 of every file; `PATCH.json` / `PATCH.md`: the patch.

How Acira uses it: `packages/agent-core/src/cdp/dom-probe.ts` injects the script into an isolated world of the page and calls a fixed list of read-only operations. Nothing here clicks, types or reaches the model on its own. Do not reformat or "tidy" these files: a new upstream version replaces them wholesale, and the patch is re-applied from `PATCH.json`.
