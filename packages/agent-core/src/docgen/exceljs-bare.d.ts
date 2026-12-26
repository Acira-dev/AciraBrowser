// SPDX-License-Identifier: AGPL-3.0-only
// exceljs ships types for the package root only. Its "bare" entry is the same API without the streaming reader / writer (see docgen/xlsx.ts).
declare module 'exceljs/lib/exceljs.bare' {
  import ExcelJS = require('exceljs')
  export = ExcelJS
}
