import {build} from 'esbuild';
import {bundleAnswerPreload, bundleFrameStartPreload, bundleShotPicker} from './desktop-bundle.mjs';
await build({entryPoints:['desktop/ui-preload-entry.cjs'],outfile:'desktop/ui-preload.cjs',bundle:true,platform:'node',format:'cjs',target:'node24',external:['electron'],logLevel:'warning'});
// Answering cookie banners (browser-services/autoconsent-preload-entry.cjs): a sandboxed frame preload cannot require DuckDuckGo's autoconsent, so it is bundled in.
await bundleAnswerPreload({root:process.cwd(),outfile:'desktop/browser-services/autoconsent-preload.cjs',banner:'/* Built by scripts/build-ui-preload.mjs from autoconsent-preload-entry.cjs. Includes @duckduckgo/autoconsent (MPL-2.0, LICENSE.autoconsent.txt; source: https://github.com/duckduckgo/autoconsent). */',logLevel:'warning'});
// 14.6 (RAM): the page-start scripts every session has, as ONE preload (browser-services/frame-start-preload-entry.cjs lists them).
await bundleFrameStartPreload({root:process.cwd(),outfile:'desktop/browser-services/frame-start-preload.cjs',logLevel:'warning'});
// 15.1: Acira's own color picker for the screenshot editor's page (src/shotPicker/index.tsx).
await bundleShotPicker({root:process.cwd(),outfile:'desktop/shot-picker.js',logLevel:'warning'});
