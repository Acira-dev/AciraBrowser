# Patch to the vendored Skyvern script

Only `skyvern/webeye/scraper/domUtils.js` is patched. The other files are byte for byte upstream (`PROVENANCE.json` holds both SHA256 values: the upstream file `ef6394f0...` and the patched file). `skyvern/webeye/utils/loadingIndicatorProbe.js` is extracted from a Python string (see its header); the 12 test scripts are untouched.

`PATCH.json` is the exact record (every changed line, its original text, its new text, the reason). `test/vendor/skyvern-dom.test.ts` undoes the patch from `PATCH.json` and checks that the SHA256 of the result equals the upstream file, so the list below cannot drift from the file.

Size: 19 edited lines, 1 inserted line, 4 header lines, 3 helper lines (plus 2 blank separator lines) = 27 changed or added lines of 4,201 (the file is 4,229 lines now).

## Why

Acira's rule: reading a page must not change what the site can see, and a probe sends no network request. The script writes `unique_id` attributes onto page elements (its element map), writes an `data-skyvern-otp-box` attribute, can draw an overlay `<div>` into the page, and fetches cross-origin stylesheets. Each is patched so the script can run with no page-visible effect. The original behaviour stays the default (`globalThis._acira.noStamp === false`), so the original unit tests run unmodified against the patched file.

## Changes (original line numbers)

| Lines | Change | Reason |
|---|---|---|
| header (4 lines + blank) | provenance comment at the top | notice |
| helper (3 lines + blank) | `globalThis._acira = { noStamp: false, byId, ids, otp, querySelector }` | in-memory registry used only when Acira sets `noStamp = true` |
| 741, 1951, 2750, 4100 | read of the `unique_id` attribute becomes `(globalThis._acira?.noStamp ? registry lookup : getAttribute(...))` | no page attribute read when noStamp |
| 1962 | the `unique_id` stamp (`setAttribute`) becomes a registry write when noStamp | page-visible write |
| 1876, 1886, 1891, 2882, 4036, 4065 | `document.querySelector([unique_id=...])` goes through the registry when noStamp | lookups of what 1962 no longer writes |
| 2275, 2305, 2402 | `hasAttribute("data-skyvern-otp-box")` reads the in-memory mark when noStamp | page-visible attribute |
| 2307, 2405 | `setAttribute("data-skyvern-otp-box", "1")` writes the in-memory mark when noStamp | page-visible write |
| 3186 | `document.documentElement.appendChild(parent)` (the bounding-box overlay) is replaced by a comment | page-visible write, never wanted |
| 3564 | `await fetch(sheet.href, { mode: "cors" })` becomes `{ ok: false }` | no network request from a probe; the cross-origin sheet is skipped (hover-only styles of such sheets are then not seen) |
| 3782 | `isDropdownRelatedElement(node)` is asked only of elements (`node.nodeType === Node.ELEMENT_NODE`) | the target of a change directly under a shadow root is the root itself, which has no attributes: the observer threw and missed the new list |
| after 4158 | one line: `removeAllUniqueIds()` also clears the in-memory registry | forget the ids |

Every patched site names `globalThis._acira` inline (no new top-level function), because some original tests cut a single function out of the file and run it alone.

## Not patched, on purpose

- `window.*` globals the script sets (`elementIdCounter`, the incremental observer state, `globalHoverStylesMap`): Acira runs the script in an isolated world, where the page cannot see them.
- Functions that mutate the page when called (`scrollToXY`, `scrollToNextPage`, `scrollToElementTop/Bottom`, `safeScrollToTop`, `removeBoundingBoxes`): present in the file, never called. `src/cdp/dom-probe.ts` exposes a fixed list of read-only operations; nothing of the script is reachable by the model.
- Console output (`_jsConsole*`): goes to the isolated world's console, not to the page.
