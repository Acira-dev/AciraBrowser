/** The block marked \/*@only tint=site*\/ ... \/*@end*\/ (the plate under Acira's own site colour) is written only while the site colour switch is on (the art lead's pack.mjs
 *  inline). Acira has no such switch for templates (data-template-tint is never set), so it is always left out: a fifth of the stylesheet's text, never shown. */
export const siteBlock = (layer: string, site: boolean): string => layer.replace(/\/\*@only tint=site\*\/([\s\S]*?)\/\*@end\*\//g, (_, body: string) => (site ? body : ''));
