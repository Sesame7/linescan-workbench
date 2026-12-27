import test from 'node:test'
import assert from 'node:assert/strict'
import { decode } from 'fast-png'
import { open, input, tiff, pgm } from './helpers.mjs'
import { reportImage } from '../app/report-images.ts'
import { reportFigures } from '../app/report-figures.ts'

test('crops read actual acquisition rows, height offsets, holes and filters even when reversed', async () => {
  const { engine, settings } = await open(
    [7, 8, 9].flatMap(n => [
      input(
        `scan_${n}.pgm`,
        pgm(3, 2, (_, y) => n + y),
      ),
      input(`scan_${n}_R.tif`, tiff({ width: 3, values: [n, n, n, n, n + 2, n] })),
      ...(n === 8 ? [] : [input(`scan_${n}_X.tif`, tiff({ width: 3, values: [0, 1, 2, 0, 1, 2] }))]),
    ]),
  )
  Object.assign(settings, { offset: 1, reverse: true, floor: 8 })
  const row = { status: 'review', line: 0, col: 1 }
  const picture = (r = {}, budget = 1) => reportImage(engine, settings, { ...row, ...r }, budget)
  const {
    images: [gray, z],
  } = await picture()
  assert.deepEqual([gray.channel, gray.frame, gray.row, gray.at, gray.valid], ['image', 7, 0, 7, 18])
  assert.deepEqual([z.channel, z.frame, z.row, z.at, z.valid], ['height', 7, 1, 9, 7])
  assert.deepEqual([...decode(z.png).data.slice(0, 3)], [138, 146, 155])
  assert.equal((await picture({ line: 1 })).images[1].at, undefined)
  assert.equal((await picture({ line: 5 })).images[1].at, undefined)
  assert.equal(await picture({ line: -1 }), 'unavailable')
  assert.equal(await picture({ col: 3 }), 'unavailable')
  assert.equal(await picture({ line: undefined }), 'unavailable')
  assert.equal(await picture({}, 0), 'limit')
  assert.equal(await picture({ status: 'ok' }), undefined)
  const layer = engine.layer.bind(engine)
  engine.layer = async (frame, ch) => {
    if (ch === 'image') throw Error('unreadable')
    return layer(frame, ch)
  }
  const partial = await picture()
  assert.equal(partial.incomplete, true)
  assert.deepEqual(
    partial.images.map(v => v.channel),
    ['height'],
  )
})
test('widely spaced edges show two separate pixel windows on one common scale', async () => {
  const { engine, settings } = await open([
    input(
      'wide.pgm',
      pgm(4096, 4, x => (x >= 4050 ? 230 : x < 200 ? 20 : 123)),
    ),
  ])
  const r = { line: 3, col: 2048, status: 'over', edgeColumns: [25.25, 4070.75] }
  r.photo = await reportImage(engine, settings, r, 1)
  const {
    box,
    second,
    images: [s],
  } = r.photo
  assert.deepEqual([box.left, box.right, second.left, second.right], [0, 128, 3968, 4096])
  assert.deepEqual([s.low, s.high, s.at], [20, 230, undefined])
  const { data, width, height } = decode(s.png)
  assert.deepEqual([width, height, data[0], data.at(-1)], [256, 4, 0, 255])
  const html = reportFigures({
    groups: [{ name: '<bad>', items: [r] }],
    suite: { tasks: [{ name: 'edges' }] },
  })
  assert.match(html, /class="cut"/)
  assert.equal(html.match(/class="pin"/g).length, 2)
  assert.doesNotMatch(html, /<bad>/)
  assert.match(html, /25\.25 \/ 4070\.75/)
})
