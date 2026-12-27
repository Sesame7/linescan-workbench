import test from 'node:test'
import assert from 'node:assert/strict'
import { input, pgm, open, tiff } from './helpers.mjs'
import { projectIdentity } from '../app/evidence.ts'
import { projectSchema, projectFile, readProject, checkedProject } from '../app/project.ts'
import { originOf, choiceFor } from '../app/notes.ts'
import { Camera } from '../app/camera.ts'
import { defaultMesh } from '../app/mesh.ts'
import { readFile } from 'node:fs/promises'
import { Engine } from '../app/data.ts'

test('bundled strip project still locates its source, measurements and three checks', async () => {
  const b = new Blob([await readFile('docs/projects/strip.lsw-project.json')])
  const q = await readProject(b)
  const e = new Engine()
  const index = await e.index([], false, false, false, true)
  const ds = await e.open(choiceFor(q.source, index.groups))
  assert.equal(await projectIdentity(e), q.digest)
  const project = checkedProject(q, ds)
  assert.equal(project.ruler.pins.length, 2)
  assert.equal(project.batch.tasks.length, 3)
  assert.equal(project.notes.length, 0)
})

test('normalized pass names resolve archive and camera folder names, without guessing between duplicates', () => {
  const record = { name: 'OUT', folder: 'out', bytes: 10 }
  const group = { name: 'out', path: '20240301/out', size: 10, id: 7 }
  assert.equal(choiceFor(record, [group]).id, 7)
  assert.equal(choiceFor(record, [{ ...group, name: '2024_03_01_12-out' }]).id, 7)
  assert.throws(() => choiceFor(record, [{ ...group, name: 'in' }]))
  assert.throws(() => choiceFor(record, [group, { ...group, name: 'OUT', id: 8 }]))
})

const frames = (dir = 'camera', last = 1) =>
  [1, 2, 4].map(i =>
    input(
      dir + '/strip_' + i + '.pgm',
      pgm(12, 17, (x, y) => x + y + (i === 4 ? last : 0)),
    ),
  )
