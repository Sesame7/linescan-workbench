import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { deflateSync, inflateSync } from 'node:zlib'

// Keep the versioned sample and its source identity stable for saved projects.
// Only the offline HTML repacks it for transport, without requantizing anything.
export async function sampleData() {
  const file = name => readFile(new URL('../assets/bogie.' + name, import.meta.url))
  const source = await file('bin')
  const { width, height, sha256 } = JSON.parse(await file('json'))
  if (createHash('sha256').update(source).digest('hex') !== sha256)
    throw Error('Example checksum failed')
  const raw = inflateSync(source),
    n = width * height
  if (raw.length !== 5 * n) throw Error('Invalid sample dimensions')
  const encoded = Buffer.alloc(raw.length)
  for (let i = 0; i < n; i++) encoded[i] = raw[i] - (i < width ? 0 : raw[i - width])
  for (const start of [n, 3 * n]) {
    const previous = new Int16Array(width)
    let value = 0
    for (let i = 0; i < n; i++) {
      const x = i % width
      if (!x) value = 0
      value += raw.readInt16LE(start + 2 * i)
      // Fold signed differences and keep the low and high byte planes separate.
      const delta = ((value - previous[x]) << 16) >> 16
      previous[x] = value
      const folded = (delta << 1) ^ (delta >> 15)
      encoded[start + i] = folded
      encoded[start + n + i] = folded >>> 8
    }
  }
  return { width, height, size: source.length, packed: deflateSync(encoded, { level: 9 }) }
}
