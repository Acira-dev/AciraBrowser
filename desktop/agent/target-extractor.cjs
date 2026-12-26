// SPDX-License-Identifier: MIT
// Adapted from apps/desktop/acira-integration/target-extractor.cjs (Acira). Relative require fixed for desktop/agent/.
'use strict';

// This fixed program runs in a separate JavaScript world in the selected page.
// It never activates an element, reads its value/text, or accepts caller code.
function inspectPoint(point,inspectElement) {
  const found = document.elementFromPoint(point.x, point.y);
  if (!found || ['IFRAME','FRAME','CANVAS','OBJECT','EMBED'].includes(found.tagName)) throw Error('TARGET_UNSUPPORTED');
  return inspectElement(found.closest('button,input,select,textarea,a,form') || found);
}

function extractionScript(point) {
  if (!point || Object.keys(point).sort().join('|') !== 'x|y' || !['x','y'].every(key => Number.isFinite(point[key]) && point[key] >= 0 && point[key] <= 16384)) throw Error('TARGET_POINT_INVALID');
  return '(' + inspectPoint.toString() + ')(' + JSON.stringify(point) + ',' + require('./target-metadata.cjs').inspectElement.toString() + ')';
}

module.exports = {extractionScript};
