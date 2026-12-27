import assert from 'node:assert/strict'
import { test } from 'node:test'
import { footprint, corners } from '../app/footprint.ts'
import { Neighborhood, unpaced } from '../app/neighbors.ts'
import { defaults, processPoints } from '../app/processing.ts'
import { partition } from '../app/partition.ts'
import { referencePlane, level } from '../app/datum.ts'
import { Engine } from '../app/data.ts'
import { makeCloud } from '../app/cloud.ts'
import { preview } from '../app/process-view.ts'
import { partsCSV, processedPLY } from '../app/process-output.ts'
import { ply } from '../app/points.ts'
import { Camera } from '../app/camera.ts'

function rng(seed = 42) {
  return () => {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0
    return seed / 4294967296
  }
}
function close(a, b, t = 1e-6) {
  assert.ok(Math.abs(a - b) <= t, `${a} vs ${b} (tolerance ${t})`)
}
function ids(n) {
  return Uint32Array.from({ length: n }, (_, i) => i)
}
function packed(points) {
  return new Float64Array(points.flat())
}
const axes = { x: 1, y: 1, z: 1, unit: 'mm' }

test('a zoomed region stays central through tool changes, rotations and aspect changes', () => {
  const cloud = new Float32Array([-0.5, 0, 0, 0.5, 0, 0, -0.36, 0.02, 0.03])
  const cam = new Camera(cloud)
  const w = 1134,
    h = 810
  const p = cam.project(2, cam.pose(w, h))
  cam.zoomAt(16, w, h, p)
  const fixed = cam.project(2, cam.pose(w, h))
  close(p.x, fixed.x)
  close(p.y, fixed.y)
  cam.pan(w / 2 - p.x, h / 2 - p.y, w, h)
  cam.pivot = [cloud[6], cloud[7], cloud[8]]
  for (const [width, height] of [
    [w, h],
    [1440, 810],
    [375, 240],
    [812, 390],
    [w, h],
  ]) {
    cam.rotate(0.34, 0.2)
    const projected = cam.project(2, cam.pose(width, height))
    close(projected.x, width / 2)
    close(projected.y, height / 2)
    assert.equal(cam.pick(projected, cam.pose(width, height)), 2)
  }
  cam.fit()
  assert.equal(cam.pivot, undefined)
  assert.equal(cam.zoom, 1)
})
test('radius neighbors and connected components match exhaustive search in 2D and 3D including tied coordinates', async () => {
  const rand = rng()
  for (const dim of [2, 3])
    for (let attempt = 0; attempt < 28; attempt++) {
      const n = 4 + Math.floor(rand() * 120)
      const p = Float64Array.from({ length: n * 3 }, () => Math.floor(rand() * 10))
      const radius = 1 + Math.floor(rand() * 5)
      const distance = (i, j) =>
        Math.sqrt([0, 1, 2].slice(0, dim).reduce((s, k) => s + (p[3 * i + k] - p[3 * j + k]) ** 2, 0))
      const tree = await Neighborhood.build(p, dim)
      const kind = Int8Array.from({ length: n }, () => Math.floor(3 * rand()) - 1)
      const labels = new Int32Array(n)
      const group = await Neighborhood.build(p, dim, unpaced, kind)
      const count = await group.components(kind, radius, labels)
      const scan = new Int32Array(n)
      let component = 0
      for (let i = 0; i < n; i++) {
        const neighbors = [...ids(n)].filter(j => i !== j && distance(i, j) <= radius)
        for (const k of [1, 3, 7]) assert.equal(tree.supported(i, radius, k), neighbors.length >= k)
        if (!kind[i] || scan[i]) continue
        scan[i] = ++component
        const queue = [i]
        for (const j of queue)
          for (let h = 0; h < n; h++)
            if (!scan[h] && kind[h] === kind[j] && distance(h, j) <= radius) {
              scan[h] = component
              queue.push(h)
            }
      }
      assert.equal(count, component)
      assert.deepEqual(labels, scan)
    }
})

