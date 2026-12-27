/** Optional integration test. Reads the actual LR files, without changing any recordings. */
import assert from 'node:assert/strict'
import { openAsBlob, existsSync, globSync, readFileSync } from 'node:fs'
import { Engine } from '../app/data.ts'
import { lineCount } from '../app/model.ts'
import { alignChannels, defaultAlignment } from '../app/alignment.ts'
import { getRegion, findPeaks, BANDS, grille } from '../app/analysis.ts'
import { makeCloud } from '../app/cloud.ts'
import { extract } from '../app/extract.ts'
import { makeMesh, defaultMesh } from '../app/mesh.ts'
import { processPoints, defaults } from '../app/processing.ts'
import { cloudAxes } from '../app/scale.ts'
import { membership } from '../app/trace.ts'
import { inspectScan, position } from '../app/inspection.ts'
import { summarize } from '../app/report.ts'
import { sweep } from '../app/sweep.ts'
import { contourReference } from '../app/contour-reference.ts'
import { grade } from '../app/series.ts'
import { readPlan } from '../app/plan.ts'
import { grilleSuite } from '../app/grille-suite.ts'
import { inspectTiming, defaultTiming } from '../app/timing.ts'
import { runGroup } from '../app/batch.ts'
import { signatures, ranges, files, alignment } from '../scripts/manifest.mjs'
import { inventory } from '../app/inventory.ts'

