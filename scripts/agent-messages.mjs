// The agent's messages are their own files (src/i18n/agent/keys.json lists the ids by prefix): the browser's catalogs carry none of them, so a browser with the agent off holds
// no agent sentence in any language. Every build path takes the split from here: the page (vite.config.ts, apps/agent-panel/vite.config.ts), the main process (scripts/desktop-bundle.mjs)
// and the packaged files (scripts/build-agent.mjs). Nothing in src/i18n/*.json is moved or rewritten.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

export const LANGUAGES = ['en', 'es', 'fr', 'de', 'pt-BR', 'it', 'ja', 'zh-CN', 'ar', 'tr', 'ru', 'ko', 'hi'];
const here = path.resolve(import.meta.dirname, '..');

/** How a build reads a file of the tree it builds: from disk under `root`, or (the release builds) from the committed tree, so the split is made from committed text only. */
export const diskReader = (root = here) => relative => fs.readFileSync(path.join(root, relative), 'utf8');

/** The agent's id rule, from src/i18n/agent/keys.json: the ids that start with one of `prefixes`, except the exact ids of `keep`. It is a list (`prefixes`) with a `keep` property, so every caller passes it as one value. */
export function agentPrefixes(read = diskReader()) {
  const file = JSON.parse(read('src/i18n/agent/keys.json'));
  const list = file.prefixes, keep = file.keep ?? [];
  if (!Array.isArray(list) || !list.length || list.some(item => typeof item !== 'string' || !item.length)) throw new Error('src/i18n/agent/keys.json: "prefixes" must be a list of id prefixes.');
  if (!Array.isArray(keep) || keep.some(item => typeof item !== 'string')) throw new Error('src/i18n/agent/keys.json: "keep" must be a list of ids.');
  return Object.assign([...list], {keep: new Set(keep)});
}
export const isAgentId = (id, prefixes) => !prefixes.keep?.has(id) && prefixes.some(prefix => id.startsWith(prefix));

/** One catalog (an object of id -> text) as two: the browser's ids and the agent's. Order inside each part is the catalog's own. */
export function splitCatalog(catalog, prefixes = agentPrefixes()) {
  const base = {}, agent = {};
  for (const [id, text] of Object.entries(catalog)) (isAgentId(id, prefixes) ? agent : base)[id] = text;
  return {base, agent};
}

/** The language a catalog file is for: src/i18n/<code>.json, or null for any other path. */
export function catalogCode(file) {
  const match = /[\\/]src[\\/]i18n[\\/]([A-Za-z-]+)\.json(?:\?agent)?$/.exec(file);
  return match && LANGUAGES.includes(match[1]) ? match[1] : null;
}

/** vite: a catalog import gives the browser's ids; `./xx.json?agent` gives the agent's. Only in a build (the dev server and the tests keep whole catalogs, so a source run still shows every sentence). */
export function agentMessagesPlugin(root = here) {
  let prefixes;
  return {
    name: 'acira-agent-messages', enforce: 'pre', apply: 'build',
    buildStart() { prefixes = agentPrefixes(diskReader(root)); },
    transform(code, id) {
      if (!catalogCode(id)) return null;
      const {base, agent} = splitCatalog(JSON.parse(code), prefixes);
      return {code: JSON.stringify(id.endsWith('?agent') ? agent : base), map: null};
    },
  };
}

/** esbuild (the main process): `src/i18n/<code>.json` is the browser's ids only. The agent's go to files (writeAgentCatalogs). */
export function agentMessagesEsbuild(read = diskReader()) {
  return {name: 'acira-agent-messages', setup(build) {
    const prefixes = agentPrefixes(read);
    build.onLoad({filter: /[\\/]src[\\/]i18n[\\/][A-Za-z-]+\.json$/}, args => {
      if (!catalogCode(args.path)) return undefined;
      return {contents: JSON.stringify(splitCatalog(JSON.parse(fs.readFileSync(args.path, 'utf8')), prefixes).base), loader: 'json'};
    });
  }};
}

/** The agent's file for one language, as written next to the agent's code: brotli of the JSON object. */
export const agentCatalogFile = code => `${code}.json.br`;
export function packAgentCatalog(agent) {
  const json = JSON.stringify(agent);
  return zlib.brotliCompressSync(Buffer.from(json, 'utf8'), {params: {[zlib.constants.BROTLI_PARAM_QUALITY]: 9, [zlib.constants.BROTLI_PARAM_LGWIN]: 24, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: json.length}});
}
/** Writes <outDir>/<code>.json.br for the thirteen languages from the tree's catalogs. Returns the files written. */
export function writeAgentCatalogs(outDir, read = diskReader()) {
  const prefixes = agentPrefixes(read);
  fs.mkdirSync(outDir, {recursive: true});
  return LANGUAGES.map(code => {
    const {agent} = splitCatalog(JSON.parse(read(`src/i18n/${code}.json`)), prefixes);
    const file = path.join(outDir, agentCatalogFile(code));
    fs.writeFileSync(file, packAgentCatalog(agent));
    return file;
  });
}
