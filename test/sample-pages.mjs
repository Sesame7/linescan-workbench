// Optional end-to-end paging check with the railroad LAZ. Only temporary files
// in the workspace are used. Run after downloading the sample described in docs/viewer.md.
import assert from 'node:assert/strict'
import { openAsBlob } from 'node:fs'
import { mkdtemp, mkdir, open, unlink, rmdir } from 'node:fs/promises'
import { join } from 'node:path'
import { Engine } from '../app/data.ts'
const e = new Engine()
const file = await openAsBlob(process.argv[2] ?? 'data/external/RAILDATA.laz')
const index = await e.index([{ file, path: 'rail.laz' }])
const total = 12_137_519
const headers = {
  pcd:
    'FIELDS x y z\nSIZE 8 8 8\nTYPE F F F\nCOUNT 1 1 1\nWIDTH ' +
    total +
    '\nHEIGHT 1\nPOINTS ' +
    total +
    '\nDATA binary\n',
  ply:
    'ply\nformat binary_little_endian 1.0\nelement vertex ' +
    total +
    '\nproperty double x\nproperty double y\nproperty double z\nend_header\n',
}
const bytes = a => Buffer.from(a.buffer, a.byteOffset, a.byteLength)
await mkdir('work', { recursive: true })
const temp = await mkdtemp('work/point-pages-')
const path = ext => join(temp, 'rail.' + ext)
const outs = []
try {
  try {
    for (const [ext, header] of Object.entries(headers)) {
      const out = await open(path(ext), 'wx')
      outs.push(out)
      await out.writeFile(header, 'ascii')
    }
    let n = 0
    for (const g of index.groups) {
      await e.open({ id: g.id })
      const xyz = e.points.xyz.subarray(0, 3 * (total - n))
      for (const out of outs) await out.writeFile(bytes(xyz))
      n += xyz.length / 3
      if (n === total) break
    }
    assert.equal(n, total)
  } finally {
    await Promise.all(outs.map(o => o.close()))
  }
  for (const ext of Object.keys(headers)) {
    const f = await openAsBlob(path(ext))
    let read = 0,
      largest = 0,
      points = 0,
      raw = 0,
      offset = 0
    const other = new Engine(),
      source = {
        size: f.size,
        slice(a, b) {
          largest = Math.max(largest, b - a)
          read += b - a
          return f.slice(a, b)
        },
      }
    const pages = await other.index([{ file: source, path: 'rail.' + ext }])
    assert.equal(pages.groups.length, 7)
    await e.open({ id: raw })
    for (const g of pages.groups) {
      const ds = await other.open({ id: g.id })
      assert.equal(ds.pointOffset, points)
      const actual = other.points.xyz
      let i = 0
      while (i < actual.length) {
        const expected = e.points.xyz
        const n = Math.min(actual.length - i, expected.length - offset)
        assert.ok(bytes(actual.subarray(i, i + n)).equals(bytes(expected.subarray(offset, offset + n))))
        offset += n
        i += n
        if (offset === expected.length && points + i / 3 < total) {
          await e.open({ id: ++raw })
          offset = 0
        }
      }
      points += ds.totalPoints
    }
    assert.equal(points, total)
    assert.equal(read, 262144 + total * 24)
    assert.equal(largest, 48000000)
    console.log({ ext, points, size: f.size, largest, read })
  }
} finally {
  for (const ext of Object.keys(headers))
    await unlink(path(ext)).catch(e => {
      if (e.code !== 'ENOENT') throw e
    })
  await rmdir(temp)
}
