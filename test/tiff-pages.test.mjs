import test from 'node:test'
import assert from 'node:assert/strict'
import { zipSync } from 'fflate'
import { Engine } from '../app/data.ts'
import { readWindow } from '../app/window.ts'
import { lineCount, recordAt } from '../app/model.ts'
import { makeCloud } from '../app/cloud.ts'
import { input, open } from './helpers.mjs'
import { stack, largeTiff } from './tiff-fixture.mjs'

test('classic and BigTIFF pages retain page order and floating-point values across endian and Deflate variants', async () => {
  for (const big of [false, true])
    for (const little of [false, true])
      for (const compression of [1, 8]) {
        const bytes = stack({ big, little, compression })
        const { engine: e, ds } = await open([input('capture.tif', bytes)])
        assert.deepEqual(
          [ds.first, ds.last, ds.frames, ds.usedFiles, ds.rows, lineCount(ds), ds.tiffPages],
          [1, 3, 3, 1, 3, 9, 3],
        )
        const w = await readWindow(e, { left: 0, right: 4, top: 2, bottom: 7 }, 'height', ds.defaults, {
          limit: 100,
        })
        assert.equal(w.valid, 20)
        assert.deepEqual([w.data[0], w.data[4], w.data.at(-1)], [19.5, 999.5, 2002.5])
        assert.deepEqual(recordAt(ds, 3), { frame: 2, row: 0 })
        const solo = await e.select({ id: 0, solo: 2 })
        assert.equal(lineCount(solo.active), 3)
        assert.equal((await solo.probe({ col: 1, line: 1 }, solo.active.defaults)).value, 1010.5)
        const gray = await e.select({ id: 0, interpret: 'image' })
        assert.equal((await gray.probe({ col: 1, line: 5 }, gray.active.defaults)).image[0], 1020.5)
      }
})
test('paired stacks in ZIP, predictor reset, offsets, signed samples and cross-page X', async () => {
  const data = zipSync({
    'wheel_1_gray.tif': stack({ kind: 1, bits: 8, sample: (i, x, y) => i * 50 + x + y }),
    'wheel_1_R.tiff': stack({
      kind: 2,
      bits: 16,
      sample: (i, x, y) => i * 200 - y * 5 + x - 93,
      predict: true,
      little: false,
      compression: 8,
    }),
    'wheel_1_X.tiff': stack({ big: true, kind: 3, bits: 64, sample: (i, x) => x * 0.01 + i * 0.25 }),
  })
  const { engine: e, ds } = await open([input('pages.zip', data)])
  assert.ok(ds.paired && ds.defaults.height && ds.defaults.image)
  assert.equal(ds.frames, 3)
  assert.equal(ds.usedFiles, 3)
  const cfg = { ...ds.defaults, offset: 1 }
  const p = await e.probe({ line: 2, col: 3 }, cfg)
  assert.deepEqual([p.value, p.x, p.image[0], p.depthFrame, p.depthRow], [110, 0.28, 5, 2, 0])
  const a = await e.probe({ line: 0, col: 2 }, cfg)
  assert.equal(a.value, -96)
  assert.equal((await e.probe({ line: 8, col: 2 }, cfg)).valid, false)
  await assert.rejects(
    () => open([input('p_R.tif', stack({ pages: 3 })), input('p_X.tif', stack({ pages: 2 }))]),
    /页数/,
  )
})
test('large BigTIFF uses 64-bit offsets with bounded I/O. A short last part and lag do not repeat rows', async () => {
  const cols = 2048,
    rows = 4098
  const { file, reads } = largeTiff('sample.tif', rows, cols)
  const { engine: e, ds } = await open([file])
  assert.equal(ds.frames, 1)
  assert.equal(ds.streamLines, rows)
  assert.deepEqual(recordAt(ds, 4097), { frame: 1, row: 4097 })
  assert.equal((await e.layer(2, 'height')).height, 2)
  const sample = (x, y) => (y * cols + x) % 65521
  const last = await e.probe({ line: 4097, col: 2 }, ds.defaults)
  assert.deepEqual([last.frame, last.row, last.value], [1, 4097, sample(2, 4097)])
  assert.ok(reads.length <= 4 && reads.every(([a, b]) => b - a <= 16 * 1024 * 1024))
  assert.ok(reads.some(([a]) => a > 2 ** 32))
  const box = { left: 0, right: 2, top: 4094, bottom: 4098 }
  const cfg = { ...ds.defaults, offset: 2 }
  const w = await readWindow(e, box, 'height', cfg, { limit: 10 })
  assert.deepEqual([w.missingLines, w.valid, w.data[3]], [2, 4, sample(1, 4097)])
  assert.equal((await e.probe({ line: 4096, col: 1 }, cfg)).valid, false)
  await assert.rejects(() => e.section(4097, 'height', cfg), /没有可用/)
  const cloud = await makeCloud(e, box, cfg)
  assert.equal(cloud.xyz.length, 12)
  assert.deepEqual([...cloud.xyz.slice(-3)], [1, 4095, sample(1, 4097)])
})
test('PackBits and byte-aligned 12 bit TIFF rows are decoded without 8-bit quantisation', async () => {
  const settings = { pages: 1, kind: 1, height: 1 }
  const a = await open([
    input(
      'a.tif',
      stack({ ...settings, compression: 32773, bits: 8, entries: [Uint8Array.of(255, 4, 1, 8, 9)] }),
    ),
  ])
  assert.deepEqual([...(await a.engine.layer(1, 'image')).data], [4, 4, 8, 9])
  const b = await open([
    input(
      'b.tif',
      stack({ ...settings, bits: 12, width: 3, entries: [Uint8Array.of(0xab, 0xc1, 0x23, 0xff, 0xf0)] }),
    ),
  ])
  assert.deepEqual([...(await b.engine.layer(1, 'height')).data], [2748, 291, 4095])
})
test('invalid continuations, cycles, geometry changes and corrupt strips fail explicitly', async () => {
  const e = new Engine()
  const testBad = async (bytes, pattern) => {
    await e.index([input('bad.tif', bytes)])
    await assert.rejects(() => e.open({ id: 0 }), pattern)
  }
  await testBad(stack({ repeat: true }), /循环/)
  await testBad(stack({ big: true }).slice(0, -1), /条带/)
  const changed = stack()
  new DataView(changed.buffer).setUint32(8 + 150 + 2 + 8, 3, true)
  await testBad(changed, /尺寸/)
  const bad = stack({ pages: 1, compression: 8 })
  bad[bad.length - 1] ^= 1
  await testBad(bad, /校验/)
  const huge = stack({ big: true })
  new DataView(huge.buffer).setBigUint64(8, 2n ** 56n, true)
  await testBad(huge, /数值/)
})

test('numbered page stacks stay separate while one-page captures remain sequential', async () => {
  const e = new Engine()
  const { groups } = await e.index(
    [1, 2].flatMap(i => [
      input('stack_' + i + '.tif', stack()),
      input('frame_' + i + '.tif', stack({ pages: 1 })),
    ]),
  )
  assert.equal(groups.length, 3)
  assert.equal(groups[0].frames, 2)
  assert.equal((await e.open({ id: 2 })).frames, 3)
})
