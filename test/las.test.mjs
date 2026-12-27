import test from 'node:test'
import assert from 'node:assert/strict'
import { zipSync } from 'fflate'
import { input, open } from './helpers.mjs'
import { lazFixture, longRamp } from './laz-fixture.mjs'
import { slice } from '../app/slice.ts'
import { originals } from '../app/ply-output.ts'
import { ply } from '../app/points.ts'
import { Engine } from '../app/data.ts'

test('direct, renamed and archived LAZ recover every scaled integer and RGB triplet', async () => {
  const raw = lazFixture()
  for (const entry of [
    input('scan.laz', raw),
    input('scan.las', raw),
    input('scan.zip', zipSync({ 'scan.laz': raw })),
  ]) {
    const { ds, engine } = await open([entry])
    assert.equal(ds.format, 'LAZ 1.4 · 7')
    assert.equal(ds.totalPoints, 13)
    for (let k = 0; k < 13; k++) {
      const i = 3 * k
      assert.deepEqual(
        [...engine.points.xyz.slice(i, i + 3)],
        [2134567.5 + (k - 8) * 0.0001, -199001.5 - k * 0.04, 110.212 + k * 0.001],
      )
      assert.deepEqual(
        [...engine.points.rgb.slice(i, i + 3)],
        [(k * 5) % 256, (k * 23) % 256, (k * 211) % 256],
      )
    }
  }
})

test('unsupported waveform, inconsistent point counts, truncated chunks and invalid LASzip records are refused', async () => {
  const read = b => open([input('invalid.laz', b)])
  const raw = lazFixture()
  await assert.rejects(read(raw.subarray(0, raw.length - 9)), /截断/)
  for (const [offset, value, err] of [
    [100, 0xffffffff, /压缩/],
    [247, 6000001, /压缩/],
    [raw.readUInt32LE(96), 123, /压缩/],
    [raw.indexOf('laszip encoded') + 52 + 12, 0, /压缩/],
  ]) {
    const b = lazFixture()
    b.writeUInt32LE(value, offset)
    await assert.rejects(read(b), err)
  }
  raw[104] = 128 + 9
  raw.writeUInt16LE(59, 105)
  await assert.rejects(read(raw), /波形/)
})

test('LAS segment selection reads one header and exactly the selected points above 4 GiB', async () => {
  const count = 216000007,
    size = 20,
    start = 227
  const header = Buffer.alloc(375)
  header.write('LASF')
  header.set([1, 2], 24)
  header.writeUInt16LE(start, 94)
  header.writeUInt32LE(start, 96)
  header.writeUInt16LE(size, 105)
  header.writeUInt32LE(count, 107)
  for (let i = 0; i < 3; i++) header.writeDoubleLE(1, 131 + 8 * i)
  const reads = []
  const file = {
    size: start + count * size,
    arrayBuffer: () => assert.fail('whole file read'),
    slice(a, b) {
      reads.push([a, b])
      return {
        async arrayBuffer() {
          if (a === 0) return header.buffer
          assert.ok(b - a <= 64 * 1024 * 1024)
          const data = new ArrayBuffer(b - a),
            v = new DataView(data)
          v.setInt32(0, (a - start) / size, true)
          v.setUint16(12, 65432, true)
          v.setInt32(b - a - size, (b - start) / size - 1, true)
          v.setUint16(b - a - size + 12, 234, true)
          return data
        },
      }
    },
  }
  const engine = new Engine()
  const index = await engine.index([{ path: 'factory/large.las', file }])
  assert.deepEqual(reads, [[0, 375]])
  assert.equal(index.groups.length, 109)
  assert.equal(index.total, 1)
  const last = await engine.open({ id: 108 })
  assert.equal(last.totalPoints, 7)
  assert.equal(last.name, 'large.las · 216000001–216000007 / 216000007')
  assert.equal(engine.points.xyz[0], 216000000)
  assert.deepEqual([...engine.points.intensity], [65432, 0, 0, 0, 0, 0, 234])
  assert.equal(engine.points.xyz.at(-3), count - 1)
  await engine.open({ id: 107 })
  assert.equal(engine.points.xyz[0], 214000000)
  assert.equal(engine.points.xyz.at(-3), 215999999)
  assert.deepEqual(reads, [
    [0, 375],
    [start + size * 216000000, file.size],
    [start + size * 214000000, start + size * 216000000],
  ])
})

test('LAZ reads the last compressed chunk directly, preserving source indices in CSV and PLY', async () => {
  const bytes = longRamp()
  const file = new Blob([bytes])
  const reads = []
  const mock = {
    size: file.size,
    arrayBuffer: () => assert.fail('full LAZ read'),
    slice(a, b) {
      reads.push([a, b])
      return file.slice(a, b)
    },
  }
  const { ds, index, engine, settings } = await open([{ file: mock, path: 'ramp.laz' }], 3)
  assert.equal(ds.pointOffset, 6000000)
  assert.equal(ds.totalPoints, 7)
  assert.equal(index.groups.length, 4)
  assert.ok(
    reads.every(([a, b]) => b <= 500 || a > 40000),
    JSON.stringify(reads),
  )
  const s = await slice(engine.points, {
    normal: 1,
    center: 0,
    thickness: 1,
    settings,
    mesh: false,
    exportCSV: true,
  })
  assert.deepEqual([...s.ids], [6000000, 6000001, 6000002, 6000003, 6000004, 6000005, 6000006])
  assert.match(await s.csv.text(), /6000006,0,750000.75,0,1.5,measured_point/)
  const data = await originals(engine.points).arrayBuffer()
  const start = Buffer.from(data).indexOf('end_header\n') + 11
  assert.match(
    Buffer.from(data, 0, start).toString(),
    /property double input_index\nproperty double intensity\n/,
  )
  assert.equal(data.byteLength - start, 7 * 40)
  assert.equal(new DataView(data).getFloat64(start + 24 + 6 * 40, true), 6000006)
  const restored = ply(data)
  assert.deepEqual(restored.xyz, engine.points.xyz)
  assert.deepEqual([...restored.intensity], [...engine.points.intensity])
  const mid = await engine.open({ id: 2 })
  assert.equal(mid.totalPoints, 2000000)
  assert.equal(engine.points.xyz[0], 500000)
  assert.equal(engine.points.xyz.at(-3), 749999.875)
})
