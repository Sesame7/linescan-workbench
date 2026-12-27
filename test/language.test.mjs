import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile, mkdir, mkdtemp, unlink, rmdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import { replaceLiterals, english } from '../scripts/english.mjs'
import { Engine } from '../app/data.ts'
import { projectIdentity } from '../app/evidence.ts'
import { makePlan, readPlan } from '../app/plan.ts'
import { targetsFor, unpack } from '../app/suite.ts'
import { gaugeFile } from '../app/gauge.ts'
import { input, pgm } from './helpers.mjs'

test('build translates literal ranges without reprinting or modifying data and patterns', async () => {
  const code = [
    '// 中文',
    'const pattern = /中文/u',
    'const a="中文", label = "α🚆" + a + "中文"',
    'const x=`' + '前${a==="中文"?"中文":"x"}后' + '`',
    'const html=`<html lang="zh-Hans">${a}</html>`',
  ].join('\r\n')
  const rewritten = await replaceLiterals(code, (s, before, after) => {
    if (s.includes('lang=')) return s.replace('zh-Hans', 'en')
    return (
      (before ? ' ' : '') +
      s.replace('中文', 'Text').replace('前', 'Before').replace('后', 'After') +
      (after ? ' ' : '')
    )
  })
  assert.equal(
    rewritten,
    [
      '// 中文',
      'const pattern = /中文/u',
      'const a="Text", label = "α🚆" + a + " Text"',
      'const x=`Before ${a==="Text"?"Text":"x"} After`',
      'const html=`<html lang="en">${a}</html>`',
    ].join('\r\n'),
  )
})
async function translated(t) {
  await mkdir('work', { recursive: true })
  const path = await mkdtemp(resolve('work/english-'))
  const outfile = join(path, 'core.mjs')
  t.after(async () => {
    await unlink(outfile).catch(e => {
      if (e.code !== 'ENOENT') throw e
    })
    await rmdir(path)
  })
  const { plugin, define } = await english()
  const modules = {
    data: 'Engine',
    plan: 'readPlan,makePlan',
    suite: 'targetsFor,unpack',
    evidence: 'projectIdentity',
    locale: 'displayLabel,displayFormat,wireUnit',
  }
  const contents = Object.entries(modules)
    .map(([mod, exports]) => `export {${exports}} from './app/${mod}.ts'`)
    .join('\n')
  await build({
    stdin: { contents, resolveDir: process.cwd() },
    plugins: [plugin],
    define,
    bundle: true,
    platform: 'node',
    packages: 'external',
    format: 'esm',
    outfile,
  })
  return import(pathToFileURL(outfile).href)
}
test('English and Chinese builds agree on project evidence, recipes and source coordinates', async t => {
  const en = await translated(t)
  const file = await readFile('docs/plans/strip.lsw.json', 'utf8')
  for (const word of [
    '相对单位',
    '原始单位',
    '行',
    '灰度',
    '段',
    '个',
    '分',
    '百分点',
    '均值',
    'mm',
    'px',
    '',
  ]) {
    assert.equal(en.wireUnit(en.displayLabel(word)), word)
  }
  assert.doesNotMatch(en.displayFormat('NPZ · 图像 · 等距'), /\p{Script=Han}/u)
  for (const [inputs, ...flags] of [
    [[], false, true],
    [[], false, false, true],
    [[], false, false, false, true],
    [[gaugeFile()]],
    [[input('03 偏差件.pgm', pgm(17, 23))]],
    [[input('中文表.csv', '1,2,3,4\n5,6,7,8\n9,10,11,12\n')]],
  ]) {
    const a = new Engine(),
      b = new en.Engine()
    const left = await a.index(inputs, ...flags),
      right = await b.index(inputs, ...flags)
    assert.ok(left.groups.length)
    assert.deepEqual(
      right.groups.map(g => g.name),
      left.groups.map(g => g.name),
    )
    for (const g of right.groups) {
      if (inputs.length) assert.equal(g.displayName, undefined)
      else assert.doesNotMatch(g.displayName, /\p{Script=Han}/u)
    }
    const args = { id: left.groups[0].id }
    const ds = await a.open(args),
      other = await b.open(args)
    assert.equal(ds.name, other.name)
    assert.equal(await projectIdentity(a), await en.projectIdentity(b), ds.name)
    if (flags[3]) {
      assert.deepEqual(en.unpack(file, other), unpack(file, ds))
      const targets = en.targetsFor(other, right, args, 'frames', new Set())
      assert.deepEqual(
        targets.map(g => g.name),
        targetsFor(ds, left, args, 'frames', new Set()).map(g => g.name),
      )
      assert.match(targets[0].displayName, /Frame/)
      const { action } = unpack(file, ds).tasks[2].plan
      for (const channel of ['height', 'image']) {
        const q = { ...action, spec: { ...action.spec, channel } }
        const zhPlan = makePlan(ds, ds.defaults, {}, q)
        const enPlan = en.makePlan(other, other.defaults, {}, q)
        assert.deepEqual(enPlan, zhPlan)
        assert.deepEqual(
          en.readPlan(JSON.stringify(zhPlan), other),
          readPlan(JSON.stringify(enPlan), ds),
        )
      }
    }
  }
})