function create() {
  return new Engine(signatures, alignment, ranges)
}
async function source(path) {
  return { path: path.replaceAll('\\', '/'), file: await openAsBlob(path) }
}
async function load(paths) {
  const engine = create()
  const ix = await engine.index(await Promise.all(paths.map(source)))
  assert.deepEqual(
    ix.groups.map(g => g.files),
    [305, 303],
  )
  assert.equal(ix.total, 608)
  return engine
}
function close(a, b, tolerance = 1e-6) {
  assert.ok(Math.abs(a - b) < tolerance, `${a} != ${b}`)
}
async function correlate(e, start) {
  // Non-overlapping 5 x 5 blocks. The unregistered edges outside the common field are omitted.
  let x = 0,
    y = 0,
    x2 = 0,
    y2 = 0,
    xy = 0,
    n = 0
  for (let f = start; f < start + 15; f++) {
    const a = await e.layer(f, 'image'),
      b = await e.registered(f)
    for (let row = 0; row < 950; row += 5)
      for (let col = 0; col < 3300; col += 5) {
        let u = 0,
          v = 0,
          common = true
        for (let i = 0; i < 5; i++)
          for (let j = 0; j < 5; j++) {
            const k = (row + i) * 4096 + col + j
            if (b.data[k] === b.invalid) common = false
            u += a.data[k]
            v += b.data[k]
          }
        if (common) {
          x += u
          y += v
          x2 += u * u
          y2 += v * v
          xy += u * v
          n++
        }
      }
  }
  assert.ok(n > 1_700_000)
  return (n * xy - x * y) / Math.sqrt((n * x2 - x * x) * (n * y2 - y * y))
}
async function checkCloud(e) {
  const ds = e.active
  const top = (40 - ds.first) * ds.rows
  const area = { left: 0, right: 3600, top, bottom: top + 15 * ds.rows }
  const c = await makeCloud(e, area, ds.defaults)
  assert.ok(c.sampled > 300000 && c.sampled <= 1100000)
  for (const ratio of [0.03, 0.5, 0.95]) {
    const i = Math.floor(ratio * c.sampled),
      line = c.origin[i * 2 + 1],
      col = c.origin[i * 2]
    const p = await e.probe({ line, col }, ds.defaults)
    assert.ok(p.valid)
    assert.equal(c.xyz[i * 3], p.x)
    assert.equal(c.xyz[i * 3 + 1], p.line * ds.defaults.pitch)
    assert.equal(c.xyz[i * 3 + 2], p.value)
    assert.equal(c.texture.samples[i], p.image[0])
  }
  console.log(c.sampled, 'sampled points in OUT 40–54, point-to-source round trip OK')
  const r = await processPoints({
    xyz: c.xyz,
    grid: { area, step: c.step, origin: c.origin },
    axes: cloudAxes(ds, ds.defaults, {}),
    params: defaults(true, ds.paired),
  })
  assert.equal(r.axes.unit, '相对单位')
  assert.equal(r.settings.link, 'space')
  assert.ok(r.datum && r.datum.support > 40000 && r.parts.length > 20)
  assert.ok(r.removed > 0 && r.removed < c.sampled * 0.1)
  const part = r.parts[1],
    mask = membership(c, r, part)
  assert.equal(mask.length, part.count * 2)
  for (let i = 0; i < mask.length; i += Math.max(1, Math.floor(mask.length / 8)) * 2) {
    const p = await e.probe({ line: mask[i + 1], col: mask[i] }, ds.defaults)
    assert.ok(p.valid)
    assert.equal((p.depthFrame - ds.first) * ds.rows + p.depthRow, mask[i + 1] + 795)
  }
  console.log(
    'OUT 40–54 processed',
    r.parts.length,
    'regions. Selected membership traced to true LR coordinates.',
  )
}
async function tail(e) {
  const ds = await e.open({ id: 0 })
  const at = { line: lineCount(ds) - 1, col: 2018 }
  const p = await e.probe(at, ds.defaults)
  assert.deepEqual([p.frame, p.row, p.depthFrame, p.depthRow], [132, 949, 133, 794])
  assert.equal(p.value, (await e.layer(133, 'height')).data[794 * 4096 + at.col])
  assert.equal(p.x, (await e.layer(133, 'x')).data[794 * 4096 + at.col])
  return p
}
const paths = files.map(row => 'data/' + row[6])
assert.ok(paths.every(existsSync), 'Restore the LR recordings first with python tools/restore.py')
const e = await load(paths)
{
  const { counts, csv } = await inventory(e, { verify: true })
  assert.deepEqual(counts, { indexed: 0, read: 608, check: 0, missing: 0, skipped: 0, failed: 0 })
  const items = (await csv.text()).trim().split(/\r?\n/).slice(1)
  assert.equal(items.filter(r => r.endsWith(',depth_tail')).length, 2)
  assert.equal(
    items.reduce((n, line) => n + Number(line.split(',')[10]), 0),
    7107922432,
  )
  console.log('Both passes decoded all 608 source files including the calibrated depth tail')
}
const last = await tail(e)
await checkCloud(e)
{
  const box = { top: 7350, bottom: 7820, left: 633, right: 1420 }
  const settings = e.active.defaults
  const output = await extract(e, { box, settings, scale: {} })
  const check = new Engine()
  await check.index([{ path: '20240301.npz', file: new File([output], 'window.npz') }])
  const ds = await check.open({ id: 0 })
  assert.equal(ds.cut.lag, 795)
  assert.equal(ds.defaults.offset, 0)
  assert.ok(ds.defaults.height.low > 0)
  for (let i = 0; i < ds.rows; i++) {
    for (const channel of ['image', 'height']) {
      const raw = await e.section(box.top + i, channel, settings)
      const cut = await check.section(i, channel, ds.defaults)
      for (const key of ['values', 'valid', 'x'])
        if (raw[key]) assert.deepEqual(cut[key], raw[key].subarray(box.left, box.right))
    }
  }
  const a = await makeMesh(e, box, settings, defaultMesh())
  const b = await makeMesh(
    check,
    { left: 0, right: ds.cols, top: 0, bottom: ds.rows },
    ds.defaults,
    defaultMesh(),
  )
  assert.equal(a.sampled, 175309)
  assert.ok(a.mesh.faces.length / 3 > 330000)
  assert.deepEqual(a.mesh.faces, b.mesh.faces)
  console.log(
    'Native cut and interleaved LR mesh',
    a.sampled,
    'points',
    a.mesh.faces.length / 3,
    'triangles OK',
  )
}
const oracle = existsSync('outputs/grille.csv')
  ? readFileSync('outputs/grille.csv', 'utf8')
      .trim()
      .split(/\r?\n/)
      .slice(1)
      .map(row => row.split(','))
  : undefined
let rows = 0,
  weak = 0