test('fully overlapping projected stacks remain separate by sign, including duplicate coordinates', async () => {
  const n = 26000
  const points = new Float64Array(3 * n)
  const kind = Int8Array.from({ length: n }, (_, i) => (i % 2 ? -1 : 1))
  const labels = new Int32Array(n)
  for (let i = 0; i < n; i++) points[3 * i + 2] = kind[i]
  const tree = await Neighborhood.build(points, 2, unpaced, kind)
  assert.equal(await tree.components(kind, 1, labels), 2)
  assert.ok(labels.every((x, i) => x === 1 + (i % 2)))
})
test('rotating calipers agree with brute force over all point pairs and enclose every sample', () => {
  const rand = rng(790)
  for (let t = 0; t < 140; t++) {
    let n = 2 + Math.floor(19 * rand())
    const p = Float64Array.from({ length: n * 3 }, () => (t % 2 ? rand() * 10 : Math.floor(7 * rand())))
    const f = footprint(p, ids(n))
    assert.ok(f.width <= f.length)
    const alpha = (f.angle * Math.PI) / 180
    const rect = corners(f)
    close(Math.hypot(rect[1].x - rect[0].x, rect[1].y - rect[0].y), f.length)
    for (let i = 0; i < n; i++) {
      const x = p[3 * i] - f.cx,
        y = p[3 * i + 1] - f.cy
      assert.ok(Math.abs(Math.cos(alpha) * x + Math.sin(alpha) * y) <= f.length / 2 + 1e-8)
      assert.ok(Math.abs(-Math.sin(alpha) * x + Math.cos(alpha) * y) <= f.width / 2 + 1e-8)
    }
    let min = Infinity
    for (let i = 0; i < n; i++)
      for (let j = 0; j < i; j++) {
        const a = Math.atan2(p[3 * i + 1] - p[3 * j + 1], p[3 * i] - p[3 * j])
        const u = [],
          v = []
        for (let k = 0; k < p.length; k += 3) {
          u.push(Math.cos(a) * p[k] + Math.sin(a) * p[k + 1])
          v.push(Math.cos(a) * p[k + 1] - Math.sin(a) * p[k])
        }
        min = Math.min(min, (Math.max(...u) - Math.min(...u)) * (Math.max(...v) - Math.min(...v)))
      }
    close(f.length * f.width, min)
    assert.ok(f.area <= min + 1e-6)
  }
})

