import test from 'node:test'
import assert from 'node:assert/strict'
import { unzipSync } from 'fflate'
import { input, open, npy, pgm, tiff } from './helpers.mjs'
import { coordinateTIFF } from '../scripts/map-sample.mjs'
import { flangeSet, flangeSuite } from '../scripts/maps.mjs'
import { reference, inspectMasks } from '../app/masks.ts'
import { makeCloud } from '../app/cloud.ts'
import { execute, targetsFor } from '../app/suite.ts'
import { runGroup } from '../app/batch.ts'
import { stack } from './tiff-fixture.mjs'
import { groupFiles } from '../app/catalog.ts'
import { groupLabel } from '../app/model.ts'
const data = [10, 2, 4, 11, 3, 8, 12, 4, 5, 13, 5, -1]
const xyz = coordinateTIFF(2, 2, data)
const rgb = npy('<f4', [2, 2, 3], Float32Array.of(2, 3, 0, 6, 7, 9, 200, 210, 220, 255, 255, 255))
const gt = pgm(2, 2, x => x * 255)
const box = { left: 0, right: 2, top: 0, bottom: 2 }

test('organized XYZ + RGB + ground truth stays independent by sample and folder, including a target with no texture', async () => {
  const files = ['a', 'b'].flatMap(dir => [
    input(dir + '/xyz/000.tif', xyz),
    input(dir + '/rgb/000.npy', rgb),
    input(dir + '/gt/000.pgm', gt),
    input(dir + '/xyz/001.npy', npy('<f4', [2, 2, 3], Float32Array.from(data))),
    input(dir + '/gt/001.pgm', gt),
  ])
  const { engine, ds, index } = await open(files, 0, 'map0')
  assert.deepEqual(
    index.groups.map(g => [groupLabel(g), g.frames, g.files]),
    [
      ['a · 000', 1, 3],
      ['a · 001', 1, 2],
      ['b · 000', 1, 3],
      ['b · 001', 1, 2],
    ],
  )
  assert.equal(ds.coordinates, 'map0')
  assert.equal(ds.defaults.image.rgb, true)
  assert.deepEqual(
    [...(await engine.layer(1, 'image')).data],
    [2, 3, 0, 6, 7, 9, 200, 210, 220, 255, 255, 255],
  )
  const cloud = await makeCloud(engine, box, ds.defaults)
  assert.deepEqual([...cloud.xyz], data)
  assert.deepEqual([...(await reference(engine))], [0, 1, 0, 1])
  const noTexture = await engine.select({ id: 1 })
  assert.equal(noTexture.active.defaults.image, undefined)
  assert.equal(noTexture.active.coordinates, 'map')
  assert.equal(noTexture.annotatedImage, undefined)
  assert.deepEqual([...(await reference(noTexture))], [0, 1, 0, 1])
  const { entries } = await inspectMasks(engine, true)
  assert.ok(entries.every(e => e.pixels === 2 && e.imageHash && !e.issue))
  assert.equal(entries[3].duplicateOf, entries[1].name)
})
test('organized file suffixes, incomplete pairs, duplicates and wrong formats are not silently reinterpreted', async () => {
  const { index, engine } = await open([
    input('ring_01_xyz.tif', xyz),
    input('ring_01_rgb.pgm', gt),
    input('ring_01_mask.pgm', gt),
  ])
  assert.equal(index.groups.length, 1)
  assert.equal(index.groups[0].name, 'ring_01')
  assert.deepEqual([...(await reference(engine))], [0, 1, 0, 1])
  const shape = paths => groupFiles(paths.map((path, key) => ({ key, path, size: 10 })))
  for (const extra of ['001_xyz.npy', '001_RGB.pgm']) {
    const a = shape(['001_xyz.tif', '001_rgb.png', '001_mask.png', extra])
    assert.equal(
      a.some(e => e.slots[0].height?.mapRole || e.annotation),
      false,
    )
    assert.equal(
      a.reduce((n, e) => n + e.info.files, 0),
      4,
    )
  }
  const ambiguous = shape(['xyz/A.tiff', 'rgb/A.png', 'gt/A.png', 'gt/A.bmp'])
  assert.ok(ambiguous.every(x => !x.annotation))
  assert.equal(
    ambiguous.reduce((n, e) => n + e.info.files, 0),
    4,
  )
  await assert.rejects(open([input('xyz/A.tiff', xyz), input('rgb/A.pgm', pgm(3, 3))]), /尺寸/)
  await assert.rejects(open([input('xyz/A.tiff', tiff()), input('rgb/A.pgm', gt)]), /XYZ/)
  await assert.rejects(open([input('xyz/A.tiff', stack({ pages: 2 })), input('rgb/A.pgm', gt)]), /单页/)
  const a = await open([input('xyz/A.tiff', xyz), input('gt/A.pgm', pgm(3, 3))])
  await assert.rejects(reference(a.engine), /尺寸/)
})
test('registered flange finds only the visible depression and sends occlusion to review, regardless of labels', async () => {
  const zip = flangeSet()
  const { ds, engine, index } = await open([input('set.zip', zip)], 1)
  const suite = flangeSuite(ds)
  const check = async ({ ds, index, engine }) => {
    const targets = targetsFor(ds, index, { id: 1 }, 'all', new Set())
    const run = await execute(
      suite,
      targets,
      job => runGroup(engine, job),
      () => {},
      0,
    )
    const items = run.groups.map(g => g.items[0])
    assert.deepEqual(
      items.map(t => t.status),
      ['skip', 'ok', 'over', 'review'],
    )
    return items
  }
  const results = await check({ ds, index, engine })
  assert.deepEqual(results[2].score, {
    hit: 318,
    extra: 0,
    missed: 0,
    clear: 1257,
    unknown: 0,
    unknownTarget: 0,
  })
  assert.equal(results[3].score.unknown, 490)
  assert.equal(results[3].score.unknownTarget, 318)
  const inputs = Object.entries(unzipSync(zip))
    .filter(([path]) => /^(xyz|rgb)\//.test(path))
    .map(([name, bytes]) => input(name, bytes))
  const blind = await check(await open(inputs, 1))
  assert.equal(blind[2].score, undefined)
})
