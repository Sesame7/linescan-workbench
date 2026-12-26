import { spawnSync } from 'node:child_process'
import assert from 'node:assert/strict'
import { mkdir, readFile, mkdtemp } from 'node:fs/promises'
import { join } from 'node:path'
import { unzipSync } from 'fflate'

await mkdir('work', { recursive: true })
const tmp = await mkdtemp('work/inspect-')
const run = (args, expected = 0) => {
  const r = spawnSync(process.execPath, ['dist/LineScan-CLI.mjs', ...args], {
    encoding: 'utf8',
    timeout: 20000,
  })
  assert.equal(r.status, expected, String(r.error ?? '') + r.stderr + r.stdout)
  return r
}
const sample = ['--sample', 'strip', '--plan', 'docs/plans/strip.lsw.json']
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
console.log('Standalone Node CLI, strict exit codes, legacy plan, frame mode and historical reports OK')