test('signed orthogonal leveling preserves distances at a large world offset and on vertical fixtures', async () => {
  for (const n of [
    { x: 0.6, y: 0, z: 0.8 },
    { x: 1, y: 0, z: 0 },
  ]) {
    const base = [12345678, -32456789, 120000000]
    const points = []
    for (let u = -8; u <= 8; u++)
      for (let v = -8; v <= 8; v++) {
        points.push([base[0] + n.z * u, base[1] + v, base[2] - n.x * u])
      }
    const h = points.length
    points.push([base[0] + n.x * 2, base[1], base[2] + n.z * 2])
    points.push([base[0] - n.x * 4, base[1], base[2] - n.z * 4])
    const p = packed(points),
      plane = await referencePlane(p, ids(h + 2), 0.01)
    assert.equal(plane.support, h)
    close(plane.normal.z, n.z)
    close(plane.normal.x, n.x)
    close(plane.rms, 0)
    for (const axis of [plane.u, plane.v, plane.normal]) close(Math.hypot(axis.x, axis.y, axis.z), 1)
    level(p, plane)
    close(p[3 * h + 2], 2)
    close(p[3 * h + 5], -4)
    for (let j = 0; j < h; j++) close(p[3 * j + 2], 0)
    const i = points.length - 1
    close(
      Math.hypot(...points[1].map((v, k) => v - points[i][k])),
      Math.hypot(...points[1].map((_, k) => p[3 + k] - p[3 * i + k])),
    )
  }
})
test('user-selected points override the larger surface and reject a collinear or missing selection', async () => {
  const p = packed([
    [0, 0, 2],
    [5, 0, 2],
    [5, 4, 2],
    [0, 4, 2],
    [3, 0, 2],
    [0, 0, 0],
    [3, 0, 0],
    [0, 3, 0],
  ])
  const m = await referencePlane(p, ids(8), 0.03, [5, 6, 7])
  assert.equal(m.source, 'manual')
  assert.equal(m.support, 3)
  close(m.center.z, 0)
  await assert.rejects(referencePlane(p, ids(8), 0.03, [0, 1, 4]), /共线/)
  await assert.rejects(referencePlane(p, ids(8), 0.03, [0, 1, 15]), /当前点云/)
  await assert.rejects(
    processPoints({
      xyz: p,
      axes,
      params: { ...defaults(false), search: 2.1, neighbors: 1, anchors: [5, 6, 7] },
    }),
    /剔除已选基准点/,
  )
  const collinear = await processPoints({
    xyz: packed([...ids(21)].map(i => [i, 2, 0])),
    axes,
    params: defaults(false),
  })
  assert.equal(collinear.datum, undefined)
  assert.equal(collinear.parts.length, 0)
  assert.equal(collinear.removed, 0)
})
test('height segmentation separates opposite signs, respects missing rows, grid sample stride and cell jitter', async () => {
  const points = [],
    source = []
  for (let y of [0, 1, 3, 4])
    for (let x = 0; x < 6; x++) {
      points.push([x, y, x < 3 ? 3 : -6])
      source.push(11 + x * 4 + (x % 3), 20 + 4 * y + 2)
    }
  const grid = {
    step: 4,
    area: { left: 11, right: 35, top: 20, bottom: 40 },
    origin: new Uint32Array(source),
  }
  const run = async (diff = {}) => {
    const labels = new Int32Array(points.length)
    const split = { direction: 'both', link: 'grid', offset: 2, minimum: 4, radius: 3, ...diff }
    const result = await partition(packed(points), labels, split, grid, unpaced)
    return { ...result, labels }
  }
  const r = await run()
  assert.deepEqual(
    r.parts.map(p => p.height),
    [3, -6, 3, -6],
  )
  assert.deepEqual(
    r.parts.map(p => p.count),
    [6, 6, 6, 6],
  )
  assert.ok(r.parts.every(p => p.source.edge && p.width === 1 && p.length === 2))
  assert.equal(r.parts[2].source.first, 34)
  assert.equal((await run({ offset: 3 })).parts.length, 2)
  assert.equal((await run({ direction: 'negative' })).candidate, 12)
  const none = await run({ minimum: 7 })
  assert.equal(none.parts.length, 0)
  assert.equal(none.suppressed, 4)
  assert.equal(
    none.labels.every(n => !n),
    true,
  )
  assert.equal((await run({ link: 'projection' })).parts.length, 2)
  assert.equal((await run({ direction: 'objects', link: 'space' })).parts.length, 2)
})
test('trimmed heights resist sparse spikes without moving the true extreme point', async () => {
  const split = { direction: 'both', offset: 1, link: 'projection', radius: 2, minimum: 1 }
  for (const sign of [1, -1]) {
    const p = packed([...ids(39)].map(i => [i % 8, Math.floor(i / 8), sign * (i === 23 ? 21 : 5)]))
    const {
      parts: [f],
    } = await partition(p, new Int32Array(39), split, undefined, unpaced)
    assert.equal(f.height, 21 * sign)
    assert.equal(f.trimmedHeight, 5 * sign)
    assert.equal(f.peak, 23)
    assert.equal(f.count, 39)
  }
  for (const n of [19, 20]) {
    const xyz = packed([...ids(n)].map(i => [i, 0, i === 0 ? -8 : i === n - 1 ? 10 : i % 2]))
    const {
      parts: [f],
    } = await processPoints({
      xyz,
      axes,
      params: { ...defaults(false), neighbors: 0, direction: 'objects', radius: 12 },
    })
    assert.equal(f.height, 18)
    assert.equal(f.trimmedHeight, n === 20 ? 1 : undefined)
    assert.equal(f.peak, n - 1)
  }
})
test('spatial clustering is independent of the origin and differentiates Z stacks with equal XY', async () => {
  const rows = []
  for (const z of [6, 14])
    for (let i = 0; i < 4; i++) for (let j = 0; j < 3; j++) rows.push([i, j, z + (i % 2) * 0.25])
  const p = packed(rows),
    labels = new Int32Array(rows.length)
  const split = { direction: 'positive', offset: 2, link: 'projection', radius: 1.2, minimum: 5 }
  assert.equal((await partition(p, labels, split, undefined, unpaced)).parts.length, 1)
  const input = {
    xyz: p,
    axes,
    params: { ...defaults(false), neighbors: 0, radius: 1.2, direction: 'objects' },
  }
  const r = await processPoints(input)
  assert.equal(r.parts.length, 2)
  assert.ok(r.parts.every(p => p.height === 0.25 && p.length === 3 && p.width === 2))
  assert.equal(r.datum, undefined)
  assert.equal(r.settings.link, 'space')
  assert.deepEqual(p, packed(rows))
})

