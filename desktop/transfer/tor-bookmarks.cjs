'use strict';
// 15.1: the Tor bookmarks of a profile that comes in as a file or from another computer. A bookmark saved from a Tor tab (`tor: true`) opens in a Tor tab, and it is another bookmark than an ordinary one of the same page.
// The importers' merge (desktop/imports.cjs mergeBookmarks) knows a page by its address alone: beside it one of the two would not come in at all, and the mark would be lost. So for the time of the merge the address of a Tor
// bookmark says which kind it is; folders, places and "already here" stay the merge's own.
//   a Tor bookmark that is here already          stays the only one
//   an ordinary one here of the same page        stays, and the Tor one comes in beside it
//   the very same bookmark, here without its mark (it came in a file or through sync before the mark traveled)   takes it
//   an ordinary one in the file, a Tor one here  as before: the page is already saved, and the one here stays a Tor bookmark; when the file has the page's Tor one too, it knows the difference, and both are kept
const KIND = '\0tor:'; // no address begins like this

/** `incoming`: the nodes collectBookmarks made of `rows` (the payload's bookmarks). Changes `nodes`, as mergeBookmarks does, and answers as it does. */
function mergeWithTor(imports, nodes, incoming, rows, profileId, batchId) {
  const rowOf = new Map(rows.filter((row) => row.url && row.tor === true).map((row) => ['acira-transfer:acira-' + row.id, row]));
  const coming = incoming.filter((node) => node.url && rowOf.has(node.importKey));
  if (!coming.length) return imports.mergeBookmarks(nodes, incoming, profileId, batchId);
  const pages = new Set(coming.map((node) => node.url)), persons = new Set(incoming.filter((node) => node.personOnly && node.url).map((node) => node.url));
  const own = nodes.filter((node) => node.browserProfileId === profileId && node.url), saved = new Set(own.filter((node) => node.tor).map((node) => node.url));
  const byId = new Map(own.map((node) => [node.id, node])), byKey = new Map(own.filter((node) => node.importKey).map((node) => [node.importKey, node]));
  for (const node of own) if (persons.has(node.url)) node.personOnly = true; // the merge's own rule for a payment page: by address, whichever kind the bookmark is
  for (const node of coming) {
    node.tor = true;
    const same = [byKey.get(node.importKey), byId.get(rowOf.get(node.importKey).id)].find((item) => item && item.url === node.url);
    if (same && !saved.has(node.url)) { same.tor = true; saved.add(node.url); }
  }
  for (const node of [...coming, ...own.filter((item) => item.tor && pages.has(item.url))]) node.url = KIND + node.url;
  try { return imports.mergeBookmarks(nodes, incoming, profileId, batchId); }
  finally { for (const node of nodes) if (node.url?.startsWith(KIND)) node.url = node.url.slice(KIND.length); }
}

module.exports = { mergeWithTor };
