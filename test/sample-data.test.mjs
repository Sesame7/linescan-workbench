import { readFile } from 'node:fs/promises'
import { inflateSync } from 'node:zlib'
import test from 'node:test'
import assert from 'node:assert/strict'
import { sampleData } from '../scripts/sample-data.mjs'
import { example } from '../app/sample.ts'

test('offline transport preserves every decoded grayscale, height and X sample, plus the project identity', async () => {
  const original = await readFile(new URL('../assets/bogie.bin', import.meta.url))
  const { width, height, size, packed } = await sampleData()
  assert.ok(packed.byteLength < original.byteLength)
  globalThis.__EXAMPLE__ = packed.toString('base64')
  globalThis.__EXAMPLE_WIDTH__ = width
  globalThis.__EXAMPLE_HEIGHT__ = height
  globalThis.__EXAMPLE_SIZE__ = size
  const { entry, rasters } = example()
  assert.equal(entry.info.size, original.length)
  const bytes = inflateSync(original)
  const n = width * height
  assert.equal(Buffer.compare(bytes.subarray(0, n), rasters[0].data), 0)
  for (let k = 1; k <= 2; k++) {
    const expected = new Float32Array(n)
    const source = (2 * k - 1) * n
    let value = 0
    for (let i = 0; i < n; i++) {
      if (!(i % width)) value = 0
      value = ((value + bytes.readInt16LE(source + i * 2)) << 16) >> 16
      expected[i] = value / 10
    }
    assert.equal(Buffer.compare(Buffer.from(expected.buffer), Buffer.from(rasters[k].data.buffer)), 0)
  }
})
