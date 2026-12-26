// R101 FIXCLASSIFY (C1): the dangerous-file-type table of the downloads classifier, as DATA.
//
// Source: Chromium, components/safe_browsing/content/resources/download_file_types/download_file_types.asciipb
//   (version_id 70, main branch, read 29 Nov 2026), https://chromium.googlesource.com/chromium/src/
//   Every extension that the file marks `danger_level: DANGEROUS` or `ALLOW_ON_USER_GESTURE` on ANY platform is in CHROMIUM_DANGEROUS_EXTENSIONS below
//   (Chrome warns before it keeps such a file), except the "document exchange" types in CHROMIUM_KEPT_ASKING (they stay a plain download that asks once).
// Licence: BSD-3-Clause, Copyright 2016 The Chromium Authors. "Use of this source code is governed by a BSD-style license that can be found in the LICENSE file."
//   Redistribution and use in source and binary forms, with or without modification, are permitted provided that the following conditions are met:
//   redistributions of source code must retain the above copyright notice, this list of conditions and the following disclaimer; redistributions in binary
//   form must reproduce the above copyright notice, this list of conditions and the following disclaimer in the documentation and/or other materials provided
//   with the distribution; neither the name of Google LLC nor the names of its contributors may be used to endorse or promote products derived from this
//   software without specific prior written permission. THIS SOFTWARE IS PROVIDED "AS IS" WITHOUT WARRANTY OF ANY KIND (see THIRD_PARTY_NOTICES.md).
// Acira additions (not from Chromium, marked below): the macro-enabled Office family and virtual disks (named by an independent review of 28 Nov 2026).

/** `danger_level: DANGEROUS` or `ALLOW_ON_USER_GESTURE` in Chromium's table, minus CHROMIUM_KEPT_ASKING. */
export const CHROMIUM_DANGEROUS_EXTENSIONS: readonly string[] = [
  'cfg', 'dll', 'dng', 'ini', 'local', 'manifest', 'scf',
  'accda', 'accdb', 'accde', 'accdr', 'action', 'ad', 'ade', 'adp', 'apk', 'app', 'applescript', 'application', 'appref-ms', 'appx', 'appxbundle', 'as', 'asp', 'asx', 'atloc',
  'bas', 'bash', 'bat', 'bgi', 'caction', 'cdr', 'cer', 'chi', 'chm', 'class', 'cmd', 'com', 'command', 'configprofile', 'cpgz', 'cpi', 'cpl', 'crt', 'crx', 'csh',
  'dart', 'dc42', 'deb', 'definition', 'der', 'desktop', 'dex', 'diagcab', 'diagcfg', 'diagpkg', 'diskcopy42', 'dmg', 'dmgpart', 'drv', 'dvdr', 'dylib', 'efi', 'exe',
  'fileloc', 'fon', 'ftploc', 'fxp', 'gadget', 'grp', 'hlp', 'hta', 'htt', 'img', 'imgpart', 'inetloc', 'inf', 'ins', 'internetconnect', 'inx', 'iqy', 'isp', 'isu',
  'jar', 'jnlp', 'job', 'js', 'jse', 'ksh', 'library-ms', 'lnk', 'mad', 'maf', 'mag', 'mam', 'maq', 'mar', 'mas', 'mat', 'mau', 'mav', 'maw', 'mda', 'mdb', 'mde', 'mdt', 'mdw', 'mdz',
  'mmc', 'mobileconfig', 'mof', 'mpkg', 'msc', 'msh', 'msh1', 'msh1xml', 'msh2', 'msh2xml', 'mshxml', 'msi', 'msix', 'msixbundle', 'msp', 'mst',
  'ndif', 'networkconnect', 'ocx', 'ops', 'osas', 'osax', 'out', 'oxt', 'paf', 'pax', 'pcd', 'pet', 'pif', 'pkg', 'pl', 'plg', 'prf', 'prg', 'ps1', 'ps1xml', 'ps2', 'ps2xml', 'psc1', 'psc2', 'psm1', 'pst', 'pup',
  'py', 'pyc', 'pyd', 'pyo', 'pyw', 'pyz', 'pyzw', 'rb', 'reg', 'rgs', 'rpm', 'run', 'scpt', 'scptd', 'scr', 'sct', 'search-ms', 'seplugin', 'service', 'settingcontent-ms',
  'sh', 'shar', 'shb', 'shs', 'slk', 'slp', 'smi', 'sparsebundle', 'sparseimage', 'spl', 'swf', 'sys', 'tcsh', 'toast', 'u3p', 'udif', 'url', 'vb', 'vbe', 'vbs', 'vbscript',
  'vsdm', 'vsmacros', 'vssm', 'vstm', 'webloc', 'website', 'wflow', 'workflow', 'ws', 'wsc', 'wsf', 'wsh', 'xbap', 'xip', 'xll', 'xnk', 'xrm-ms',
]

