import test from 'node:test'
import assert from 'node:assert/strict'
import { input, open, pgm } from './helpers.mjs'
import {
  choiceFor,
  checkedContext,
  originOf,
  notesFile,
  readNotes,
  notesCSV,
  coco,
} from '../app/notes.ts'
import { evidence, verifyNote } from '../app/evidence.ts'

const scans = (last = 3) =>
  [1, 2, 3].map(i =>
    input(
      'lane/rotor_' + i + '.pgm',
      pgm(17, 18, (x, y) => x + y + (i === 3 ? last : i)),
    ),
  )
const focus = {
  kind: 'box',
  channel: 'image',
  box: { left: 3, right: 11, top: 33, bottom: 41 },
  pins: [],
}
async function record({ engine, settings, ds }, f = focus) {
  const context = checkedContext({ focus: f, settings, scale: { column: 0.5 } }, ds)
  return {
    source: originOf(ds, { id: 0 }),
    ...context,
    ...(await evidence(engine, context)),
    status: 'defect',
    label: 'scratch',
    comment: '=1+1',
    reading: 'depth, 2',
  }
}

test('portable notes restore the same sources, but a change to any touched frame invalidates a mark', async () => {
  const a = await open(scans())
  const original = await record(a)
  const [saved] = await readNotes(notesFile([original]))
  assert.equal(choiceFor(saved.source, a.index.groups).id, 0)
  await verifyNote(a.engine, saved)
  const b = await open(scans(4))
  await assert.rejects(verifyNote(b.engine, saved), /不匹配/)
  const layout = { ...saved, settings: { ...saved.settings, pitch: 3 } }
  await assert.rejects(verifyNote(a.engine, layout), /不匹配/)
  assert.match(await notesCSV([saved]).text(), /scratch,defect,'=1\+1/)
  const doc = coco([saved, { ...saved, status: 'review' }, { ...saved, status: 'normal' }])
  assert.deepEqual(
    doc.images.map(i => i.file_name),
    ['lane/rotor_2.pgm', 'lane/rotor_3.pgm'],
  )
  assert.deepEqual(
    doc.annotations.map(i => i.bbox),
    [
      [3, 15, 8, 3],
      [3, 0, 8, 5],
    ],
  )
  assert.equal(doc.categories.length, 1)
  assert.throws(() => coco([{ ...saved, status: 'skip' }]), /异常框/)
})

test('checked note layout rejects ambiguous matches, unknown classes and out-of-bounds replays', async () => {
  const a = await open(scans())
  const n = await record(a)
  assert.throws(() => choiceFor(n.source, [...a.index.groups, ...a.index.groups]), /多个/)
  assert.throws(() => choiceFor(n.source, []), /原始/)
  assert.throws(() => notesFile([{ ...n, status: 'constructor' }]), /无效/)
  assert.throws(() => notesFile([{ ...n, digest: 'a' }]), /无效/)
  assert.throws(() => notesFile([{ ...n, images: [{ ...n.images[0], file: '../secret.pgm' }] }]), /无效/)
  assert.throws(() => notesFile([{ ...n, scale: { z: 0 } }]), /标定/)
  await assert.rejects(readNotes(new Blob(['{}'])), /版本/)
  await assert.rejects(
    verifyNote(a.engine, { ...n, focus: { ...focus, box: { ...focus.box, right: 18 } } }),
    /超出/,
  )
})

test('source points use unsampled XYZ indices and are checked before a cloud is shown', async () => {
  const a = await open([input('seal.xyz', '1 2 3\n3 4 5\n4 5 6\n')])
  const n = await record(a, { kind: 'cloud', ids: [2, 0] })
  assert.deepEqual(n.coordinates, [4, 5, 6, 1, 2, 3])
  const [saved] = await readNotes(notesFile([n]))
  await verifyNote(a.engine, saved)
  await assert.rejects(verifyNote(a.engine, { ...saved, coordinates: [0, 1, 2, 3, 4, 5] }), /不匹配/)
  await assert.rejects(record(a, { kind: 'cloud', ids: [3] }), /点号/)
})

test('point evidence uses the original height for a smoothed vertex and excludes interpolated vertices', async () => {
  const a = await open([input('edited.xyz', '1 2 3\n3 4 5\n4 5 6\n')])
  a.engine.points.mesh = {
    faces: new Uint32Array([0, 1, 2]),
    edits: {
      codes: new Uint8Array([1, 2, 0]),
      raw: new Float64Array([30, NaN, 6]),
      smoothed: 1,
      filled: 1,
    },
  }
  const n = await record(a, { kind: 'cloud', ids: [0] })
  assert.deepEqual(n.coordinates, [1, 2, 30])
  await verifyNote(a.engine, n)
  await assert.rejects(record(a, { kind: 'cloud', ids: [1] }), /原始测量值/)
})

test('frame identities exclude ambiguous COCO filenames and handle paired-frame depth offsets', async () => {
  const a = await record(await open(scans()))
  const b = await record(await open(scans(4)))
  assert.throws(() => coco([a, b]), /同名图像/)
  const paired = (last = 2) =>
    [1, 2].flatMap(i => [
      input(
        'z/part' + i + '_gray.pgm',
        pgm(12, 10, (x, y) => x + y),
      ),
      input(
        'z/part' + i + '_height.pgm',
        pgm(12, 10, (x, y) => x + y + (i === 2 ? last : 1)),
      ),
    ])
  const z = await open(paired())
  z.settings.offset = 4
  const n = await record(z, { ...focus, box: { left: 3, right: 11, top: 4, bottom: 9 } })
  assert.equal(n.images.length, 1)
  await verifyNote(z.engine, n)
  const replaced = await open(paired(3))
  await assert.rejects(verifyNote(replaced.engine, n), /不匹配/)
})
test('RAW sequences preserve per-file skip, layout and absolute frame selection', async () => {
  const files = [1, 2].map(i => input('sensor' + i + '.raw', new Uint8Array(61).fill(i)))
  const { Engine } = await import('../app/data.ts')
  const e = new Engine(),
    idx = await e.index(files)
  const raw = { cols: 6, format: 'u2', little: true, skip: 1, stride: 12, mode: 'height' }
  const ds = await e.open({ id: 0, raw })
  const a = await record(
    { engine: e, ds, settings: ds.defaults },
    { kind: 'box', channel: 'height', box: { left: 1, right: 4, top: 4, bottom: 8 }, pins: [] },
  )
  const [n] = await readNotes(notesFile([a]))
  const choice = choiceFor(n.source, idx.groups)
  assert.deepEqual(choice.raw, raw)
  await verifyNote(await e.select(choice), n)
})
