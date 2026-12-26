import { zlibSync } from 'fflate'
import { Engine } from '../app/data.ts'
export const asText = data => new TextEncoder().encode(data).buffer
export const input = (path, content) => ({ path, file: new File([content], path.split('/').at(-1)) })
export async function open(files, id = 0, mode = 'auto') {
  const engine = new Engine()
  const index = await engine.index(files)
  const ds = await engine.open({ id, mode })
  return { engine, ds, index, settings: structuredClone(ds.defaults) }
}
export function pgm(w, h, fn = (x, y) => x + y * w) {
  const data = Uint8Array.from({ length: w * h }, (_, k) => fn(k % w, Math.floor(k / w)))
  return new Uint8Array([...new TextEncoder().encode(`P5\n# fixture\n${w} ${h}\n255\n`), ...data])
}
export function tiff({
  width = 2,
  height = 2,
  bits = 32,
  kind = 3,
  values = [1, -8, 1.25, NaN],
  little = true,
  compress = false,
} = {}) {
  const entries = [
    [256, 4, width],
    [257, 4, height],
    [258, 3, bits],
    [259, 3, compress ? 8 : 1],
    [262, 3, 1],
    [273, 4, 0],
    [277, 3, 1],
    [278, 4, height],
    [279, 4, 0],
    [284, 3, 1],
    [339, 3, kind],
  ]
  const offset = 8 + 2 + 12 * entries.length + 4
  const pixels = new DataView(new ArrayBuffer((width * height * bits) / 8))
  for (const [i, v] of values.entries()) {
    const write = 'set' + (kind === 3 ? 'Float' : kind === 2 ? 'Int' : 'Uint') + bits
    pixels[write]((bits / 8) * i, v, little)
  }
  const bytes = compress ? zlibSync(new Uint8Array(pixels.buffer)) : new Uint8Array(pixels.buffer)
  const data = new ArrayBuffer(offset + bytes.byteLength),
    header = new DataView(data)
  entries[5][2] = offset
  entries[8][2] = bytes.length
  header.setUint16(0, little ? 0x4949 : 0x4d4d)
  header.setUint16(2, 42, little)
  header.setUint32(4, 8, little)
  header.setUint16(8, entries.length, little)
  entries.forEach(([tag, type, value], i) => {
    const at = 10 + i * 12
    header.setUint16(at, tag, little)
    header.setUint16(at + 2, type, little)
    header.setUint32(at + 4, 1, little)
    if (type === 3) header.setUint16(at + 8, value, little)
    else header.setUint32(at + 8, value, little)
  })
  new Uint8Array(data, offset).set(bytes)
  return data
}
export function npy(typ, shape, values, fortran = false) {
  let header = `{'descr': '${typ}', 'fortran_order': ${fortran ? 'True' : 'False'}, 'shape': (${shape.join(', ')},), }`
  header += ' '.repeat(64 - ((header.length + 11) % 64)) + '\n'
  const offset = 10 + header.length
  const data = new Uint8Array(offset + values.byteLength)
  data.set([147, 78, 85, 77, 80, 89, 1, 0, header.length, 0])
  data.set(new TextEncoder().encode(header), 10)
  data.set(new Uint8Array(values.buffer), offset)
  return data
}
