// A file imported as its own text (`import src from './page-script.js?raw'`): vitest resolves it natively, scripts/build.mjs resolves it with its `raw-text` plugin.
declare module '*?raw' {
  const text: string
  export default text
}
