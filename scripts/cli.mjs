import { openAsBlob } from 'node:fs'
import { mkdir, readdir, lstat, readFile, writeFile } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { record } from './record.mjs'
import { correctFiles } from './flat.mjs'
import { train } from '../app/training.ts'
import { Engine } from '../app/data.ts'
import { inventory } from '../app/inventory.ts'
import { check, groupLabel, message, projectArchive, version } from '../app/model.ts'
import { unpackProject } from '../app/project-pack.ts'
import { checkedProject, linkedGroups, readProject } from '../app/project.ts'
import { choiceFor } from '../app/notes.ts'
import { projectIdentity } from '../app/evidence.ts'
import {
  firstLayout,
  coordinateMode,
  targetsFor,
  unpack,
  execute,
  decision,
  statusText,
  detailBudget,
} from '../app/suite.ts'
import { runGroup } from '../app/batch.ts'
import { simulate } from './simulate.mjs'
import { simulateFiles } from '../app/simulation.ts'
import { evaluationCSV } from '../app/mask-report.ts'
import { archive, historyText, reportHTML, summaryCSV } from '../app/batch-output.ts'
import { historyCSV, loadHistory } from '../app/history.ts'

const usage = `LineScan Workbench ${version}
  node LineScan-CLI.mjs --train --out <new directory> <paired images and masks> [...]
  node LineScan-CLI.mjs --list <file or directory> [...]
  node LineScan-CLI.mjs --project <archive.lsw-project.zip> --out <new directory>
  node LineScan-CLI.mjs --inventory [--verify-files] --out <new directory> <input> [...]
  node LineScan-CLI.mjs --plan item.lsw.json --out <new directory> <input> [...]
  node LineScan-CLI.mjs --flat file.lsw-flat.json --out <new directory> <input> [...]
  node LineScan-CLI.mjs --sample strip --plan strip.lsw.json --out run-01
  node LineScan-CLI.mjs --simulate [--lag 23] --out <new directory>
  node LineScan-CLI.mjs --inject scenario.lsw-sim.json --out <new directory> <input> [...]
  node LineScan-CLI.mjs --record --out <new directory>   (stdin, lines-1 JSONL)
  node LineScan-CLI.mjs --record --sample strip [--rate 200] --out <new directory>

  --group N       One-based group number, repeatable
  --frames        Check each frame of a single selected group
  --sample NAME   strip, reference or gauge
  --mode MODE     auto, matrix, xz, xyz, map (HxWx3 or organized PCD) or map0 (zero triples missing)
  --interpret AS  image or height (single channel)
  --full          Include uncropped frames
  --history FILE  Compare with an earlier run.json (repeat for up to 32 reports)
  --pictures      Include local image crops for flagged rows in the HTML report
  --verify-files  Decode source frames, pages and sidecars in the inventory
  --compact       Skip per-check CSVs and the ZIP
  --strict        Exit 2 for excursions, 3 for review or ungraded results
  --help          Display this help
`
async function sources(paths) {
  const files = []
  async function add(name, path) {
    const s = await lstat(name)
    if (s.isDirectory()) {
      const entries = await readdir(name, { withFileTypes: true })
      for (const f of entries) {
        if (
          f.isSymbolicLink() ||
          f.name.startsWith('.') ||
          ['__MACOSX', 'node_modules'].includes(f.name)
        )
          continue
        await add(join(name, f.name), path + '/' + f.name)
      }
    } else if (s.isFile()) {
      check(files.length < 30000, '最多一次打开 30000 个文件')
      files.push({
        path,
        file: new File([await openAsBlob(name)], basename(name), { lastModified: s.mtimeMs }),
      })
    }
  }
  for (const p of paths) await add(resolve(p), basename(resolve(p)) || 'data')
  return files
}
async function inputIndex(engine, paths, sample, empty = false) {
  if (sample)
    return {
      index: await engine.index(
        [],
        false,
        sample === 'reference',
        sample === 'gauge',
        sample === 'strip',
      ),
    }
  const files = await sources(paths)
  const packed = files.find(i => i.path === i.file.name && projectArchive.test(i.path))
  if (!packed) return { index: await engine.indexFiles(files, empty) }
  check(files.length === 1, '请单独打开工程包')
  const { project, index } = await unpackProject(engine, packed.file)
  const doc = await readProject(project)
  const choice = choiceFor(doc.source, index.groups, '工程')
  const selected = await engine.select(choice)
  check((await projectIdentity(selected)) === doc.digest, '工程与当前数据内容不一致')
  const saved = checkedProject(doc, selected.active)
  linkedGroups(saved, index.groups, choice.id)
  return { index, choice, saved }
}
async function readSmall(path, limit) {
  const s = await lstat(path)
  check(s.isFile() && s.size <= limit, '参数或历史文件无效或过大')
  return readFile(path, 'utf8')
}
async function outputDirectory(path) {
  const dir = resolve(path)
  await mkdir(dirname(dir), { recursive: true })
  await mkdir(dir)
  const save = async (name, body) =>
    writeFile(join(dir, name), body instanceof Blob ? body.stream() : body, { flag: 'wx' })
  return { dir, save }
}
const options = Object.fromEntries([
  ['simulate', { type: 'boolean' }],
  ['record', { type: 'boolean' }],
  ['project', { type: 'string' }],
  ['rate', { type: 'string' }],
  ['lag', { type: 'string' }],
  ...['plan', 'inject', 'flat', 'sample', 'mode', 'interpret', 'out'].map(k => [k, { type: 'string' }]),
  ...[
    'list',
    'train',
    'help',
    'frames',
    'full',
    'compact',
    'strict',
    'pictures',
    'inventory',
    'verify-files',
  ].map(k => [k, { type: 'boolean' }]),
  ['group', { type: 'string', multiple: true }],
  ['history', { type: 'string', multiple: true }],
])
export async function cli({ signatures, alignment, ranges }, args = process.argv.slice(2)) {
  try {
    const { values: q, positionals: paths } = parseArgs({ args, options, allowPositionals: true })
    if (q.help || !args.length) {
      console.log(usage)
      return
    }
    if (q.record) {
      check(
        !paths.length && Object.keys(q).every(k => ['record', 'out', 'sample', 'rate'].includes(k)),
        '录制只接受 --out、--sample 和 --rate',
      )
      return await record(q)
    }
    check(q.rate === undefined, '--rate 仅适用于模拟录制')
    if (q.simulate) {
      check(
        q.out && !paths.length && Object.keys(q).every(k => ['simulate', 'lag', 'out'].includes(k)),
        '模拟采集需要一个新目录，仅支持 --out 和 --lag',
      )
      check(q.lag === undefined || /^[+-]?\d+$/.test(q.lag), '模拟偏移应为整数行')
      const data = await simulate(q.lag === undefined ? 23 : Number(q.lag))
      const { dir, save } = await outputDirectory(q.out)
      for (const [name, body] of Object.entries(data)) await save(name, body)
      console.log(dir)
      return
    }
    check(q.lag === undefined, '--lag 仅适用于 --simulate')
    if (q.inventory) {
      check(
        q.out &&
          paths.length &&
          Object.keys(q).every(k => ['inventory', 'verify-files', 'out', 'strict'].includes(k)),
        '文件清单需要输入数据和新目录，仅支持 --verify-files 和 --strict',
      )
      const engine = new Engine(signatures, alignment, ranges)
      const { index, choice } = await inputIndex(engine, paths, undefined, true)
      const { csv, counts: c } = await inventory(engine, {
        verify: !!q['verify-files'],
        current: choice,
      })
      const { dir, save } = await outputDirectory(q.out)
      await save('inventory.csv', csv)
      console.log(index.groups.length + ' 组 · ' + index.total + ' 个文件')
      console.log(
        Object.entries(c)
          .map(([k, v]) => k + '=' + v)
          .join(' '),
        dir,
      )
      if (q.strict) {
        if (c.failed) process.exitCode = 1
        else if (!index.groups.length || c.check || c.missing) process.exitCode = 3
      }
      return
    }
    check(!q['verify-files'], '--verify-files 仅适用于 --inventory')
    if (q.project !== undefined) {
      check(
        q.out &&
          !paths.length &&
          projectArchive.test(q.project) &&
          Object.keys(q).every(k =>
            ['project', 'out', 'pictures', 'history', 'strict', 'compact'].includes(k),
          ),
        '工程复测需要独立的 .lsw-project.zip 与新输出目录',
      )
      paths.push(q.project)
    }
    if (q.inject !== undefined)
      check(
        q.out &&
          q.inject &&
          Object.keys(q).every(k =>
            ['inject', 'out', 'sample', 'group', 'mode', 'interpret', 'full'].includes(k),
          ),
        '模拟副本需要参数文件与新输出目录',
      )
    if (q.flat !== undefined)
      check(
        q.flat &&
          q.out &&
          Object.keys(q).every(k => ['flat', 'out', 'group', 'mode', 'interpret', 'full'].includes(k)),
        '平场校正需要系数和新输出目录，仅支持 --group、--mode、--interpret 和 --full',
      )
    if (q.train)
      check(
        q.out && Object.keys(q).every(k => ['train', 'out', 'group'].includes(k)),
        '训练需要新输出目录，仅支持 --group 选择训练组',
      )
    check(
      q.list || ((q.project || q.inject || q.flat || q.plan || q.train) && q.out),
      '请选择方案与新输出目录，使用 --help 查看用法',
    )
    check(!q.mode || ['auto', 'matrix', 'xz', 'xyz', 'map', 'map0'].includes(q.mode), '无效的数据布局')
    check(!q.interpret || ['image', 'height'].includes(q.interpret), '无效的通道')
    check(
      q.sample ? ['strip', 'reference', 'gauge'].includes(q.sample) && !paths.length : paths.length,
      '请指定输入数据或一组内置样件',
    )
    const engine = new Engine(signatures, alignment, ranges)
    const { index, choice, saved } = await inputIndex(engine, paths, q.sample)
    const recipe = q.project && (saved?.batch ?? saved?.plan)
    if (q.project) check(recipe, '工程中没有检测任务')
    if (q.list) {
      for (const g of index.groups) console.log([g.id + 1, groupLabel(g), g.kind, g.files].join('\t'))
      console.log('忽略 ' + index.skipped + ' 个文件')
      return
    }
    const chosen = new Set((q.group ?? []).map(v => Number(v) - 1))
    for (const n of chosen) check(Number.isInteger(n) && index.groups[n], '组号超出范围')
    const groups = index.groups.filter(g =>
      recipe ? g.id === choice.id : !chosen.size || chosen.has(g.id),
    )
    if (q.inject) {
      check(groups.length === 1, '模拟副本请用 --group 指定一组数据')
      const job = JSON.parse(await readSmall(q.inject, 65536)),
        group = groups[0]
      await engine.open({
        id: group.id,
        mode: q.mode,
        interpret: q.interpret,
        full: !!q.full,
        raw: group.rawBytes ? job?.input?.raw : undefined,
      })
      const { files, truth } = await simulateFiles(engine, job)
      const { dir, save } = await outputDirectory(q.out)
      for (const [name, file] of files) await save(name, file)
      console.log(`${truth.width} × ${truth.lines} · ${truth.events.length} 段模拟异常`)
      console.log(dir)
      return
    }
    if (q.flat) {
      const text = await readSmall(q.flat, 16 * 1024 * 1024)
      await correctFiles(engine, groups, q, text, await outputDirectory(q.out))
      return
    }
    if (q.train) {
      const ids = groups.filter(g => chosen.size || g.annotation).map(g => g.id)
      const { plan, log, duplicates } = await train(engine, ids)
      const { dir, save } = await outputDirectory(q.out)
      await save('model.lsw.json', JSON.stringify(plan, null, 2))
      await save('training.csv', log)
      console.log('训练图 ' + (ids.length - duplicates) + ' 张 · 去重 ' + duplicates + ' 张')
      console.log(dir)
      return
    }
    const text = recipe ? JSON.stringify(recipe) : await readSmall(q.plan, 512 * 1024)
    const mode = q.mode ?? coordinateMode(text)
    check(!q.frames || groups.length === 1, '逐帧模式请用 --group 指定一组数据')
    const targets = groups.map(g => {
      if (recipe) return { name: groupLabel(g), args: choice }
      const args = { id: g.id, mode, interpret: q.interpret, full: !!q.full }
      if (g.rawBytes)
        try {
          args.raw = firstLayout(text, g.rawBytes)
        } catch {}
      return { name: groupLabel(g), args }
    })
    let suite, first, error
    for (const t of targets)
      try {
        const e = await engine.select(t.args)
        suite = unpack(text, e.active)
        first = e.active
        break
      } catch (err) {
        error ??= err
      }
    if (!suite) throw error ?? new Error('没有兼容的数据')
    const list = q.frames ? targetsFor(first, index, targets[0].args, 'frames', new Set()) : targets
    const run = await execute(
      suite,
      list,
      async job => {
        const group = await runGroup(engine, job)
        console.log(group.name + '　' + statusText[decision(group.items)])
        for (const item of group.items) if (item.status === 'error') console.error('  ' + item.note)
        return group
      },
      () => {},
      q.compact ? 0 : detailBudget,
      !!q.pictures,
    )
    const old = q.history ? await loadHistory(run, q.history, readSmall) : undefined
    const { dir, save } = await outputDirectory(q.out)
    await save('report.html', reportHTML(run, old))
    await save('summary.csv', summaryCSV(run, old))
    if (old?.earlier) await save('history.csv', historyCSV(run, old))
    const masks = evaluationCSV(run)
    if (masks) await save('evaluation.csv', masks)
    await save('run.json', historyText(run))
    if (!q.compact) await save('report.zip', await archive(run, old))
    console.log(dir)
    const statuses = run.groups.flatMap(g => g.items.map(item => item.status))
    if (statuses.includes('error')) process.exitCode = 1
    else if (q.strict && statuses.includes('over')) process.exitCode = 2
    else if (
      q.strict &&
      (statuses.includes('review') || statuses.includes('info') || statuses.every(s => s === 'skip'))
    )
      process.exitCode = 3
  } catch (e) {
    console.error(message(e))
    process.exitCode = 1
  }
}