async function photo(a) {
  const { ds, engine, settings } = a
  const value = {
    schema: projectSchema,
    version: 'test',
    source: originOf(ds, { id: ds.id }),
    digest: await projectIdentity(engine),
    settings,
    scale: { column: 0.05, pitch: 0.1 },
    mode: 'image',
    grid: { line: 24, col: 6, zoom: 2, mix: 'split', amount: 0.5 },
    plot: {
      kind: 'section',
      channel: 'image',
      line: 26,
      path: { a: { line: 4, col: 4 }, b: { line: 31, col: 8 } },
    },
    ruler: { domain: 'profile', tool: 'difference', pins: [2, 26] },
    notes: [],
  }
  return checkedProject(value, ds)
}
test('project follows a moved group, including gaps, but a later edited frame and another page change its identity', async () => {
  const a = await open(frames('archive/date/camera'))
  const project = await photo(a)
  assert.equal(a.ds.gaps, 1)
  const file = projectFile(project)
  assert.ok(!(await file.text()).includes('archive/date'))
  const b = await open(frames('new'))
  const read = await readProject(file)
  assert.equal(choiceFor(read.source, b.index.groups).id, 0)
  assert.equal(read.digest, await projectIdentity(b.engine))
  assert.deepEqual(checkedProject(read, b.ds), project)
  const c = await open(frames('new', 2))
  assert.equal(c.ds.size, a.ds.size)
  assert.notEqual(await projectIdentity(c.engine), read.digest)
  await a.engine.open({ id: 0, solo: 2 })
  assert.notEqual(await projectIdentity(a.engine), read.digest)
  await assert.rejects(() => readProject(new Blob(['{}'])), /无效/)
})
test('state validation rejects unsupported modes, stale rulers, injected settings, scales and malformed child documents', async () => {
  const a = await open(frames())
  const p = await photo(a)
  for (const change of [
    s => s.source.bytes++,
    s => (s.sample = 'strip'),
    s => (s.mode = 'passes'),
    s => (s.settings.offset = 50),
    s => (s.settings.palette = 'constructor'),
    s => (s.settings.image.gamma = 0),
    s => (s.settings.image.high = s.settings.image.low),
    s => (s.scale.z = Infinity),
    s => (s.standards = { rows: [], name: null }),
    s => (s.grid.line = 68.01),
    s => (s.grid.amount = 1.2),
    s => (s.grid.zoom = 0),
    s => (s.grid.mix = 'overlay'),
    s => (s.plot.path.a.col = -1),
    s => (s.plot.path.b = s.plot.path.a),
    s => (s.ruler.tool = 'space'),
    s => (s.ruler.pins[1] = 28),
    s => (s.ruler.domain = 'cloud'),
    s => s.notes.push({}),
    s => (s.batch = {}),
    s => (s.plan = {}),
    s => (s.flat = { box: {} }),
  ]) {
    const copy = structuredClone(p)
    change(copy)
    assert.throws(() => checkedProject(copy, a.ds), String(change))
  }
  const extra = structuredClone(p)
  extra.settings.image.type = 'Faked'
  extra.grid.pan = 'untrusted'
  extra.notesUrl = 'unknown'
  assert.deepEqual(checkedProject(extra, a.ds), p)
})
test('image, laser and X flags and coordinates participate in matching even when the display is image only', async () => {
  const source = (channel, amount) =>
    ['gray', 'R', 'X'].map(k =>
      input(
        k + '/0001.' + (k === 'gray' ? 'pgm' : 'tif'),
        k === 'gray' ? pgm(2, 2) : tiff({ values: [11, 15, 17, k === channel ? amount : 20] }),
      ),
    )
  const a = await open(source('', 20))
  const b = await open(source('X', 25))
  const c = await open(source('R', 23))
  assert.ok(a.ds.paired)
  assert.equal(new Set(await Promise.all([a, b, c].map(x => projectIdentity(x.engine)))).size, 3)
})
test('camera fits, rotation and pan survive reconstruction, and cloud bookmarks require real source IDs', async () => {
  const inputPoints = [input('points.xyz', '1 2 3\n3 4 5\n4 5 6\n')]
  const a = await open(inputPoints)
  const vertices = Float32Array.from([0.5, 0.25, 1, 0.03, -0.6, 0.2, 0, 0.03, 0.6])
  const cam = new Camera(vertices)
  cam.orient(3)
  cam.pan(80, 15, 300, 320)
  cam.rotate(0.1, 0.32)
  cam.zoomAt(1.5, 300, 320, { x: 153, y: 104 })
  const state = {
    schema: projectSchema,
    version: 'test',
    digest: await projectIdentity(a.engine),
    source: originOf(a.ds, { id: 0 }),
    settings: a.settings,
    scale: { xyz: 3 },
    mode: 'cloud',
    scene: {
      joint: false,
      mesh: false,
      recipe: defaultMesh(),
      rgb: false,
      size: 1,
      camera: cam.snapshot(),
    },
    ruler: {
      domain: 'cloud',
      tool: 'space',
      pins: [
        { index: 1, source: 1 },
        { index: 2, source: 2 },
      ],
    },
    notes: [],
  }
  const p = checkedProject(await readProject(projectFile(state)), a.ds)
  const rebuilt = new Camera(vertices)
  rebuilt.restore(p.scene.camera)
  assert.deepEqual(rebuilt.pose(300, 320), cam.pose(300, 320))
  const direct = structuredClone(state)
  direct.ruler.pins[1] = { source: 0, xyz: [100, 200, 300] }
  const point = checkedProject(direct, a.ds).ruler.pins[1]
  assert.equal(point.source, 0)
  assert.equal(point.index, undefined)
  assert.equal(point.xyz, undefined)
  for (const change of [
    s => (s.ruler.pins[1].source = 3),
    s => (s.ruler.pins[0] = { source: -1 }),
    s => (s.ruler.pins[0] = { source: null }),
    s => (s.ruler.pins[0] = { source: 1, index: null }),
    s => (s.ruler.pins[0] = { source: 1.5 }),
    s => (s.scene.joint = true),
    s => (s.scene.camera.zoom = 0),
    s => (s.scene.camera.fitW = 0.00001),
    s => (s.scene.camera.yaw = NaN),
    s => (s.scene.mesh = true),
  ]) {
    const copy = structuredClone(state)
    change(copy)
    assert.throws(() => checkedProject(copy, a.ds))
  }
})
