// Skyvern loading-indicator probe (read only), vendored by Acira.
// Project: Skyvern (Skyvern-AI/skyvern). Repository: https://github.com/Skyvern-AI/skyvern
// Commit: 716b256437bce90b3c83c52a8a401dff6779b33e. Original path: skyvern/webeye/utils/page.py, the Python f-string LOADING_INDICATOR_PROBE_JS (lines 595-717). License: AGPL-3.0.
// EXTRACTED mechanically, no other change: the f-string slot {_LOADING_MATCH_COUNT_CAP} became 25 and the doubled braces of the f-string became single braces. Nothing else was touched.
// The body below is one arrow function: () => null | { sel, tag, animated, determinate, progress, ident, n }. sel indexes the selector list (15 entries).
() => {
    const selectors = [
        '[class*="spinner"]',
        '[class*="loading"]',
        '[class*="loader"]',
        '[class*="skeleton"]',
        '[class*="progress"]',
        '[class*="shimmer"]',
        '[role="progressbar"]',
        '[role="status"][aria-busy="true"]',
        '[aria-busy="true"]',
        '[aria-live="polite"][aria-busy="true"]',
        '.loading-overlay',
        '.page-loading',
        '.content-loading',
        'svg[class*="spin"]',
        'svg[class*="loading"]',
    ];

    const isVisible = (el) => {
        const style = window.getComputedStyle(el);
        const rect = el.getBoundingClientRect();
        return (
            style.display !== 'none' &&
            style.visibility !== 'hidden' &&
            style.opacity !== '0' &&
            rect.width > 0 &&
            rect.height > 0
        );
    };

    const isAnimated = (el) => {
        try {
            if (typeof el.getAnimations === 'function') {
                if (el.getAnimations({ subtree: true }).some(a => a.playState === 'running')) {
                    return true;
                }
            }
        } catch (e) {
            // getAnimations can be unavailable or throw in some engines; fall through safely.
        }
        try {
            const name = window.getComputedStyle(el).animationName;
            return name !== 'none' && name !== '';
        } catch (e) {
            return false;
        }
    };

    const quantize = (rect) => {
        const q = (v) => Math.max(0, Math.min(19, Math.floor(v / 100)));
        return [q(rect.left), q(rect.top), q(rect.width), q(rect.height)];
    };

    // The broad `[class*="spinner"]` selector (index 0) also matches static <a> links whose class merely
    // contains "spinner"; treat such an anchor as a non-match unless it is animating or explicitly busy/
    // status/progressbar/determinate, so it neither blocks readiness nor enters the telemetry count.
    const isInertAnchorSpinner = (el) => {
        try {
            if ((el.tagName || '').toLowerCase() !== 'a') return false;
            if (isAnimated(el)) return false;
            if (el.getAttribute('aria-busy') === 'true') return false;
            const role = el.getAttribute('role');
            if (role === 'status' || role === 'progressbar') return false;
            const valuenow = el.getAttribute('aria-valuenow');
            if (valuenow !== null && valuenow !== '' && !isNaN(Number(valuenow))) return false;
            return true;
        } catch (e) {
            return false;
        }
    };

    let first = null;
    let count = 0;
    for (let sel = 0; sel < selectors.length; sel++) {
        try {
            const elements = document.querySelectorAll(selectors[sel]);
            for (const el of elements) {
                if (!isVisible(el)) continue;
                if (sel === 0 && isInertAnchorSpinner(el)) continue;
                count++;
                if (first === null) {
                    try {
                        const rect = el.getBoundingClientRect();
                        let determinate = null;
                        let progress = null;
                        const valuenow = el.getAttribute('aria-valuenow');
                        if (valuenow !== null && valuenow !== '' && !isNaN(Number(valuenow))) {
                            determinate = true;
                            const valuemax = Number(el.getAttribute('aria-valuemax')) || 100;
                            const denom = valuemax || 100;
                            progress = Math.max(0, Math.min(10, Math.round((Number(valuenow) / denom) * 10)));
                        } else if (el.getAttribute('role') === 'progressbar') {
                            determinate = false;
                        }
                        first = {
                            sel: sel,
                            tag: (el.tagName || '').toLowerCase(),
                            animated: isAnimated(el),
                            determinate: determinate,
                            progress: progress,
                            ident: quantize(rect),
                        };
                    } catch (e) {
                        first = { sel: sel, tag: null, animated: null, determinate: null, progress: null, ident: null };
                    }
                }
                if (count >= 25) break;
            }
        } catch (e) {
            continue;
        }
        if (count >= 25) break;
    }

    if (first === null) {
        return null;
    }
    first.n = Math.min(count, 25);
    return first;
}
