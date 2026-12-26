import { PointWriter } from './points.ts'
import { check, MAX_POINTS } from './model.ts'

/** STL is a triangle soup. Preserve facet and vertex order rather than welding
 * coincident points or silently imposing a physical unit. */
export function stl(data: ArrayBuffer) {
  const view = new DataView(data)
  const count = view.byteLength >= 84 ? view.getUint32(80, true) : 0
  const binary = count > 0 && 84 + count * 50 === view.byteLength
  const writer = new PointWriter('STL', binary ? count * 3 : 2048)
  if (binary) {
    for (let index = 0; index < count; index++) {
      const start = index * 50 + 96
      for (let k = start; k < start + 36; k += 12)
        writer.add(view.getFloat32(k, true), view.getFloat32(k + 4, true), view.getFloat32(k + 8, true))
    }
  } else {
    check(data.byteLength <= 128 * 1024 * 1024, '文本 STL 超过 128 MiB')
    const text = new TextDecoder().decode(data)
    const fail = 'STL 内容或面片数量不符'
    check(/^\s*solid\b/i.test(text) && /\bendsolid\b/i.test(text) && !text.includes('\0'), fail)
    let inside = false,
      n = 0
    for (const row of text.split(/\r\n?|\n/)) {
      const t = row.trim().split(/\s+/),
        id = t[0].toLowerCase()
      if (id === 'facet') {
        check(!inside, fail)
        inside = true
        n = 0
      } else if (id === 'vertex') {
        check(inside && n < 3 && t.length === 4, fail)
        writer.add(Number(t[1]), Number(t[2]), Number(t[3]))
        n++
      } else if (id === 'endfacet') {
        check(inside && n === 3, fail)
        inside = false
      }
    }
    check(!inside, fail)
  }
  const points = writer.finish()
  check(points.rejected === 0 && points.total <= MAX_POINTS, 'STL 含无效顶点')
  const faces = new Uint32Array(points.total)
  for (let i = 0; i < faces.length; i++) faces[i] = i
  points.mesh = { faces }
  return points
}