for (let id = 0; id < 2; id++) {
  const ds = await e.open({ id })
  assert.equal(lineCount(ds), 95950)
  assert.equal(ds.presets, id ? 'in' : 'out')
  const suite = grilleSuite(ds)
  assert.equal(suite.tasks.length, 24)
  const result = await runGroup(e, {
    suite,
    target: { name: ds.name, args: { id } },
    bytes: 32 * 1024 * 1024,
  })
  assert.ok(result.items.every(i => i.status === 'ok' && i.mean === 30 && i.csv))
  console.log(ds.name, '24 grille checks × 30 peaks OK')
  assert.equal(ds.other, id ? 'out' : 'in')
  assert.equal(ds.defaults.offset, id ? 0 : 795)
  const sync = await alignChannels(e, {
    settings: { ...ds.defaults, offset: 0 },
    spec: defaultAlignment(ds),
  })
  assert.equal(sync.estimate, id ? 2 : 795)
  assert.equal(sync.reason, '')
  assert.ok(sync.good >= 6 && sync.spread <= 1)
  console.log(
    ds.name,
    'blind channel alignment',
    sync.estimate,
    'accepted windows',
    sync.good,
    'spread',
    sync.spread,
  )
  const planText = readFileSync('docs/plans/out-grille.lsw.json', 'utf8')
  if (id) assert.throws(() => readPlan(planText, ds), /方向/)
  else {
    const p = readPlan(planText, ds)
    const legacy = JSON.parse(planText)
    delete legacy.input.first
    assert.deepEqual(readPlan(JSON.stringify(legacy), ds), p)
    assert.throws(() => readPlan(planText, { ...ds, first: ds.first + 1 }), /起始帧/)
    assert.equal(p.action.rule.metric, 'mean')
    assert.equal(p.action.rule.high, null)
    assert.equal(p.action.rule.low, null)
    assert.equal(p.settings.offset, 795)
    assert.equal(p.action.spec.end - p.action.spec.start, 3630)
  }
  assert.equal(ds.defaults.reverse, !!id)
  const report = await inspectScan(e, ds.defaults)
  assert.deepEqual(report.stripeRows, { image: 95950, height: 95950 })
  assert.deepEqual(report.counts, id ? { soft: 2, low: 1 } : { low: 4 })
  assert.equal(report.omitted, 0)
  const img = summarize(report, 'image'),
    z = summarize(report, 'height')
  assert.equal(img.valid, 4096 * 95950)
  assert.equal(z.received, 4096 * 95950)
  assert.equal(z.valid, id ? 169185697 : 169735659)
  assert.equal(z.kept, id ? 130565153 : 131322265)
  assert.deepEqual(
    position(ds, report, 'height', report.findings[0].start),
    id ? { frame: 52, row: 210 } : { frame: 133, row: 660 },
  )
  console.log(ds.name, 'inspection', report.counts, 'raw returns', z.valid, 'after filter', z.kept)
  const spec = { channel: 'height', tool: 'band', start: 0, end: lineCount(ds), pins: [0, ds.cols - 1] }
  const s = await sweep(e, { spec, settings: ds.defaults, scale: {} })
  const measured = grade(s, { metric: 'mean', low: null, high: null, consecutive: 1, minValid: 0 })
  assert.equal(
    s.coverage.reduce((n, r) => n + Math.round((r * ds.cols) / 100), 0),
    z.kept,
  )
  assert.equal(measured.count, 95950)
  assert.equal(measured.field.unit, '原始单位')
  assert.equal(measured.over, 0)
  for (const line of [0, 154, 155, 949, 950, 20000, 49550, 95949]) {
    const section = await e.section(line, 'height', ds.defaults)
    let n = 0,
      sum = 0
    for (let i = 0; i < section.valid.length; i++)
      if (section.valid[i]) {
        n++
        sum += section.values[i]
      }
    assert.equal(s.coverage[line], (100 * n) / ds.cols)
    if (n) close(measured.values[line], sum / n)
    else assert.ok(Number.isNaN(measured.values[line]))
  }
  console.log(
    ds.name,
    'measured',
    measured.count,
    'raw input lines,',
    measured.valid,
    'nonempty, coverage agrees with inspection',
  )
  for (const side of ['left', 'right'])
    for (const center of BANDS) {
      const box = grille(ds, side, center)
      const region = await getRegion(e, {
        box,
        channel: 'image',
        settings: ds.defaults,
        sampleBand: true,
      })
      if (center === 1420) {
        const entire = await sweep(e, {
          spec: {
            ...spec,
            channel: 'image',
            start: box.top,
            end: box.bottom,
            pins: [box.left, box.right - 1],
          },
          settings: ds.defaults,
          scale: {},
        })
        const full = await getRegion(e, {
          box,
          channel: 'image',
          settings: ds.defaults,
          sampleBand: false,
          byLine: true,
        })
        for (let i = 0; i < full.data.length; i++) {
          close(entire.values[0][i], full.data[full.reversed ? full.data.length - i - 1 : i])
          assert.equal(entire.coverage[i], 100)
        }
        assert.equal(findPeaks(entire.values[0])?.main.length, 30)
      }
      const peaks = findPeaks(region.data)
      assert.equal(peaks?.main.length, 30)
      assert.ok(peaks.pitch >= 117 && peaks.pitch <= 121)
      if (oracle) {
        const target = oracle.find(
          row => row[0] === ds.presets && row[1] === side && Number(row[2]) === center,
        )
        const offset = id ? (side === 'left' ? 2075 : 6190) : side === 'left' ? 2150 : 6230
        assert.deepEqual(
          [peaks.main.length, peaks.weak.length, peaks.pitch, peaks.weak.map(n => n + offset).join(' ')],
          [+target[4], +target[5], +target[6], target[7]],
        )
      }
      weak += peaks.weak.length
      rows++
    }
  for (const start of id ? [60, 130] : [40, 110]) {
    const corr = await correlate(e, start)
    console.log(ds.name, 'frames', start, 'to', start + 14, 'correlation', corr.toFixed(6))
    assert.ok(corr > 0.97)
    const p = await e.probe({ line: (start - ds.first) * 950 + 334, col: 1722 }, ds.defaults, true)
    assert.equal((await e.registered(start)).data[334 * ds.cols + 1722], p.other.value)
  }
}
assert.equal(rows, 48)
assert.equal(weak, 11)
console.log(
  rows,
  'bands,',
  weak,
  'weak edge candidates.',
  oracle
    ? 'All locations and pitches agree with the Python reference.'
    : 'Run python tools/analyze.py for the independent cross-check.',
)
const archiveDir = ['work/release', 'work/downloads'].find(
  dir => globSync(dir + '/lr-*.zip').length === 26,
)
if (archiveDir) {
  const archives = globSync(archiveDir + '/lr-*.zip')
  const zipped = await load(archives)
  assert.deepEqual(await tail(zipped), last)
  console.log('26 LR ZIPs match the loose file index and the OUT tail probe')
}
// Mirror the picker's relative input path. Absolute filesystem paths are excluded by the inventory.
const external = 'data/external/profiles-csv.zip'
if (existsSync(external)) {
  // Mean width and row of the largest width, computed independently by
  // checking all 595 orientations through pairs in each 35 point profile.
  const expectedZones = [
    [0.5950635864, 38],
    [0.8829781799, 11],
    [0.6846875871, 206],
    [0.612244754, 299],
    [0.4825207436, 201],
    [0.5442504828, 234],
    [0.6463200819, 113],
    [0.6712486784, 81],
    [0.5979061411, 477],
    [0.6012591869, 71],
    [0.7831840486, 163],
    [0.7743345324, 108],
    [0.8116436314, 49],
    [0.8395081364, 79],
  ]
  const engine = create(),
    ix = await engine.index([await source(external)])
  let profiles = 0,
    singles = 0,
    nan = 0,
    min = Infinity
  for (const g of ix.groups) {
    const d = await engine.open({ id: g.id })
    if (d.kind === 'profile') {
      singles++
      continue
    }
    assert.equal(d.format, 'Profile CSV')
    assert.ok(d.embedded?.clock && d.embedded.counter)
    const ts = await inspectTiming(engine, { spec: { ...defaultTiming(), native: true }, bytes: 0 })
    assert.deepEqual([ts.axis, ts.interval, ts.bad, ts.speed, ts.idle], ['刻度', 4025, 0, null, true])
    profiles += d.rows
    const spec = { channel: 'height', tool: 'profileLine', pins: [620, 654], start: 0, end: d.rows }
    const s = await sweep(engine, { spec, settings: d.defaults, scale: {} })
    const z = grade(s, { metric: 'zone', low: null, high: null, minValid: 80, consecutive: 1 })
    const [expected, widthAt] = expectedZones[g.id]
    assert.equal(z.valid, d.rows)
    assert.ok(Math.abs(z.mean - expected) < 1e-9)
    assert.equal(z.maximumAt, widthAt)
    // NumPy nanmedian per column, then center each line by its median.
    const ref = await contourReference(engine, {
      settings: d.defaults,
      box: { left: 560, right: 715, top: 0, bottom: d.rows },
    })
    const shape = await sweep(engine, {
      settings: d.defaults,
      scale: {},
      spec: { ...spec, pins: [560, 714], tool: 'contour', contour: { ...ref, center: true } },
    })
    assert.ok(!shape.failure.some(Boolean))
    if (d.rows === 803) {
      assert.ok(Math.abs(shape.values[0][364] - 109.17) < 1e-9)
      assert.equal(shape.extremeCols.high[364], 570)
    }
    const height = await engine.layer(d.first, 'height')
    for (const z of height.data)
      if (Number.isFinite(z)) min = Math.min(min, z)
      else nan++
  }
  console.log('Billet profiles', profiles, 'single sections', singles, 'empty', nan, 'min Z', min)
  assert.equal(profiles, 6383)
  assert.equal(singles, 14)
  assert.equal(nan, 4056953)
  close(min, -250.002)
}