/** In Chromium's warn list but plain documents / data (Visio documents, XML and its schemas / stylesheets, saved mail and web archives): they stay a download that asks once. */
export const CHROMIUM_KEPT_ASKING: readonly string[] = ['xml', 'xsd', 'xsl', 'eml', 'msg', 'mht', 'mhtml', 'vsd', 'vsdx', 'vss', 'vssx', 'vst', 'vstx', 'vdx', 'vsw', 'vsx', 'vtx', 'rels', 'partial']

/** Acira additions: macro-enabled Office documents run code when opened; virtual disks and disk images mount as a drive (the existing iso / img / appimage entries stay). */
export const ACIRA_EXTRA_DANGEROUS_EXTENSIONS: readonly string[] = [
  'docm', 'dotm', 'xlsm', 'xltm', 'xlam', 'pptm', 'potm', 'ppam', 'ppsm', 'sldm', 'vhd', 'vhdx', 'vmdk',
  // R101 effectheld (founder ruling): a downloaded web page or SVG runs script when opened from disk, and the agent has no need to download one
  'html', 'htm', 'xhtml', 'shtml', 'svg', 'mht', 'mhtml',
]

/** Windows ignores trailing dots and spaces in a file name ("setup.exe." and "setup.exe " run as setup.exe) and an NTFS stream suffix ("setup.exe::$DATA"). */
function stripFileNameTail(name: string): string {
  return name
    .replace(/::\$[a-z_]+$/i, '')
    .replace(/[;?#].*$/, '')
    .replace(/[\s. ​-‍⁠﻿]+$/g, '')
}

/** A file name from a path piece / query value: decode percent-escapes (once, then once more when an escape of an escape is left), drop the directory part and the tail Windows ignores. */
export function normalisedFileName(raw: string): string {
  let s = raw
  for (let i = 0; i < 2; i++) {
    try {
      const d = decodeURIComponent(s)
      if (d === s) break
      s = d
    } catch {
      break
    }
  }
  const last = s.split(/[\\/]/).pop() ?? ''
  return stripFileNameTail(last).toLowerCase()
}

/** Every extension a file name can run as: the last one, and (double extension "report.pdf.exe", "invoice.exe.txt") every other dot-separated part after the first. */
function extensionsOfName(name: string): string[] {
  const parts = name.split('.')
  if (parts.length < 2) return []
  const exts: string[] = []
  const last = parts[parts.length - 1]!.replace(/[^a-z0-9_-]+$/g, '')
  if (last) exts.push(last)
  // a whole "x-ms" style extension ("library-ms", "search-ms", "appref-ms") is one extension; the middle parts count as double extensions
  for (const p of parts.slice(1, -1)) if (p) exts.push(p.replace(/[^a-z0-9_-]+$/g, ''))
  return exts.filter(Boolean)
}

/**
 * Every extension a file name can run as. The name is read twice: as normalisedFileName gives it (the tail after ';' or an NTFS stream is dropped) AND with ';' and ':' as dots, because Windows saves
 * "report.pdf;.exe" as an .exe and "a.txt:evil.exe" names a stream: whichever reading finds an executable type counts (R101 effectheld2, review6 FIXCLASSIFY).
 */
export function extensionsOfFileName(raw: string): string[] {
  let s = raw
  for (let i = 0; i < 2; i++) {
    try {
      const d = decodeURIComponent(s)
      if (d === s) break
      s = d
    } catch {
      break
    }
  }
  const last = s.split(/[\/]/).pop() ?? ''
  const joined = stripFileNameTail(last.replace(/[;:]+/g, '.')).toLowerCase()
  return [...new Set([...extensionsOfName(normalisedFileName(raw)), ...extensionsOfName(joined)])]
}

export const DANGEROUS_EXTENSION_SET: ReadonlySet<string> = new Set([...CHROMIUM_DANGEROUS_EXTENSIONS, ...ACIRA_EXTRA_DANGEROUS_EXTENSIONS])