test('tilted sample runs through PLY and recovers all four design dimensions without losing surface points', async () => {
  const e = new Engine({})
  await e.index([], false, false, true)
  const ds = await e.open({ id: 0 })
  assert.ok(ds.gauge)
  const c = await makeCloud(e, { left: 0, top: 0, right: 0, bottom: 0 }, ds.defaults)
  const r = await processPoints({ xyz: c.xyz, axes, params: defaults(false) })
  assert.equal(c.sampled, 73121)
  assert.equal(r.parts.length, 4)
  close(r.datum.tilt, 7, 0.001)
  assert.ok(r.datum.rms < 0.005)
  assert.equal(r.removed, 240)
  assert.ok(r.labels.subarray(-240).every(v => v < 0))
  assert.ok(r.labels.subarray(0, -240).every(v => v >= 0))
  for (const [i, dims] of [
    [36, 18, 6],
    [20, 20, 10],
    [32, 10, -3],
    [24, 14, 4],
  ].entries()) {
    const p = r.parts[i]
    close(p.length, dims[0], 0.003)
    close(p.width, dims[1], 0.003)
    close(p.height, dims[2], 0.001)
    assert.equal(r.labels[p.peak], p.id)
    assert.equal(p.count, r.labels.filter(v => v === p.id).length)
    assert.equal(!!p.circle, i === 1)
  }
  close(r.parts[1].circle.diameter, 20, 0.001)
  close(r.parts[0].area, 648, 0.001)
  close(r.parts[0].angle, -16, 0.001)
  assert.equal(
    r.candidate,
    r.parts.reduce((sum, p) => sum + p.count, 0),
  )
  const { gaugeFile } = await import('../app/gauge.ts')
  const other = new Engine({})
  await other.index([gaugeFile()])
  assert.ok(!(await other.open({ id: 0 })).gauge)
})
test('footprint circle fitting rejects a partial rim, a sparse hexagon and a long ellipse', () => {
  for (const [n, y, sweep] of [
    [48, 1, 1],
    [200, 1, 0.7],
    [6, 1, 1],
    [128, 1.25, 1],
  ]) {
    const p = packed(
      [...ids(n)].map(i => [
        7 + 4 * Math.cos((sweep * 2 * Math.PI * i) / n),
        4 * y * Math.sin((sweep * 2 * Math.PI * i) / n) - 2,
        1,
      ]),
    )
    const f = footprint(p, ids(n))
    if (n === 48) {
      close(f.circle.diameter, 8)
      close(f.circle.x, 7)
      close(f.circle.y, -2)
    } else assert.ok(!f.circle)
  }
})
test('a calibrated raster uses each input scale exactly once including user display pitches', async () => {
  const { cloudAxes } = await import('../app/scale.ts')
  const opts = { step: 25, pitch: 0.025 }
  const ds = { kind: 'height', paired: false, axis: false }
  const cal = { column: 0.125, pitch: 0.25, x: 0.02, z: 0.01 }
  const scale = cloudAxes(ds, opts, cal)
  close(scale.x * opts.step, cal.column)
  close(scale.y * opts.pitch, cal.pitch)
  close(scale.z, cal.z)
  assert.equal(scale.unit, 'mm')
  assert.equal(cloudAxes({ ...ds, paired: true }, opts, cal).x, 0.02)
  assert.equal(cloudAxes({ ...ds, axis: true }, opts, cal).x, 0.02)
  assert.deepEqual(cloudAxes(ds, opts, { z: 0.01 }), { x: 1, y: 1, z: 1, unit: '相对单位' })
  assert.deepEqual(cloudAxes({ kind: 'points' }, opts, { xyz: 0.5 }), {
    x: 0.5,
    y: 0.5,
    z: 0.5,
    unit: 'mm',
  })
  const p = [],
    origin = []
  for (let y = 0; y < 40; y++)
    for (let x = 0; x < 60; x++) {
      p.push([
        x * opts.step,
        (y + 20) * opts.pitch,
        x >= 10 && x <= 42 && y >= 10 && y <= 18 ? 260 : 100,
      ])
      origin.push(x, y + 20)
    }
  const area = { left: 0, right: 60, top: 20, bottom: 60 }
  const grid = { origin: new Uint32Array(origin), area, step: 1 }
  const r = await processPoints({ xyz: packed(p), axes: scale, grid, params: defaults(true) })
  assert.equal(r.parts.length, 1)
  const part = r.parts[0]
  close(part.length, 4)
  close(part.width, 2)
  close(part.height, 1.6)
  close(part.area, 8)
  assert.equal(part.count, 297)
  assert.deepEqual(part.source, { left: 10, right: 42, first: 30, last: 38, edge: false })
  const source = { xyz: packed(p), origin: grid.origin, step: 1, total: p.length, sampled: p.length }
  const settings = { ...opts, offset: -2 }
  const context = { source, ds: { ...ds, rows: 10, first: 42 }, settings, area }
  const view = preview(source, r, 'parts', part.id, context.ds, settings)
  const data = await processedPLY(view, context).arrayBuffer()
  const parsed = ply(data)
  assert.deepEqual(parsed.xyz, view.cloud.xyz)
  const buf = Buffer.from(data)
  const start = buf.indexOf('end_header\n') + 'end_header\n'.length
  assert.equal(buf.length - start, 75 * part.count)
  const intensity = Float64Array.from({ length: p.length }, (_, i) => 5000.25 + i)
  const augmented = ply(
    await processedPLY(view, { ...context, source: { ...source, intensity } }).arrayBuffer(),
  )
  assert.deepEqual(
    augmented.intensity,
    Float64Array.from(view.ids, id => intensity[id]),
  )
  const vertices = new DataView(data, start)
  for (let j = 0; j < part.count; j++) {
    const o = 75 * j
    const x = 10 + (j % 33),
      line = 30 + Math.floor(j / 33)
    const idx = (line - 20) * 60 + x
    assert.equal(vertices.getUint32(o + 27, true), 1)
    assert.equal(vertices.getUint32(o + 31, true), idx)
    for (let k = 0; k < 3; k++) {
      close(vertices.getFloat64(o + k * 8, true), r.xyz[3 * idx + k])
      close(vertices.getFloat64(o + 35 + 8 * k, true), p[idx][k])
    }
    assert.deepEqual(
      [59, 63, 67, 71].map(i => vertices.getUint32(o + i, true)),
      [x, line, 42 + Math.floor((line - 2) / 10), (line - 2) % 10],
    )
  }
  const [header, values] = partsCSV(r, context)
    .trim()
    .split('\r\n')
    .map(row => row.split(','))
  assert.equal(header.length, values.length)
  const csv = Object.fromEntries(header.map((k, i) => [k, values[i]]))
  assert.equal(csv.unit, 'mm')
  assert.equal(csv.offset_lines, '-2')
  assert.equal(Number(csv.peak_index), part.peak)
  assert.equal(Number(csv.peak_row), (Number(csv.peak_scan_line) - 2) % 10)
  assert.equal(Number(csv.peak_frame), 42 + Math.floor((Number(csv.peak_scan_line) - 2) / 10))
  close(+csv.peak_input_x, p[part.peak][0])
  close(+csv.height_delta, 1.6)
  close(+csv.factor_y, 10)
})
test('progress is monotonic and cancellation does not mutate source coordinates', async () => {
  const xyz = packed([...ids(20000)].map(i => [i % 100, Math.floor(i / 100), i % 3]))
  const copy = xyz.slice(),
    job = { xyz, axes, params: defaults(false) }
  let prev = -1
  await assert.rejects(
    processPoints(job, (n, total) => {
      assert.equal(total, 100)
      assert.ok(n >= prev)
      prev = n
      if (n >= 48) throw Error('stopped')
    }),
    /stopped/,
  )
  assert.deepEqual(xyz, copy)
  const stages = []
  await processPoints(job, n => stages.push(n))
  assert.equal(stages.at(-1), 100)
  assert.deepEqual(
    stages,
    stages.slice().sort((a, b) => a - b),
  )
})
test('empty input, coincident points, invalid settings and complete removal give actionable errors', async () => {
  const job = {
    xyz: packed([
      [0, 0, 0],
      [1, 1, 1],
      [2, 2, 2],
    ]),
    axes,
    params: defaults(false),
  }
  await assert.rejects(processPoints({ ...job, xyz: new Float64Array() }), /三个点/)
  await assert.rejects(processPoints({ ...job, xyz: new Float64Array(90) }), /重合/)
  await assert.rejects(processPoints({ ...job, axes: { ...axes, x: 0 } }), /坐标比例/)
  for (const params of [
    { search: 0 },
    { radius: NaN },
    { tolerance: -1 },
    { minimum: 1.4 },
    { neighbors: 101 },
    { offset: -0.1 },
    { anchors: [0, 1, 0] },
  ])
    await assert.rejects(processPoints({ ...job, params: { ...job.params, ...params } }))
  await assert.rejects(processPoints({ ...job, params: { ...job.params, search: 0.01 } }), /没有保留点/)
})
test('region cap keeps the largest components and never labels omitted points as a reported part', async () => {
  const n = 3100,
    p = packed([...ids(n)].map(i => [i, 0, 4]).concat([[3099, 0.05, 4]]))
  const labels = new Int32Array(n + 1)
  const r = await partition(
    p,
    labels,
    { direction: 'objects', offset: 0, radius: 0.1, minimum: 1, link: 'space' },
    undefined,
    unpaced,
  )
  assert.equal(r.parts.length, 2000)
  assert.equal(r.parts[0].count, 2)
  assert.equal(r.omitted, n - 2000)
  assert.equal(labels[n], 1)
  assert.equal(labels.filter(v => v === 0).length, r.omitted)
})

