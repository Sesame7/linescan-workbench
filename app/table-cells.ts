import { check } from './model.ts'
export function fields(row: string, sep: string) {
  if (sep === ' ') return row.trim().split(/\s+/)
  if (!row.includes('"')) return row.split(sep)
  const parts: string[] = []
  let quoted = false,
    s = ''
  for (let i = 0; i < row.length; i++) {
    const c = row[i]
    if (c === '"') {
      if (quoted && row[i + 1] === '"') {
        s += c
        i++
      } else quoted = !quoted
    } else if (c === sep && !quoted) {
      parts.push(s)
      s = ''
    } else s += c
  }
  check(!quoted, 'CSV 引号不成对')
  parts.push(s)
  return parts
}
export function num(value: string | undefined): number {
  if (value == null || !value.trim()) return NaN
  const n = Number(value)
  if (Number.isFinite(n)) return n
  if (/^(?:na|nan|null|none|n\/a|[+-]?inf(?:inity)?|-|–|—)$/i.test(value.trim())) return NaN
  if (!Number.isNaN(n)) return NaN
  throw new Error('表格中含有非数值字段')
}
