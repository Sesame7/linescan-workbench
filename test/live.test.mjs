import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, readFile } from 'node:fs/promises'
import { once } from 'node:events'
import { join } from 'node:path'
import { zipSync } from 'fflate'
import { LineStream, RecordText, linesOf, lineSchema } from '../app/line-stream.ts'
import { followFile, pause } from '../app/line-follow.ts'
import { exampleLines } from '../app/line-example.ts'
import { extract } from '../app/extract.ts'
import { sourceAt, rejection } from '../app/model.ts'
import { rejectionAt } from '../app/raster.ts'
import { inspectTiming, defaultTiming } from '../app/timing.ts'
import { makePlan, readPlan } from '../app/plan.ts'
import { open, input } from './helpers.mjs'

const meta = {
  schema: lineSchema,
  first: 100,
  columns: 3,
  image: 8,
  height: true,
  x: true,
  timestamp_us: true,
  encoder: true,
}
const now = 1234567890000
const items = Array.from({ length: 14 }, (_, k) => ({
  seq: 100 + k,
  image: [k + 1, k + 2, k + 3],
  height: [k - 4, null, k + 0.01],
  x: [-1, 0, 1],
  timestamp_us: now + k * 100,
  encoder: k * 2,
}))
const packet = (rows = items, h = meta, end = 113) =>
  [h, ...rows, { end }].map(x => JSON.stringify(x)).join('\r\n')
const filename = 'camera.lsw.jsonl'
const timing = engine =>
  inspectTiming(engine, {
    spec: { ...defaultTiming(), native: 'us', scale: engine.active.embedded?.encoder ? 0.005 : null },
    bytes: 1e6,
  })