test('all connectivity methods recover tilted features at the full 1.1M preview budget', async () => {
  const width = 1100,
    height = 1000,
    n = width * height
  const xyz = new Float64Array(n * 3),
    origin = new Uint32Array(n * 2)
  const a = (Math.PI * 14) / 180,
    c = Math.cos(a),
    s = Math.sin(a)
  for (let i = 0; i < n; i++) {
    const x = i % width,
      y = Math.floor(i / width)
    const z =
      x >= 240 && x <= 440 && y >= 200 && y <= 500
        ? 20
        : x >= 540 && x <= 840 && y >= 400 && y <= 800
          ? -15
          : 0
    xyz[3 * i] = x * c - z * s + 8100000
    xyz[3 * i + 1] = y - 7600000
    xyz[3 * i + 2] = x * s + z * c + 3000
    origin[2 * i] = x
    origin[2 * i + 1] = y
  }
  const grid = { step: 1, origin, area: { left: 0, right: width, top: 0, bottom: height } }
  for (const link of ['grid', 'projection', 'space']) {
    const r = await processPoints({
      xyz,
      params: { ...defaults(link === 'grid'), link },
      grid: link === 'grid' ? grid : undefined,
      axes,
    })
    close(r.datum.tilt, 14)
    assert.equal(r.removed, 0)
    assert.equal(r.parts.length, 2)
    for (const [i, length, width, height, count] of [
      [0, 400, 300, -15, 301 * 401],
      [1, 300, 200, 20, 301 * 201],
    ]) {
      const part = r.parts[i]
      close(part.length, length)
      close(part.width, width)
      close(part.height, height)
      close(part.trimmedHeight, height)
      assert.equal(part.count, count)
    }
  }
})
