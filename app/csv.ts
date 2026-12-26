export type Cell = string | number | boolean | null | undefined
/** Keep negative numbers numeric. Prevent spreadsheet evaluation of arbitrary
 * filenames, labels and diagnostics, even after whitespace normalization. */
export function cell(value: Cell) {
  if (value == null || (typeof value === 'number' && !Number.isFinite(value))) return ''
  if (typeof value !== 'string') return String(value)
  const s = /^\s*[=+@\-＝＋＠－]|^[\t\r\n]/.test(value) ? "'" + value : value
  return /[",\r\n]/.test(s) ? '"' + s.replaceAll('"', '""') + '"' : s
}
export const row = (values: Cell[]) => values.map(cell).join(',') + '\r\n'
export const csvBlob = (lines: BlobPart[]) =>
  new Blob(['\ufeff', ...lines], { type: 'text/csv;charset=utf-8' })
