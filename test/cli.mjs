import { spawnSync } from 'node:child_process'
import assert from 'node:assert/strict'
import { mkdir, readFile, mkdtemp, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { unzipSync, zipSync } from 'fflate'
import { input, open } from './helpers.mjs'
import { cloudSample } from '../scripts/cloud-sample.mjs'
import { planeFrames } from '../scripts/laser-standards.mjs'
import { motionSample } from '../scripts/motion-sample.mjs'
import { seamSample } from '../scripts/seam-sample.mjs'
import { jointSample } from '../scripts/joint-sample.mjs'
import { projectSample } from '../scripts/project-sample.mjs'
import { flangeSet, flangePCD } from '../scripts/maps.mjs'
import { profileSet } from '../scripts/extrusion.mjs'
import { npy } from '../app/numeric.ts'
import { textureSample } from '../scripts/texture-sample.mjs'
import { flatSample } from '../scripts/flat-sample.mjs'
import { inspectFlat } from '../app/flat-field.ts'

await mkdir('work', { recursive: true })
const tmp = await mkdtemp('work/inspect-')
const run = (args, expected = 0, input) => {
  const r = spawnSync(process.execPath, ['dist/LineScan-CLI.mjs', ...args], {
    encoding: 'utf8',
    input,
    timeout: 20000,
  })
  assert.equal(r.status, expected, String(r.error ?? '') + r.stderr + r.stdout)
  return r
}
const sample = ['--sample', 'strip', '--plan', 'docs/plans/strip.lsw.json']
{
  const mixed = join(tmp, 'mixed')
  await mkdir(mixed)
  await writeFile(join(mixed, 'a.xyz'), '1 2 3\n2 3 4\n')
  await writeFile(join(mixed, 'b.pgm'), 'broken')
  await writeFile(join(mixed, 'notes.md'), 'not data')
  const fast = join(tmp, 'catalog')
  run(['--inventory', '--strict', '--out', fast, mixed])
  const index = await readFile(join(fast, 'inventory.csv'), 'utf8')
  assert.equal(index.match(/^indexed,/gm).length, 2)
  assert.match(index, /skipped,unsupported_type/)
  const deep = join(tmp, 'deep')
  run(['--inventory', '--verify-files', '--strict', '--out', deep, mixed], 1)
  assert.match(await readFile(join(deep, 'inventory.csv'), 'utf8'), /failed,read_error/)
  run(['--inventory', '--out', deep, mixed], 1)
  const unknown = join(tmp, 'other')
  run(['--inventory', '--strict', '--out', unknown, join(mixed, 'notes.md')], 3)
  assert.match(await readFile(join(unknown, 'inventory.csv'), 'utf8'), /skipped,unsupported_type/)
  run(['--verify-files', '--list', mixed], 1)
}
const weld = join(tmp, 'weld.zip'),
  seams = join(tmp, 'weld')
await writeFile(weld, zipSync(seamSample(), { level: 1 }))
run(['--plan', 'docs/plans/weld.lsw.json', '--strict', '--out', seams, weld], 2)
const weldReport = JSON.parse(await readFile(join(seams, 'run.json'), 'utf8'))
for (const [i, state] of ['ok', 'over', 'review'].entries()) {
  assert.equal(weldReport.groups[i].items.length, 6)
  assert.ok(weldReport.groups[i].items.every(item => item.status === state))
}
assert.equal(weldReport.groups[1].items[0].over, 80)
assert.equal(weldReport.groups[2].items[0].valid, 948)
{
  const archive = join(tmp, 'joint.zip'),
    output = join(tmp, 'joint')
  await writeFile(archive, zipSync(jointSample(), { level: 1 }))
  run(['--plan', 'docs/plans/joint.lsw.json', '--strict', '--pictures', '--out', output, archive], 2)
  const joint = JSON.parse(await readFile(join(output, 'run.json'), 'utf8'))
  assert.deepEqual(
    joint.groups[1].items.map(t => t.over),
    [82, 71, 45],
  )
  assert.equal(joint.groups[2].items[0].valid, 439)
  const portable = join(tmp, 'panel.lsw-project.zip')
  await writeFile(portable, (await projectSample()).stream())
  assert.match(run(['--list', portable]).stdout, /02-shift/)
  const replay = join(tmp, 'replay')
  run(['--project', portable, '--strict', '--pictures', '--out', replay], 2)
  const saved = JSON.parse(await readFile(join(replay, 'run.json'), 'utf8'))
  assert.equal(saved.groups.length, 1)
  assert.deepEqual(saved.groups[0].items, joint.groups[1].items)
  run(['--inventory', '--verify-files', '--strict', '--out', join(tmp, 'panel-files'), portable])
  run(['--project', portable, '--plan', 'docs/plans/joint.lsw.json', '--out', join(tmp, 'conflict')], 1)
  const html = await readFile(join(output, 'report.html'), 'utf8')
  assert.match(html, /测宽深度 0.2 mm/)
  assert.match(html, /交点列 80\.887 \/ 119\.387/)
}
const pair = join(tmp, 'flange-pair.zip'),
  pairReport = join(tmp, 'flange')
await writeFile(pair, flangeSet())
run(['--plan', 'docs/plans/flange.lsw.json', '--strict', '--out', pairReport, pair], 2)
const checked = JSON.parse(await readFile(join(pairReport, 'run.json'), 'utf8'))
assert.deepEqual(
  checked.groups.map(g => g.items[0].status),
  ['skip', 'ok', 'over', 'review'],
)
assert.equal(checked.groups[3].items[0].score.unknownTarget, 318)
const flatReport = join(tmp, 'flatness')
run(['--plan', 'docs/plans/flatness.lsw.json', '--strict', '--out', flatReport, pair], 2)
const planeResults = JSON.parse(await readFile(join(flatReport, 'run.json'), 'utf8')).groups.map(
  g => g.items[0],
)
assert.deepEqual(
  planeResults.map(m => m.status),
  ['ok', 'ok', 'over', 'review'],
)
assert.ok(Math.abs(planeResults[2].mean - 0.81832228) < 1e-6)
assert.deepEqual([planeResults[2].line, planeResults[2].col], [186, 324])
assert.equal(planeResults[3].valid, 495)
assert.equal(planeResults[3].total, 980)
const pcd = join(tmp, 'flange.pcd'),
  pcdReport = join(tmp, 'flange-pcd'),
  planPCD = 'docs/plans/flatness-pcd.lsw.json'
await writeFile(pcd, flangePCD())
run(['--plan', planPCD, '--strict', '--out', pcdReport, pcd], 2)
const flangeResult = JSON.parse(await readFile(join(pcdReport, 'run.json'), 'utf8')).groups[0].items[0]
for (const key of ['status', 'unit', 'mean', 'line', 'col', 'valid', 'total'])
  assert.equal(flangeResult[key], planeResults[2][key])
run(['--plan', planPCD, '--mode', 'auto', '--out', join(tmp, 'wrong-layout'), pcd], 1)
const extrusionSample = join(tmp, 'extrusion.zip'),
  extruded = join(tmp, 'profile-check')
await writeFile(extrusionSample, profileSet())
run(['--plan', 'docs/plans/extrusion.lsw.json', '--strict', '--out', extruded, extrusionSample], 2)
const measured = JSON.parse(await readFile(join(extruded, 'run.json'), 'utf8'))
assert.deepEqual(
  measured.groups.map(g => g.items[0].status),
  ['ok', 'over'],
)
assert.equal(measured.groups[1].items[0].col, 303)
const planes = join(tmp, 'planes.zip'),
  camera = join(tmp, 'camera')
await writeFile(planes, zipSync(planeFrames(), { level: 1 }))
run(
  ['--group', '1', '--plan', 'docs/plans/laser-standards.lsw.json', '--out', camera, '--strict', planes],
  3,
)
const planesReport = unzipSync(await readFile(join(camera, 'report.zip')))
const heightMap = unzipSync(planesReport[Object.keys(planesReport).find(name => name.endsWith('.npz'))])
const metric = npy(heightMap['height.npy'].slice().buffer)
assert.ok(Math.abs(metric.data[0] - 0.9) < 0.003)
assert.ok(Number.isNaN(metric.data[40]))
assert.ok(heightMap['laser_planes.npy'])
const follow = join(tmp, 'steps')
run(
  [
    '--group',
    '1',
    '--plan',
    'docs/plans/laser-steps.lsw.json',
    '--out',
    follow,
    '--strict',
    '--compact',
    planes,
  ],
  2,
)
const steps = JSON.parse(await readFile(join(follow, 'run.json'), 'utf8')).groups[0].items
assert.deepEqual(
  steps.map(t => t.status),
  ['review', 'ok', 'over'],
)
assert.equal(steps[2].line, 33)
assert.equal(steps[2].source.frame, 1034)
assert.ok(Math.abs(steps[2].min - 2.15) < 0.002)
const feed = join(tmp, 'feed.zip'),
  equidistant = join(tmp, 'equidistant')
await writeFile(feed, zipSync(motionSample(), { level: 1 }))
run(['--plan', 'docs/plans/variable-feed.lsw.json', '--out', equidistant, '--strict', feed], 2)
const feedReport = unzipSync(await readFile(join(equidistant, 'report.zip')))
const cuts = Object.keys(feedReport).filter(name => name.endsWith('.npz'))
assert.equal(cuts.length, 2)
for (const path of cuts)
  assert.equal(npy(unzipSync(feedReport[path])['line.npy'].slice().buffer).data.length, 1280)
const motionRun = JSON.parse(await readFile(join(equidistant, 'run.json'), 'utf8'))
assert.match(motionRun.groups[2].items[0].note, /停滞/)
const stations = join(tmp, 'stations')
run(['--group', '1', '--plan', 'docs/plans/encoder-cloud.lsw.json', '--out', stations, feed])
const traces = unzipSync(await readFile(join(stations, 'report.zip')))
const scanPath = Object.keys(traces).find(path => path.endsWith('.ply'))
assert.ok(scanPath)
assert.match(new TextDecoder().decode(traces['summary.csv']), /scan_ply/)
assert.ok(new TextDecoder().decode(traces['summary.csv']).includes(scanPath))
const trace = await open([input('trace.ply', traces[scanPath])])
assert.equal(trace.ds.totalPoints, 307200)
assert.deepEqual(trace.ds.pathScale, { xyz: 1 })
const first = join(tmp, 'first')
const list = run(['--list', '--sample', 'strip'])
assert.equal(list.stdout.trim().split('\n').length, 5)
run([...sample, '--strict', '--out', first], 2)
const doc = JSON.parse(await readFile(join(first, 'run.json'), 'utf8'))
assert.equal(doc.version, JSON.parse(await readFile('package.json', 'utf8')).version)
assert.deepEqual(
  doc.groups.map(g => g.items.map(t => t.status).join('/')),
  ['ok/ok/ok', 'ok/ok/ok', 'over/ok/over', 'ok/review/review'],
)
const files = unzipSync(await readFile(join(first, 'report.zip')))
assert.deepEqual(Buffer.from(files['summary.csv']), await readFile(join(first, 'summary.csv')))
assert.deepEqual(Buffer.from(files['report.html']), await readFile(join(first, 'report.html')))
const next = join(tmp, 'single')
run(
  [
    ...sample,
    '--pictures',
    '--compact',
    '--group',
    '4',
    '--history',
    join(first, 'run.json'),
    '--strict',
    '--out',
    next,
  ],
  3,
)
assert.match(await readFile(join(next, 'report.html'), 'utf8'), /Δ 0 mm/)
assert.match(await readFile(join(next, 'report.html'), 'utf8'), /id="crop-1-2"/)
assert.doesNotMatch(await readFile(join(next, 'run.json'), 'utf8'), /"photo"/)
assert.doesNotMatch(await readFile(join(first, 'report.html'), 'utf8'), /<img /)
const historyDir = join(tmp, 'history')
const early = join(tmp, 'past.json')
await writeFile(early, JSON.stringify({ ...doc, time: '2022-01-01T00:00:00.000Z' }))
run([...sample, '--history', join(first, 'run.json'), '--history', early, '--out', historyDir])
const csv = await readFile(join(historyDir, 'history.csv'), 'utf8')
assert.equal(csv.trim().split(/\r?\n/).length, 37)
assert.deepEqual(
  Buffer.from(unzipSync(await readFile(join(historyDir, 'report.zip')))['history.csv']),
  Buffer.from(csv),
)
assert.match(
  await readFile(join(historyDir, 'summary.csv'), 'utf8'),
  /history_sample_sd,delta_from_history_mean/,
)
assert.match(await readFile(join(historyDir, 'report.html'), 'utf8'), /样本标准差/)
run([...sample, '--history', early, '--history', early, '--out', join(tmp, 'duplicate-time')], 1)
run([...sample, '--group', '1', '--out', next], 1)
run([...sample, '--frames', '--group', '1', '--out', join(tmp, 'frames'), '--strict'])
run(
  [
    '--plan',
    'docs/plans/groove.lsw.json',
    '--sample',
    'reference',
    '--out',
    join(tmp, 'groove'),
    '--strict',
  ],
  2,
)
const sim = join(tmp, 'sim')
const inject = join(tmp, 'inject'),
  retest = join(tmp, 'retest')
const injected = ['--inject', 'docs/plans/strip.lsw-sim.json', '--sample', 'strip', '--out', inject]
run(injected, 1)
run([...injected, '--group', '1'])
run([...injected, '--group', '1'], 1)
const truth = JSON.parse(await readFile(join(inject, 'truth.json'), 'utf8'))
assert.equal(truth.events[0].omitted, 38)
assert.equal(truth.events[9].changed_height, 2204)
run(['--plan', join(inject, 'checks.lsw.json'), '--strict', '--out', retest, inject], 2)
const rechecked = JSON.parse(await readFile(join(retest, 'run.json'), 'utf8'))
assert.deepEqual(
  rechecked.groups.map(g => g.items[0].status),
  ['ok', 'over'],
)
assert.equal(rechecked.groups[1].items[0].line, 19)
run(['--simulate', '--lag=-17', '--out', sim])
run(['--simulate', '--out', sim], 1)
const check = join(tmp, 'check')
run(
  ['--plan', join(sim, 'commission.lsw.json'), '--out', check, join(sim, 'acquisition.zip'), '--strict'],
  2,
)
const out = JSON.parse(await readFile(join(check, 'run.json'), 'utf8'))
assert.equal(out.groups[0].items[0].mean, -17)
assert.equal(out.groups[1].items[0].max, -11)
assert.equal(out.groups[1].items[1].mean, 57)
const stream = join(tmp, 'stream')
run(['--record', '--sample', 'strip', '--rate', '50000', '--out', stream])
const name = 'capture.lsw.jsonl'
const incoming = await readFile(join(stream, name))
const copy = join(tmp, 'sensor')
run(['--record', '--out', copy], 0, incoming)
assert.deepEqual(await readFile(join(copy, name)), incoming)
const incomplete = join(tmp, 'short')
run(['--record', '--out', incomplete], 1, incoming.subarray(0, incoming.length - 6))
assert.doesNotMatch(await readFile(join(incomplete, name), 'utf8'), /"end":/)
run(['--record', '--out', stream], 1, incoming)
const evaluated = join(tmp, 'result')
run(['--strict', '--plan', 'docs/plans/recording.lsw.json', '--out', evaluated, join(copy, name)], 2)
const result = JSON.parse(await readFile(join(evaluated, 'run.json'), 'utf8'))
assert.deepEqual(
  result.groups[0].items.map(row => row.status),
  ['over', 'review', 'over'],
)
assert.equal(result.groups[0].items[0].mean, 6)
assert.equal(result.groups[0].items[2].over, 40)
const shots = flatSample()
const { engine } = await open(Object.entries(shots).map(([k, v]) => input(k, v)))
const flat = await inspectFlat(engine, {
  spec: { light: { id: 3, start: 0 }, dark: { id: 1, start: 0 }, minimum: 20, saturation: null },
  box: { left: 0, right: 1024, top: 0, bottom: 256 },
})
const profile = join(tmp, 'flat.lsw-flat.json'),
  images = join(tmp, 'flat.zip'),
  calibrated = join(tmp, 'calibrated')
await writeFile(profile, JSON.stringify(flat.profile.file))
await writeFile(images, zipSync(shots))
const params = ['--flat', profile, '--group', '1', '--group', '3', images]
run([...params, '--out', calibrated])
run([...params, '--out', calibrated], 1)
run([...params, '--out', join(tmp, 'bad'), '--strict'], 1)
const blocks = await readFile(join(calibrated, 'blocks.csv'), 'utf8')
assert.equal(blocks.trim().split(/\r?\n/).length, 3)
assert.match(blocks, /g0003-part00001.npz/)
const npz = await readFile(join(calibrated, 'g0001-part00001.npz'))
const parts = await open([input('part.npz', npz)])
const center = await parts.engine.probe({ line: 128, col: 535 }, parts.ds.defaults)
assert.equal(center.image[0], flat.data[128 * 1024 + 535])
assert.ok(Number.isFinite(center.rawImage))
const tex = join(tmp, 'strips.zip'),
  fit = join(tmp, 'fit'),
  score = join(tmp, 'score')
await writeFile(tex, zipSync(textureSample()))
const select = Array.from({ length: 8 }, (_, i) => ['--group', String(i + 1)]).flat()
run(['--train', tex, '--group', '1', '--out', fit], 1)
run(['--train', tex, '--compact', '--out', fit], 1)
run(['--train', tex, ...select, '--out', fit])
const log = await readFile(join(fit, 'training.csv'), 'utf8')
assert.match(log, /A_train/)
assert.doesNotMatch(log, /B_test/)
run(['--plan', join(fit, 'model.lsw.json'), tex, '--compact', '--out', score])
const evaluation = await readFile(join(score, 'evaluation.csv'), 'utf8')
assert.match(evaluation, /training_excluded/)
assert.match(evaluation, /像素模型,4,8,0,2,2,0,0,2,0,1353,6,0,.*?,8\s*$/)
assert.match(await readFile(join(score, 'report.html'), 'utf8'), /已排除 8 张训练图/)
const fixture = join(tmp, 'cloud-scenes.zip'),
  fixtureOut = join(tmp, 'fixture')
await writeFile(fixture, zipSync(await cloudSample()))
run(['--plan', 'docs/plans/fixture.lsw.json', fixture, '--out', fixtureOut, '--strict'], 2)
const fixtureLog = JSON.parse(await readFile(join(fixtureOut, 'run.json'), 'utf8'))
assert.deepEqual(
  fixtureLog.groups.map(g => g.items[0].status),
  ['over', 'skip', 'ok'],
)
assert.equal(fixtureLog.groups[0].items[0].over, 1066)
const report = unzipSync(await readFile(join(fixtureOut, 'report.zip')))
assert.match(new TextDecoder().decode(report['details/0001-01.csv']), /current_to_reference/)
console.log(
  'Standalone Node CLI, strict exits, legacy plan, frame mode, simulator, texture model, flat-field correction and historical reports OK',
)
