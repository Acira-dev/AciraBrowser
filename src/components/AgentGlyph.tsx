// SPDX-License-Identifier: AGPL-3.0-only
import type { CSSProperties } from 'react';

/* DI-3: the Acira mark as a 16px glyph in the surrounding ink (90-target-design §12: "BrandIcon tone=auto in --ip-fg-2, no plate"): the brand's own
   icon file used as a mask over currentColor, so it reads like every other glyph in a row, light and dark. The file is resolved against the
   document (the build's base is "./"), not against a stylesheet, so the mask is found from the chrome and from the native overlay alike. */
let maskUrl = '';
const mask = () => maskUrl || (maskUrl = typeof document === 'undefined' ? './acira-icon.svg' : new URL('acira-icon.svg', document.baseURI).href);
export function AgentGlyph({ size = 16, className = '' }: { size?: number; className?: string }) {
  const image = `url("${mask()}") center / contain no-repeat`;
  const style: CSSProperties = { display: 'inline-block', flex: 'none', width: size, height: size, background: 'currentColor', WebkitMask: image, mask: image };
  return <span className={`acira-agent-glyph ${className}`.trim()} aria-hidden="true" style={style} />;
}
