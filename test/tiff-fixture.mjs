import { zlibSync } from 'fflate'

// Minimal TIFF writer. Data offsets can also refer to virtual files beyond 4 GiB.
export function stack({
  big = false,
  little = true,
  width = 4,
  height = 3,
  pages = 3,
  kind = 3,
  bits = 32,
  compression = 1,
  predict = false,
  offset = 0,
  entries,
  repeat = false,
  sample = (i, x, y) => i * 1000 + y * 10 + x - 0.5,
} = {}) {
  const n = big ? 8 : 4,
    head = n * 2,
    field = big ? 20 : 12,
    num = big ? 8 : 2
  const size = 12 * field + num + n
  let pixels = head + size * pages
  const buf = new Uint8Array(pixels)
  const v = new DataView(buf.buffer)
  const put = (at, k, a) => {
    if (k === 8) v.setBigUint64(at, BigInt(a), little)
    else v[k === 4 ? 'setUint32' : 'setUint16'](at, a, little)
  }
  v.setUint16(0, little ? 0x4949 : 0x4d4d)
  put(2, 2, big ? 43 : 42)
  if (big) put(4, 2, 8)
  put(n, n, head)
  const parts = [buf]
  for (let frame = 0; frame < pages; frame++) {
    const at = head + frame * size
    let data
    if (!offset) {
      if (entries) data = entries[frame]
      else {
        data = new Uint8Array((width * height * bits) / 8)
        const out = new DataView(data.buffer)
        for (let y = 0; y < height; y++)
          for (let x = 0; x < width; x++) {
            let q = sample(frame, x, y)
            if (predict && x) q -= sample(frame, x - 1, y)
            out['set' + ['', 'Uint', 'Int', 'Float'][kind] + bits](
              ((y * width + x) * bits) / 8,
              q,
              little,
            )
          }
        if (compression === 8) data = zlibSync(data)
      }
      parts.push(data)
    }
    const len = offset ? (width * height * bits) / 8 : data.length
    const tags = [
      [256, 4, width],
      [257, 4, height],
      [258, 3, bits],
      [259, 3, compression],
      [262, 3, 1],
      [273, big ? 16 : 4, offset || pixels],
      [277, 3, 1],
      [278, 4, height],
      [279, big ? 16 : 4, len],
      [284, 3, 1],
      [317, 3, predict ? 2 : 1],
      [339, 3, kind],
    ]
    put(at, num, tags.length)
    for (const [j, [tag, type, value]] of tags.entries()) {
      const k = at + num + j * field
      put(k, 2, tag)
      put(k + 2, 2, type)
      put(k + 4, n, 1)
      put(k + 4 + n, type === 3 ? 2 : type === 4 ? 4 : 8, value)
    }
    put(at + size - n, n, frame + 1 < pages ? at + size : repeat ? head : 0)
    pixels += len
  }
  const bytes = new Uint8Array(offset ? buf.length : pixels)
  let k = 0
  for (const p of parts) {
    bytes.set(p, k)
    k += p.length
  }
  return bytes
}

export function largeTiff(path, rows, cols, offset = 2 ** 32 + 4096) {
  const header = stack({ pages: 1, offset, big: true, width: cols, height: rows, bits: 16, kind: 1 })
  const reads = []
  return {
    reads,
    file: {
      path,
      file: {
        size: offset + rows * cols * 2,
        arrayBuffer() {
          throw Error('Unexpected full read')
        },
        slice(start, end) {
          reads.push([start, end])
          const bytes = new Uint8Array(end - start)
          if (start === 0) bytes.set(header)
          if (start >= offset) {
            const view = new DataView(bytes.buffer)
            const index = (start - offset) / 2
            for (let i = 0; i < bytes.length / 2; i++) view.setUint16(i * 2, (i + index) % 65521, true)
          }
          return new Blob([bytes])
        },
      },
    },
  }
}
