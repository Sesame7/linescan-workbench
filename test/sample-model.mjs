/** Private, optional repeat of the KSDD benchmark on the original archive.
 * Never commit the training data, plans, predictions or reports. */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdir, readFile, mkdtemp } from 'node:fs/promises'
import { join } from 'node:path'
import { evaluateBatch } from '../app/mask-report.ts'
import { scorePixels } from '../app/scores.ts'
const archive = process.argv[2] ?? 'data/external/KolektorSDD.zip'
const sum = createHash('sha256')
for await (const chunk of createReadStream(archive)) sum.update(chunk)
assert.equal(sum.digest('hex'), '65dc621693418585de9c4467d1340ea7958a6181816f0dc2883a1e8b61f9d4dc')
await mkdir('work', { recursive: true })
const dir = await mkdtemp('work/model-')
console.log(dir)
function run(args) {
  const r = spawnSync(process.execPath, ['dist/LineScan-CLI.mjs', ...args, archive], {
    encoding: 'utf8',
    timeout: 1200000,
  })
  assert.equal(r.status, 0, r.stderr || String(r.error ?? ''))
  return r.stdout
}
const groups = run(['--list'])
  .trim()
  .split(/\r?\n/)
  .filter(line => /^\d+\t/.test(line))
  .map(line => {
    const [id, name] = line.split('\t')
    const match = /^kos(\d{2}) · Part[0-7]\.jpg$/.exec(name)
    assert.ok(match, name)
    return { id, part: Number(match[1]) }
  })
assert.equal(groups.length, 399)
function pick(include, size) {
  const subset = groups.filter(g => include(g.part))
  assert.equal(subset.length, size)
  return subset.flatMap(g => ['--group', g.id])
}
const fit = join(dir, 'training'),
  out = join(dir, 'evaluation')
run(['--train', '--out', fit, ...pick(i => i <= 30 && i !== 26, 231)])
const file = join(fit, 'model.lsw.json')
const {
  action: {
    spec: { model: m, minimum },
  },
} = JSON.parse(await readFile(file, 'utf8'))
assert.deepEqual(
  [m.sources.length, m.foregroundImages, m.samples, m.foreground, m.trees.length, minimum],
  [231, 29, 599907, 18821, 48, 272],
)
run(['--compact', '--plan', file, '--out', out, ...pick(i => i > 30 && i !== 34, 152)])
const data = JSON.parse(await readFile(join(out, 'run.json'), 'utf8'))
function verify(groups, expected) {
  const [r] = evaluateBatch({ ...data, groups })
  const { pixels: p, images: i, errors, training, paired } = r
  assert.equal(paired, groups.length)
  assert.equal(errors + training + i.unscored + p.unknown, 0)
  assert.deepEqual([i.matched, i.unmatched, i.alarm, i.empty, p.hit, p.extra, p.missed], expected)
  console.log(groups.length, i, scorePixels(p))
}
verify(data.groups, [18, 3, 26, 105, 44914, 43138, 39734])
verify(
  data.groups.filter(g => !g.name.startsWith('kos39')),
  [17, 2, 26, 99, 44632, 42744, 33250],
)
