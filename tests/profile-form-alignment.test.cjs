"use strict";
// Settings › Profiles: the profile's own question (ProfileFront.tsx) has one column and one edge, its picture in the middle. Also: the importer reports which sources are already imported,
// so "Bring in another account" never offers one twice.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");
const strip = (css) => css.replace(/\/\*[\s\S]*?\*\//g, "");
/** The declarations of the rule whose selector list is exactly `selector` (whitespace-insensitive). */
function rule(css, selector) {
  const want = selector.replace(/\s+/g, " ").trim();
  for (const match of strip(css).matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (match[1].replace(/\s+/g, " ").trim() !== want) continue;
    const decls = {};
    for (const part of match[2].split(";")) {
      const at = part.indexOf(":");
      if (at > 0) decls[part.slice(0, at).trim()] = part.slice(at + 1).trim();
    }
    return decls;
  }
  assert.fail(`no rule for ${selector}`);
}

const css = read("src/features/accounts/profile-manager.css");
const look = read("src/features/settings/look/look.css");
const tsx = read("src/features/accounts/ProfileFront.tsx");
const suggestions = read("src/features/accounts/ProfileSuggestions.tsx");

test("the person stands in the middle of the profile's own question, and every field under it is as wide as the next: one column, one edge", () => {
  assert.match(tsx, /<div className="sx-face" data-row=""><Face profile=\{profile\} size=\{88\} name=\{name \|\| profile\.name\} color=\{color\} avatar=\{initial \|\| null\} \/>/, "the picture follows what is typed");
  assert.match(tsx, /<ProfileAvatar name=\{name\} color=\{chosen\} size=\{88\} \/>/, "and so does a new profile's, at the same size");
  assert.equal(rule(look, ".sx-form").display, "grid"); assert.equal(rule(look, ".sx-form")["grid-template-columns"], undefined, "one column");
  assert.equal(rule(look, ".sx-face")["justify-items"], "center");
  const editor = tsx.slice(tsx.indexOf("export function ProfileEditor"), tsx.indexOf("export function NewProfile")), order = ['className="sx-face"', "<Colours", '-name`}', '-initial`}', '-email`}', 't("profiles.addPhoto")', 't("profiles.removePhoto")', 't("profiles.defaultHint")', 't("profiles.removeEllipsis")', 't("profiles.save")'].map((piece) => editor.indexOf(piece, editor.indexOf('step="edit"')));
  assert.ok(order.every((at, i) => at > (i ? order[i - 1] : -1)), `picture, colours, name, letter, address, photo, default, removal, answers: ${order}`);
});

test("removing asks once, says what goes, and the safe answer has the focus", () => {
  assert.match(tsx, /\(removing \? keep\.current : input\.current\)\?\.focus/); assert.match(tsx, /<Key ref=\{keep\}.*?\{t\("profiles\.keep"\)\}<\/Key><Key kind="delete"/);
  assert.match(tsx, /current \? t\("profiles\.removeBodyCurrent"\) : t\("profiles\.removeBody"\)/);
  // where the agent was used, its chats go with the profile, and the question says it; a browser without the agent never speaks of chats
  assert.match(tsx, /chats \? \(current \? t\("profiles\.removeBodyCurrentAgent"\) : t\("profiles\.removeBodyAgent"\)\) : current/);
  assert.match(tsx, /type: "profiles\.kept"/);
});

test("suggestion avatars wear their browser's icon on the avatar column", () => {
  const face = rule(css, ".pm-suggest-face");
  assert.equal(face.width, "var(--pm-avatar)");
  assert.equal(face.height, "var(--pm-avatar)");
  assert.match(suggestions, /className="st-row st-profile pm-row pm-suggest"/, "the same row grammar as the list");
  assert.match(suggestions, /browserIconFor\(found\.icons, source\.browser\)/, "R4-53's real browser icons");
});

test("the importer reports sources any local profile still holds an import from", () => {
  const { createImporter } = require("../desktop/imports.cjs");
  const batches = {
    me: [{ id: "1", sourceId: "chrome-work" }, { id: "2", sourceId: "edge-home", undoneAt: 5 }, { id: "3", browser: "HTML" }],
    other: [{ id: "4", sourceId: "firefox" }, { id: "5", sourceId: "chrome-work" }],
    secret: [{ id: "6", sourceId: "brave" }],
  };
  const state = { activeBrowserProfileId: "me", browserProfiles: [{ id: "me" }, { id: "other" }, { id: "secret", private: true }] };
  const importer = createImporter({ database: { imports: (id) => batches[id] || [] }, getState: () => state, commit() {}, roots: [], firefoxRoots: [] });
  assert.deepEqual(importer.importedSourceIds().sort(), ["chrome-work", "firefox"]);
  assert.match(read("desktop/main.cjs"), /case 'imports\.discover':[^\n]*imported:importer\.importedSourceIds\(\)/);
});
