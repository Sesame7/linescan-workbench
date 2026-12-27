import { test } from 'node:test'
import assert from 'node:assert/strict'
import { open } from './helpers.mjs'
import { pointPages, ply } from '../app/points.ts'
import { inputPoint, localPoint } from '../app/model.ts'
import { originals } from '../app/ply-output.ts'
import { makeCloud } from '../app/cloud.ts'
import { slice } from '../app/slice.ts'
import { evidence } from '../app/evidence.ts'
import { measured, anchorIndices } from '../app/point-pair.ts'

function large(suffix, total, extra = '') {
  const pcd = suffix === 'pcd'
  const head = pcd
    ? 'FIELDS x y z rgb _\r\nSIZE 8 4 4 4 1\r\nTYPE F F F U U\r\nCOUNT 1 1 1 1 4\r\nPOINTS ' +
      total +
      '\r\nDATA binary\r\n'
    : 'ply\nformat binary_big_endian 1.0\nelement vertex ' +
      total +
      '\nproperty double x\nproperty float y\nproperty float z\nproperty uint rgb\nproperty float padding\n' +
      extra +
      'end_header\n'
  const bytes = new TextEncoder().encode(head)
  const reads = [],
    start = bytes.length,
    stride = 24
  const file = {
    size: start + total * stride,
    arrayBuffer: () => assert.fail('unexpected full-file read'),
    slice(a, b) {
      assert.ok(b - a <= 64 * 1024 * 1024)
      reads.push([a, b])
      return {
        arrayBuffer: async () => {
          if (!a) return bytes.buffer
          const first = (a - start) / stride
          assert.ok(Number.isInteger(first))
          const out = new DataView(new ArrayBuffer(b - a))
          for (let i = 0; i < out.byteLength / stride; i++) {
            const k = i * stride
            out.setFloat64(k, first + i + 0.125, pcd)
            out.setFloat32(k + 8, 11, pcd)
            out.setFloat32(k + 12, i === 0 || i === 3 ? NaN : 20 + i, pcd)
            out.setUint32(k + 16, 0x6677aa, pcd)
          }
          return out.buffer
        },
      }
    },
  }
  return { reads, file, start, stride }
}

for (const ext of ['pcd', 'ply'])
  test(
    'sparse binary ' + ext + ' page preserves file IDs across holes, picks, evidence and exports',
    async () => {
      const first = ext === 'ply' ? 4_300_000_000 : 6_000_000
      const { file, reads, start, stride } = large(ext, first + 7)
      const { engine, index, ds, settings } = await open(
        [{ path: 'probe.' + ext, file }],
        first / 2_000_000,
      )
      assert.equal(index.total, 1)
      assert.equal(index.groups.length, first / 2_000_000 + 1)
      assert.equal(ds.pointOffset, first)
      assert.equal(ds.totalPoints, 5)
      assert.equal(ds.pointRecords, 7)
      assert.equal(ds.dropped, 2)
      const p = engine.points
      assert.deepEqual([...p.sourceIds], [1, 2, 4, 5, 6])
      assert.equal(p.xyz[0], first + 1.125)
      assert.deepEqual([...p.rgb.slice(0, 3)], [102, 119, 170])
      const cloud = await makeCloud(engine, {}, { ...settings, floor: 22 })
      assert.deepEqual([...cloud.sourceIds], [2, 4, 5, 6])
      assert.equal(inputPoint(cloud, 2), first + 5)
      assert.equal(localPoint(p, first + 5), 3)
      assert.throws(() => localPoint(p, first + 3), /实测点/)
      assert.throws(() => localPoint(p, first + 7), /实测点/)
      const ctx = ids => evidence(engine, { settings, scale: {}, focus: { kind: 'cloud', ids } })
      assert.deepEqual((await ctx([first + 6, first + 1])).coordinates, [
        first + 6.125,
        11,
        26,
        first + 1.125,
        11,
        21,
      ])
      await assert.rejects(ctx([first + 3]), /实测点/)
      const pair = await measured(p, 'source')
      assert.deepEqual(anchorIndices(pair, { anchors: [[first + 2], [first + 6]] }, 0), [1, 4])
      const section = await slice(p, {
        normal: 1,
        mesh: false,
        center: 11,
        thickness: 0.5,
        settings,
        exportCSV: true,
      })
      assert.deepEqual(
        [...section.ids],
        [1, 2, 4, 5, 6].map(i => i + first),
      )
      const body = await originals(p).arrayBuffer()
      const k = Buffer.from(body).indexOf('end_header\n') + 11
      const v = new DataView(body, k)
      assert.equal(v.getFloat64(24 + 4 * 35, true), first + 6)
      assert.deepEqual(ply(body).xyz, p.xyz)
      assert.deepEqual(reads, [
        [0, 262144],
        [start + first * stride, file.size],
      ])
    },
  )

test('binary paging refuses edited meshes and truncation and marks vertex-only mesh ranges', async () => {
  const n = 6_000_005
  const mesh = large('ply', n, 'element face 1\nproperty list uchar int vertex_indices\n')
  const [, , , tail] = await pointPages(mesh.file, 'ply')
  const p = await tail.unpack()
  assert.match(p.note, /未加载网格面/)
  assert.equal(p.mesh, undefined)
  const edited = large('ply', n, 'property uchar lsw_edit\n')
  await assert.rejects(pointPages(edited.file, 'ply'), /不能分段/)
  const small = large('pcd', n)
  small.file.size--
  await assert.rejects(pointPages(small.file, 'pcd'), /截断/)
  assert.equal(small.reads.length, 1)
  const huge = large('pcd', 9_000_000_000)
  await assert.rejects(pointPages(huge.file, 'pcd'), /分段过多/)
})
