# Acira 0.1 Beta

This release brings the current browser fixes together on one source revision for Mac and the manual Windows build.

- Connected sidebar and toolbar styling in Full, Compact, Focus and Seamless views, with matching reveal and dismiss motion.
- Sidebar hover overlays keep website viewports stable. Responsive resizing uses a prepared matte and no longer extends pages past the window while the sidebar closes.
- Live tab and workspace switching avoids captured page flashes. Locking and unlocking a workspace keeps its live documents, unsaved drafts, scroll position and media position within the running window.
- Smooth tab reordering and workspace drops; bookmark copies split into their actual destination row, and an already-bookmarked URL returns without duplication.
- Website zoom and interface scale remain independent, with continuous trackpad input and normal keyboard zoom steps.
- Light-mode selected tabs and drag previews use readable dark text on neutral cards. The existing dark appearance is preserved.
- Cover controls, collection browsing, popup placement and outside-click dismissal retain the previous fixes.
- Mac packages retain the signed Widevine-capable runtime and the existing installer progress flow. Installer upgrades preserve the browser profile and tabs.

The release is named **0.1 Beta**; its internal update version is **0.1.0-beta.6**, so earlier Beta 1–5 installations can recognise the upgrade. Windows builds remain manual: see [BUILD_WINDOWS_0_1.md](BUILD_WINDOWS_0_1.md).

The Mac beta is Developer ID signed. It is not represented as Apple-notarized or stapled, and macOS may require Apple's Open Anyway flow. Browser-wide iCloud passkey authorization is still pending. Intel packages are exercised under Rosetta on Apple silicon; a physical Intel Mac check is still a separate acceptance item. A new Mac build does not qualify Windows binaries or prove Netflix playback on every account.
