import { test } from 'node:test'
import assert from 'node:assert/strict'
import { crc32 as nativeCRC } from 'node:zlib'
import { zipSync } from 'fflate'
import { crc32, zipIndex } from '../app/zip.ts'
import { pgm } from './helpers.mjs'

test('ZIP CRC matches zlib for all tail lengths, offsets, and unsigned checksums', () => {
  const data = Uint8Array.from({ length: 1048580 }, (_, k) => Math.imul(19900393, k) ^ (k >>> 5))
  for (const m of [0, 31, 1000, 65535, 1048560]) {
    for (let i = 0; i < 12; i++) {
      const a = data.subarray(3, m + 3 + i)
      assert.equal(crc32(a), nativeCRC(a))
    }
  }
})
test('native and fallback ZIP decompression agree and reject corruption, wrong output lengths, encryption and truncation', async () => {
  const field = pgm(700, 600, (x, y) => (x + y) ^ ((x * y) >> 4))
  const a = zipSync({ 'scan.pgm': field })
  const dir = a.byteLength - 22 - 46 - 8
  const e = await zipIndex(new Blob([a]))
  assert.deepEqual(new Uint8Array(await e[0].read()), field)
  const native = globalThis.DecompressionStream
  try {
    globalThis.DecompressionStream = undefined
    assert.deepEqual(new Uint8Array(await e[0].read()), field)
  } finally {
    globalThis.DecompressionStream = native
  }
  for (const alter of [
    b => (b[dir + 16] ^= 1),
    b => new DataView(b.buffer).setUint32(dir + 24, field.length - 2, true),
    b => new DataView(b.buffer).setUint32(dir + 24, field.length + 2, true),
    b => new DataView(b.buffer).setUint32(dir + 20, a.byteLength / 2, true),
    b => (b[dir + 8] |= 1),
    b => (b[6] |= 1),
    b => (b[Math.floor(a.length * 0.3)] ^= 1),
  ]) {
    const b = a.slice()
    alter(b)
    const [f] = await zipIndex(new Blob([b]))
    await assert.rejects(f.read(), /校验|解密/)
  }
})

// An archive with its first member beyond 4 GiB. Serve the short suffix
// and the preceding zeros on demand so this test never reserves 4 GiB.
function archive64(offsetOnly = false) {
  const base = 2 ** 32 + 9876
  const data = pgm(3, 2)
  const name = 'raw.pgm'
  const original = zipSync({ [name]: data }, { level: 0 })
  const view = new DataView(original.buffer)
  const start = view.getUint32(original.length - 6, true)
  const central = original.subarray(start, -22)
  const extra = offsetOnly ? 12 : 28
  const added = extra + 76
  const bytes = new Uint8Array(original.length + added)
  bytes.set(original.subarray(0, start))
  bytes.set(central, start)
  const d = new DataView(bytes.buffer)
  const w = (i, n) => d.setUint16(i, n, true)
  const u = (i, n) => d.setUint32(i, n, true)
  const wide = (i, n) => d.setBigUint64(i, BigInt(n), true)
  if (!offsetOnly) {
    u(start + 20, 0xffffffff)
    u(start + 24, 0xffffffff)
  }
  w(start + 30, extra)
  u(start + 42, 0xffffffff)
  const pos = start + central.length
  w(pos, 1)
  w(pos + 2, extra - 4)
  if (!offsetOnly) {
    wide(pos + 4, data.length)
    wide(pos + 12, data.length)
  }
  wide(pos + extra - 8, base)
  const end = pos + extra
  u(end, 0x06064b50)
  wide(end + 4, 44)
  w(end + 12, 45)
  w(end + 14, 45)
  wide(end + 24, 1)
  wide(end + 32, 1)
  wide(end + 40, central.length + extra)
  wide(end + 48, base + start)
  u(end + 56, 0x07064b50)
  wide(end + 64, base + end)
  u(end + 72, 1)
  u(end + 76, 0x06054b50)
  w(end + 84, 65535)
  w(end + 86, 65535)
  u(end + 88, 0xffffffff)
  u(end + 92, 0xffffffff)
  const requests = []
  const file = {
    size: base + bytes.length,
    slice(a, b) {
      assert.ok(a >= 0 && b <= base + bytes.length && b >= a && b - a <= 65557)
      requests.push([a, b])
      const out = new Uint8Array(b - a)
      out.set(bytes.subarray(Math.max(0, a - base), b - base), Math.max(0, base - a))
      return new Blob([out])
    },
  }
  return { file, bytes, requests, start, end, pos, data }
}
test('ZIP64 with a full extra record or just a wide local header offset stays lazy', async () => {
  for (const short of [false, true]) {
    const { file, requests, data } = archive64(short)
    const members = await zipIndex(file)
    assert.equal(members[0].path, 'raw.pgm')
    const n = requests.length
    assert.deepEqual(new Uint8Array(await members[0].read()), data)
    assert.equal(requests.length, n + 2)
  }
})
test('ZIP64 refuses split disks, conflicting counts, unsafe offsets and truncated extras', async () => {
  for (const alter of [
    a => a.bytes[a.end + 72]++,
    a => a.bytes[a.end + 16]++,
    a => a.bytes[a.end + 24]++,
    a => (a.bytes[a.end + 64 + 7] = 128),
    a => (a.bytes[a.pos + 2] = 8),
    a => (a.bytes[a.pos] = 5),
    a => a.bytes[a.end + 4]--,
    a => (a.bytes[a.end + 48 + 6] = 1),
  ]) {
    const a = archive64()
    alter(a)
    await assert.rejects(zipIndex(a.file))
  }
})
