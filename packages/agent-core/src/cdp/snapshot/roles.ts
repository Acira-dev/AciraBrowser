// Ported from BrowserOS (https://github.com/browseros-ai/BrowserOS) packages/browser-core/src/core/snapshot/roles.ts, AGPL-3.0-or-later; modified for Acira.
export const INTERACTIVE_ROLES: ReadonlySet<string> = new Set([
  'button',
  'link',
  'textbox',
  'searchbox',
  'textarea',
  'checkbox',
  'radio',
  'combobox',
  'menuitem',
  'menuitemcheckbox',
  'menuitemradio',
  'tab',
  'switch',
  'slider',
  'spinbutton',
  'option',
  'treeitem',
  'listbox',
  'DisclosureTriangle',
  // Acira: native date/time pickers. Chrome exposes <input type=date|time|datetime-local|month|week> as these roles
  // with only the inner segments as spinbuttons; the host input itself needs a ref so fill/type can set its value.
  'Date',
  'DateTime',
  'InputTime',
  // Acira (BU2): the colour field (<input type=color>), which fill sets from #RRGGBB
  'ColorWell',
])

export const SKIP_ROLES: ReadonlySet<string> = new Set([
  'none',
  'presentation',
  'LineBreak',
  'InlineTextBox',
  'StaticText',
  'text',
])

export const ROOT_ROLES: ReadonlySet<string> = new Set([
  'RootWebArea',
  'WebArea',
])

export const VALUE_ROLES: ReadonlySet<string> = new Set([
  'textbox',
  'searchbox',
  'textarea',
  'combobox',
  'spinbutton',
  'slider',
  'Date',
  'DateTime',
  'InputTime',
])