const parse = async text => {
  const s = new LineStream()
  for await (const line of linesOf(new Blob([text]))) s.accept(line)
  return s.finish()
}
test('UTF-8, CRLF, arbitrary chunk boundaries and final record without newline', async () => {
  const body = new TextEncoder().encode('\uFEFF' + packet())
  for (const stride of [1, 3, 199, 50000]) {
    const parser = new LineStream(),
      reader = new RecordText()
    for (let i = 0; i < body.length; i += stride)
      for (const record of reader.push(body.slice(i, i + stride), i + stride >= body.length))
        parser.accept(record)
    const out = parser.finish()
    assert.equal(out.received, 14)
    assert.equal(out.validFraction, 2 / 3)
    assert.equal(out.frequency, 10000)
    assert.equal(out.missing, 0)
  }
  const file = input(filename, packet())
  const { engine, ds, settings } = await open([file])
  assert.equal(ds.usedFiles, 1)
  assert.equal(ds.paired, true)
  const a = await engine.section(0, 'height', settings)
  assert.deepEqual([...a.valid], [1, 0, 1])
  assert.equal(a.x[0], -1)
  assert.equal((await timing(engine)).uniform, true)
  assert.equal((await timing(engine)).speed, 100)
  const plan = makePlan(ds, settings, {}, { kind: 'timing', spec: { ...defaultTiming(), native: 'us' } })
  assert.deepEqual(readPlan(JSON.stringify(plan), ds), plan)
  assert.throws(
    () => readPlan(JSON.stringify(plan), { ...ds, embedded: { ...ds.embedded, us: undefined } }),
    /单位/,
  )
})
test('missing rows at both ends and inside stay absent, unlike a missing laser return', async () => {
  const rows = items.filter(({ seq }) => seq !== 108 && seq > 100 && seq < 113)
  const { engine, ds, settings } = await open([input(filename, packet(rows))])
  assert.deepEqual(ds.recording, { first: 100, end: 113, missing: 3 })
  assert.equal(ds.rows, 14)
  assert.deepEqual(sourceAt(ds, 8), { frame: 1, row: 8 })
  const z = await engine.layer(1, 'height')
  const x = await engine.layer(1, 'x')
  assert.equal(rejectionAt(z, x, 24, settings, ds), rejection.absent)
  assert.equal(rejectionAt(z, x, 4, settings, ds), rejection.invalid)
  assert.equal((await engine.section(8, 'image', settings)).valid[0], 0)
  const result = await timing(engine)
  assert.equal(result.missing, 3)
  assert.equal(result.uniform, false)
  assert.equal(result.bad, 0)
  assert.match(await result.csv.text(), /sensor_seq,timestamp_us,from_start_us,delta_us/)
  const native = await extract(engine, {
    settings,
    scale: {},
    box: { left: 0, right: 3, top: 3, bottom: 14 },
  })
  const next = await open([input('clip.npz', native)])
  const t = await timing(next.engine)
  assert.equal(t.missing, 2)
  assert.equal(t.axis, 'µs')
  assert.equal(t.speed, 100)
  assert.equal(t.issues[0].start, 5)
  const ref = await next.engine.probe({ line: 9, col: 0 }, next.settings)
  assert.deepEqual(ref.sensor, { counter: 112, clock: now + 1200, encoder: 24 })
})
test('single-channel capture, nested ZIP, metadata and offsets retain their original clocks', async () => {
  for (const channel of ['image', 'height']) {
    const h = {
      schema: lineSchema,
      first: 100,
      columns: 3,
      [channel]: channel === 'image' ? 16 : true,
      timestamp_us: true,
    }
    const rows = items.map(r => ({ seq: r.seq, [channel]: r[channel], timestamp_us: r.timestamp_us }))
    const zip = zipSync({ ['capture/' + filename]: new TextEncoder().encode(packet(rows, h) + '\r\n') })
    const { ds, engine, settings } = await open([input('set.zip', zip)])
    assert.equal(ds.kind, channel)
    assert.equal(ds.canReinterpret, false)
    assert.equal(ds.embedded.us, true)
    assert.equal((await timing(engine)).interval, 100)
    const clip = await extract(engine, {
      settings,
      scale: {},
      box: { left: 0, right: 3, top: 2, bottom: 13 },
    })
    assert.equal((await timing((await open([input('camera.npz', clip)])).engine)).interval, 100)
  }
  const { engine, settings } = await open([input(filename, packet())])
  const shifted = { ...settings, offset: 1 }
  const { sensor, value } = await engine.probe({ line: 7, col: 0 }, shifted)
  assert.equal(sensor.counter, 107)
  assert.equal(value, 4)
})
test('reject malformed, out-of-order, extra, oversized or incomplete records before analysis', async () => {
  const row = items[0]
  for (const [msg, body] of [
    [/列数/, packet([{ ...row, x: [] }])],
    [/灰度值/, packet([{ ...row, image: [0, 1, 256] }])],
    [/时间戳/, packet([{ ...row, timestamp_us: 0.3 }])],
    [/编码器/, packet([{ ...row, encoder: '0' }])],
    [/未定义/, packet([{ ...row, x_other: [1] }])],
    [/重复/, packet([row, row])],
    [/倒序/, packet([items[1], row])],
    [/没有数据/, packet([])],
    [/结束序号/, packet(items, meta, 108)],
    [/跨度/, packet([row], meta, 900000)],
    [
      /通道采样/,
      packet([{ ...row, image: null, x: null, height: null }], { ...meta, columns: 32000 }, 1000),
    ],
    [/结束标记/, packet() + '\n{}'],
    [/未结束/, packet().split('\n').slice(0, -1).join('\n')],
    [/X 需要/, packet([row], { ...meta, height: undefined })],
    [/JSON/, packet().replace('"seq"', 'seq')],
    [/位数/, packet(items, { ...meta, image: 32 })],
  ])
    await assert.rejects(parse(body), msg)
  await assert.rejects(open([input(filename, packet([row, row]))]), /重复/)
})
test('demo timings match the known pause, gap, stalled encoder and recovery', async () => {
  const f = await exampleLines()
  const { engine } = await open([input(filename, f)])
  const t = await timing(engine)
  assert.equal(t.records, 765)
  assert.equal(t.missing, 3)
  assert.equal(t.interval, 5000)
  assert.equal(t.pulses, 4)
  assert.deepEqual(
    t.issues.map(r => [r.start, r.end]),
    [
      [256, 256],
      [380, 382],
      [550, 550],
      [551, 551],
    ],
  )
})
test('follow a separate recorder process as it writes a local file, including split packets', async () => {
  await mkdir('work', { recursive: true })
  const dir = join(await mkdtemp('work/recording-'), 'take')
  const writer = spawn(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      "import {record} from './scripts/record.mjs'; await record({out:process.argv[1]})",
      dir,
    ],
    { windowsHide: true },
  )
  const exited = once(writer, 'exit')
  const path = join(dir, 'capture.lsw.jsonl')
  const logs = []
  const h = {
    async getFile() {
      const a = await readFile(path).catch(e => {
        if (e.code === 'ENOENT') return ''
        throw e
      })
      return new File([a], filename)
    },
  }
  const follow = followFile(
    h,
    AbortSignal.timeout(10000),
    new LineStream(),
    r => logs.push(r.seq),
    () => {},
    10,
  )
  const text = packet()
  writer.stdin.write(text.slice(0, 538))
  const until = Date.now() + 5000
  while (!logs.length && Date.now() < until) await pause(10)
  const before = logs.length
  writer.stdin.end(text.slice(538))
  assert.equal((await exited)[0], 0)
  const result = await follow
  assert.ok(before > 0 && before < items.length)
  assert.deepEqual(
    logs,
    items.map(x => x.seq),
  )
  assert.equal((await parse(await result.text())).received, 14)
  assert.equal(JSON.parse(await readFile(join(dir, 'capture-summary.json'), 'utf8')).received, 14)
})
test('local follower stops cleanly on abort, truncation or an earlier mid-file rewrite', async () => {
  const text = packet() + '\n'
  const start = text.slice(0, -300)
  const use = (files, signal = AbortSignal.timeout(2000)) => {
    let k = 0
    return followFile(
      { getFile: async () => new File([files[Math.min(k++, files.length - 1)]], filename) },
      signal,
      new LineStream(),
      () => {},
      () => {},
      1,
    )
  }
  await assert.rejects(use([start, '']), /截短/)
  await assert.rejects(use([start, text.replace('"first":100', '"first":101')]), /改写/)
  assert.equal((await use([text.trimEnd()])).size, text.trimEnd().length)
  const abort = new AbortController()
  const pending = use([start], abort.signal)
  abort.abort()
  await assert.rejects(pending, { name: 'AbortError' })
})
