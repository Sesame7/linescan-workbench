// The offline build supplies display names for serialized labels only.
// Source names, paths, digests and recipe units must remain portable.
declare const __DISPLAY_NAMES__: Record<string, string>
declare const __WIRE_UNITS__: Record<string, string>
const labels = typeof __DISPLAY_NAMES__ === 'undefined' ? {} : __DISPLAY_NAMES__
const units = typeof __WIRE_UNITS__ === 'undefined' ? {} : __WIRE_UNITS__
export const english = typeof __DISPLAY_NAMES__ !== 'undefined'
function lookup(key: string, table: Record<string, string>) {
  return Object.hasOwn(table, key) ? table[key] : key
}
export const displayLabel = (value: string) => lookup(value, labels)
export const wireUnit = (unit: string) => lookup(unit, units)
// Count suffixes are translated before bundling. Never rewrite user-supplied titles or records.
export function lineLabel(count: string | number, suffix = ' 行') {
  return (
    count + (english && Math.abs(Number(count)) === 1 ? suffix.replace(/\blines\b/, 'line') : suffix)
  )
}
export function displayFormat(name: string) {
  if (!english) return name
  return name
    .split(' + ')
    .map(segment => {
      const direct = displayLabel(segment)
      if (direct !== segment) return direct
      return segment.split(' · ').map(displayLabel).join(' · ')
    })
    .join(' + ')
}
