'use strict';
/**
 * How big the link preview is belongs to a profile (15.1, src/runtime/previewSize.ts), but it travels between computers among the other settings (a transfer, sync).
 * Takes it out of `patch`, a change of the settings meant for the profile `id`, and returns that profile's own change, or null when it has nothing to change: as a plain settings change it would go to the profile in front.
 */
function takePreview(state, id, patch) {
  if (!('linkPreviewSize' in patch || 'linkPreviewOwn' in patch)) return null;
  const { settings, browserProfiles } = state, now = browserProfiles.find((profile) => profile.id === id)?.settings?.preview ?? { size: settings.linkPreviewSize, own: settings.linkPreviewOwn };
  const { linkPreviewSize: size = now.size ?? 'medium', linkPreviewOwn: own = now.own } = patch;
  delete patch.linkPreviewSize; delete patch.linkPreviewOwn;
  const same = size === (now.size ?? 'medium') && (own?.w ?? 0) === (now.own?.w ?? 0) && (own?.h ?? 0) === (now.own?.h ?? 0);
  return same ? null : { preview: { size, ...(own ? { own } : {}) } };
}
module.exports = { takePreview };
