// Smoke-test the distributable itself, without importing any workbench module.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { dirname, join, resolve } from 'node:path'
import { unzipSync } from 'fflate'

const read = name => readFile(join('dist', name))
const sums = (await read('SHA256SUMS.txt')).toString().trim().split(/\r?\n/)
const artifacts = new Set([
  'LineScan-Workbench.html',
  'LineScan-Workbench-en.html',
  'LineScan-CLI.mjs',
  'LineScan-Synthetic.zip',
  'LineScan-Examples.zip',
  'panel.lsw-project.zip',
])
for (const line of sums) {
  const [hash, name] = line.split('  ')
  assert.ok(artifacts.delete(name), 'unexpected asset ' + name)
  assert.equal(
    createHash('sha256')
      .update(await read(name))
      .digest('hex'),
    hash,
    name,
  )
}
assert.equal(artifacts.size, 0, 'Run npm run bundle before testing the release examples')
await mkdir('work', { recursive: true })
const dir = await mkdtemp('work/examples-')
const files = unzipSync(await read('LineScan-Examples.zip'))
assert.deepEqual(Buffer.from(files['panel.lsw-project.zip']), await read('panel.lsw-project.zip'))
for (const [name, bytes] of Object.entries(files)) {
  if (name !== 'LICENSE') assert.match(name, /^(?:(?:plans|samples|projects)\/)?[\w-]+(?:\.[\w-]+)+$/)
  assert.ok(bytes.byteLength, name)
  const target = join(dir, name)
  await mkdir(dirname(target), { recursive: true })
  await writeFile(target, bytes)
}
const license = Buffer.from(files.LICENSE).toString()
assert.match(license, /MIT License\s+Copyright \(c\) 2026 Sesame7/)
for (const name of ['LineScan-Workbench.html', 'LineScan-Workbench-en.html', 'LineScan-CLI.mjs']) {
  const code = (await read(name)).toString()
  assert.ok(code.includes(license), name)
  assert.match(code, /Third-party software licenses/)
  assert.match(code, /实拍数据|Materials derived from real captures/)
}
const program = resolve('dist/LineScan-CLI.mjs')
const run = (args, cli = program) => {
  const result = spawnSync(process.execPath, [cli, ...args], {
    cwd: dir,
    encoding: 'utf8',
    timeout: 120000,
  })
  assert.equal(
    result.status,
    0,
    args.join(' ') + '\n' + String(result.error ?? '') + result.stderr + result.stdout,
  )
  return result.stdout
}
const json = async path => JSON.parse(await readFile(join(dir, path), 'utf8'))
const recipes = new Set(Object.keys(files).filter(k => k.endsWith('.lsw.json')))
// Each slash separates input groups. A review must never silently turn into a pass.
const expectations = {
  joint: 'ok ok ok/over over over/review review review',
  groove: 'over',
  straight: 'ok',
  strip: 'ok ok ok/ok ok ok/over ok over/ok review review',
  recording: 'over review over',
  commission: 'ok ok ok/over over review',
  weld: 'ok ok ok ok ok ok/over over over over over over/review review review review review review',
  extrusion: 'ok/over',
  laser: 'ok/review',
  'laser-standards': 'review',
  'laser-steps': 'review ok over',
  'variable-feed': 'over/over',
  'encoder-cloud': 'over/over',
  'feed-holes': 'over ok ok/over ok ok',
  'raw-feed': 'over',
  fixture: 'over/skip/ok',
  flange: 'skip/ok/over/review',
  flatness: 'ok/ok/over/review',
  'flatness-pcd': 'over',
  texture: Array(6).fill('review/info').join('/'),
  'strip-simulation': 'ok review/over review',
}
let checked = 0
async function evaluate(name, input, groups = [], params = {}) {
  const plan = params.plan ?? 'plans/' + name + '.lsw.json'
  if (!params.plan) assert.ok(recipes.delete(plan), plan)
  const source = input.startsWith('@') ? ['--sample', input.slice(1)] : ['samples/' + input]
  const args = [
    '--plan',
    plan,
    '--out',
    name,
    '--compact',
    ...groups.flatMap(n => ['--group', String(n)]),
    ...source,
  ]
  run(args)
  const report = await json(name + '/run.json')
  const items = report.groups.flatMap(g => g.items)
  for (const a of items) assert.notEqual(a.status, 'error', name + ': ' + (a.note ?? ''))
  const states = report.groups.map(g => g.items.map(i => i.status).join(' ')).join('/')
  assert.equal(states, expectations[name], name)
  checked += items.length
  console.log(name, states)
  return report.groups
}
run(['--project', 'panel.lsw-project.zip', '--out', 'saved', '--compact'])
const saved = await json('saved/run.json')
const synthetic = unzipSync(await read('LineScan-Synthetic.zip'))
const inner = Buffer.from(synthetic['SHA256SUMS.txt']).toString().trim().split(/\r?\n/)
assert.equal(inner.length, 3)
assert.deepEqual(
  Object.keys(synthetic).sort(),
  [
    'LICENSE',
    'LineScan-CLI.mjs',
    'LineScan-Workbench-en.html',
    'LineScan-Workbench.html',
    'NOTICE.md',
    'SHA256SUMS.txt',
  ].sort(),
)
for (const line of inner) {
  const [digest, name] = line.split('  '),
    code = Buffer.from(synthetic[name])
  assert.equal(createHash('sha256').update(code).digest('hex'), digest)
  assert.ok(code.equals(await read('synthetic/' + name)), name)
  assert.doesNotMatch(code.toString(), /2024-3-1_10_|[0-9a-f]{64}/)
  if (name.endsWith('.html')) assert.match(code.toString(), /<script id="example"[^>]*>\s*<\/script>/)
}
await writeFile(join(dir, 'synthetic.mjs'), synthetic['LineScan-CLI.mjs'])
run(['--project', 'panel.lsw-project.zip', '--out', 'synthetic', '--compact'], 'synthetic.mjs')
assert.deepEqual((await json('synthetic/run.json')).groups, saved.groups)
assert.deepEqual(
  saved.groups[0].items.map(i => i.over),
  [82, 71, 45],
)
const panel = await evaluate('joint', 'joint-scenes.zip')
assert.deepEqual(panel[1].items, saved.groups[0].items)
assert.equal(panel[2].items[0].valid, 439)
await evaluate('groove', '@reference')
await evaluate('straight', '@reference')
await evaluate('strip', '@strip')
await evaluate('recording', 'strip.lsw.jsonl')
await evaluate('commission', 'acquisition.zip')
await evaluate('weld', 'weld-scenes.zip')
await evaluate('extrusion', 'extrusion.zip')
await evaluate('laser', 'laser-scenes.zip')
for (const name of ['laser-standards', 'laser-steps']) await evaluate(name, 'laser-standards.zip', [1])
for (const name of ['variable-feed', 'encoder-cloud', 'feed-holes'])
  await evaluate(name, 'variable-feed.zip', [1, 2])
await evaluate('raw-feed', 'variable-feed.raw')
await evaluate('fixture', 'cloud-scenes.zip')
for (const name of ['flange', 'flatness']) await evaluate(name, 'flange-pair.zip')
await evaluate('flatness-pcd', 'flange.pcd')
assert.deepEqual([...recipes], [])
for (const file of ['flat-field.zip', 'flange_xyz.tiff', 'scan-table.csv'])
  run(['--inventory', '--strict', '--verify-files', '--out', 'index-' + file, 'samples/' + file])
run([
  '--train',
  '--out',
  'fit',
  ...Array.from({ length: 8 }, (_, i) => ['--group', String(i + 1)]).flat(),
  'samples/texture-scenes.zip',
])
await evaluate('texture', 'texture-scenes.zip', [], { plan: 'fit/model.lsw.json' })
const generated = unzipSync(files['samples/strip-simulation.zip'])
assert.ok(generated['verification.json'] && generated['checks.lsw.json'])
await writeFile(join(dir, 'checks.lsw.json'), generated['checks.lsw.json'])
await evaluate('strip-simulation', 'strip-simulation.zip', [], { plan: 'checks.lsw.json' })
console.log(dir, Object.keys(files).length, 'example files and', checked, 'checks OK')
