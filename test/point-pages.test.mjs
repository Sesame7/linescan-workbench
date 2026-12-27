import { test } from 'node:test'
import assert from 'node:assert/strict'
import { open } from './helpers.mjs'
import { pointPages, ply } from '../app/points.ts'
import { textPages } from '../app/point-pages.ts'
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
      '\nproperty double x\nproperty float y\nproperty float z\nproperty uint rgb\nproperty float intensity\n' +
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
            if (!pcd) out.setFloat32(k + 20, i + 9.25, false)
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
      if (ext === 'ply') {
        assert.deepEqual([...p.intensity], [10.25, 11.25, 13.25, 14.25, 15.25])
        assert.deepEqual([...cloud.intensity], [11.25, 13.25, 14.25, 15.25])
      }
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
      assert.equal(v.getFloat64(24 + 4 * (ext === 'ply' ? 43 : 35), true), first + 6)
      if (ext === 'ply') {
        assert.deepEqual(ply(body).intensity, p.intensity)
        const rows = (await section.csv.text()).trim().split('\n')
        assert.equal(rows[0].trim().split(',').at(-1), 'intensity')
        assert.deepEqual(
          rows.slice(1).map(row => Number(row.split(',').at(-1))),
          [...p.intensity],
        )
      }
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

const zeros = new Blob(['0 0 0\n'.repeat(10000)])
test('a split CRLF, comments crossing chunks and a final line without newline do not add a phantom record', async () => {
  const boundary = 4 * 1024 * 1024
  const file = new Blob([
    '1 2 3\n#',
    ' '.repeat(boundary - 8),
    '\r\n',
    ' '.repeat(boundary - 2),
    '// skip\n',
    '\n4 5 6',
  ])
  const dec = (b, n) => ({ total: n, size: b.byteLength })
  const [a] = await textPages(file, { start: 0, tableSkip: 0, declared: 2 }, dec)
  assert.equal(a.total, 2)
  assert.equal((await a.unpack()).size, file.size)
  await assert.rejects(textPages(file, { start: 0, tableSkip: 0, declared: 3 }, dec), /截断/)
})
const sixMillion = Array(600).fill(zeros)
test('ASCII PLY and PCD keep a declared tail with mixed line endings, invalid rows and no final newline', async () => {
  const p =
    'ply\nformat ascii 1.0\nelement vertex 6000003\nproperty float x\nproperty float y\nproperty float z\nelement face 1\nproperty list uchar int vertex_indices\nend_header\n'
  const c = 'FIELDS x y z\nSIZE 4 4 4\nTYPE F F F\nCOUNT 1 1 1\nWIDTH 6000003\nHEIGHT 1\nDATA ascii\n'
  for (const [path, h, tail] of [
    ['p.ply', p, '\n3 0 1 2'],
    ['q.pcd', c, ''],
  ]) {
    const file = new Blob([h, ...sixMillion, '# trimmed\r\n\r\n-4 -2 1\rNaN 0 0\r\n7 8 0', tail])
    const { ds, index, engine } = await open([{ path, file }], 12)
    assert.equal(index.groups.length, 13)
    assert.equal(ds.pointOffset, 6000000)
    assert.equal(ds.dropped, 1)
    assert.deepEqual([...engine.points.xyz], [-4, -2, 1, 7, 8, 0])
    assert.equal(inputPoint(engine.points, 1), 6000002)
  }
})
test('XYZ and counted PTS pages preserve column assignments, missing positions, and RGB', async () => {
  for (const [path, h, end] of [
    [
      'a.xyzrgb',
      '\uFEFF// 测试\r\n% axes\r\nZ Y X G R B\r\n',
      '0 -1 3 18 23 65\r\n0 NaN 7 9 4 2\n# phase\n1 -2 8 6 5 7',
    ],
    [
      'b.pts',
      '# laser\n6000003\r\n',
      '3 -1 0 .3 23 18 65\r\n7 NaN 0 .1 4 9 2\n// phase\n8 -2 1 0 5 6 7',
    ],
  ]) {
    const { index, engine, ds } = await open([{ path, file: new Blob([h, ...sixMillion, end]) }], 12)
    assert.equal(index.groups.length, 13)
    assert.equal(ds.pointRecords, 3)
    assert.deepEqual([...engine.points.xyz], [3, -1, 0, 8, -2, 1])
    assert.deepEqual([...engine.points.rgb], [23, 18, 65, 5, 6, 7])
    if (path.endsWith('.pts')) assert.deepEqual([...engine.points.intensity], [0.3, 0])
    assert.deepEqual([...engine.points.sourceIds], [0, 2])
  }
})
