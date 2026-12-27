import { catalog } from './catalog.ts'
import type { Engine } from './data.ts'
import { sha256 } from './digest.ts'
import { sources } from './inventory.ts'
import { check, leaf, MAX_FILE, MAX_PROJECT, type Group, type Input } from './model.ts'
import { pack } from './pack.ts'
import { linkedGroups, readProject } from './project.ts'
import { choiceFor } from './notes.ts'
import type { Progress } from './window.ts'
import { zipIndex, type Source } from './zip.ts'

const manifestName = 'manifest.json'
const projectName = 'project.lsw-project.json'
const prefix = 'data/'
const schema = 'linescan-workbench/project-archive-1'
const invalid = '工程包内容无效'
const oversize = '工程包最多附带 256 MiB 数据'
const changed = '数据分组已变化，请保留原始目录和引用式工程'
const maximumManifest = 8 * 1024 * 1024
type FileHash = { name: string; bytes: number; sha256: string }
type Manifest = { schema: typeof schema; groups: string[]; files: FileHash[] }

// Portable archives are also usable after ordinary extraction. Narrow paths
// to a common subset and reject names with case or normalization collisions.
function safePath(path: string, used: Set<string>) {
  const parts = path.split('/')
  check(
    path.length <= 1024 &&
      parts.every(
        p =>
          p.length > 0 &&
          !p.startsWith('.') &&
          !/[<>:"\\|?*\x00-\x1f]|[. ]$/.test(p) &&
          !/^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(p),
      ),
    '数据文件名不适合打包',
  )
  const key = path.normalize('NFC').toLowerCase()
  check(!used.has(key), '工程包存在重名文件')
  used.add(key)
}
function checkTree(used: Set<string>) {
  for (const path of used) {
    let pos = path.indexOf('/')
    while (pos >= 0) {
      check(!used.has(path.slice(0, pos)), '工程包存在重名文件')
      pos = path.indexOf('/', pos + 1)
    }
  }
}

const groupKeys = (groups: Group[]) =>
  groups
    .map(g => JSON.stringify([g.name, g.path, g.kind, g.files, g.size, g.annotation, g.timing]))
    .sort()
function sameGroups(groups: Group[], expected: string[]) {
  const keys = groupKeys(groups)
  check(keys.length === expected.length && keys.every((v, i) => v === expected[i]), changed)
}
const input = (path: string, data: ArrayBuffer): Input => ({ path, file: new File([data], leaf(path)) })

function attachments(engine: Engine, ids: number[]) {
  const entries = engine.directory.entries
  check(ids.length && ids.includes(engine.active.id) && new Set(ids).size === ids.length, invalid)
  const paths = new Set<string>(),
    list: Source[] = []
  let size = 0
  for (const id of ids) {
    const e = entries[id]
    check(Number.isInteger(id) && e && !e.info.pointPage, invalid)
    for (const { file } of sources(e)) {
      if (!file) continue
      size += file.size
      check(size <= MAX_FILE, oversize)
      safePath(file.path, paths)
      list.push(file)
    }
  }
  checkTree(paths)
  check(list.length > 0 && list.length <= 30000, invalid)
  return list
}
export async function packProject(engine: Engine, project: Blob, ids: number[], progress?: Progress) {
  check(project.size <= MAX_PROJECT, invalid)
  const list = attachments(engine, ids)
  const groups = groupKeys(ids.map(i => engine.groups[i]))
  const items: Input[] = [],
    files: FileHash[] = []
  const total = 2 * (list.length + 2)
  progress?.(0, total)
  const payload: [string, Blob][] = [[projectName, project]]
  files.push({
    name: projectName,
    bytes: project.size,
    sha256: await sha256(await project.arrayBuffer()),
  })
  for (const source of list) {
    const bytes = await source.read()
    check(bytes.byteLength === source.size, '读取工程来源时文件大小发生变化')
    const item = input(source.path, bytes)
    items.push(item)
    const name = prefix + source.path
    files.push({ name, bytes: source.size, sha256: await sha256(bytes) })
    payload.push([name, item.file])
    progress?.(files.length, total)
  }
  // Subsetting can silently detach a sidecar or change how an archive member
  // is classified. Check the same paths the reader will see before exporting.
  const { index } = await catalog(items)
  check(!index.skipped && index.total === items.length, changed)
  sameGroups(index.groups, groups)
  const draft = await readProject(project)
  check(!draft.sample, invalid)
  linkedGroups(draft, index.groups, choiceFor(draft.source, index.groups, '工程').id)
  const manifest: Manifest = { schema, groups, files }
  const manifestBlob = new Blob([JSON.stringify(manifest) + '\n'])
  check(manifestBlob.size <= maximumManifest, invalid)
  payload.push([manifestName, manifestBlob])
  return pack(payload, n => progress?.(n + payload.length, total))
}

/** Use a fresh worker. Nothing is installed in the active workspace until
 * the existing project digest and UI state validations have also passed. */
export async function unpackProject(engine: Engine, file: Blob, progress?: Progress) {
  const entries = await zipIndex(file)
  const named = new Map(entries.map(f => [f.path, f]))
  const indexFile = named.get(manifestName)
  check(
    entries.length === named.size &&
      entries.length >= 3 &&
      entries.length <= 30002 &&
      indexFile &&
      indexFile.size <= maximumManifest,
    invalid,
  )
  let manifest: Manifest
  const data = await indexFile.read()
  try {
    manifest = JSON.parse(new TextDecoder().decode(data))
  } catch {
    throw Error(invalid)
  }
  check(
    manifest?.schema === schema &&
      Array.isArray(manifest.groups) &&
      Array.isArray(manifest.files) &&
      manifest.files.length === entries.length - 1,
    invalid,
  )
  const paths = new Set<string>()
  named.delete(manifestName)
  let size = 0
  for (const f of manifest.files) {
    const source = named.get(f?.name)
    check(
      source &&
        f.bytes === source.size &&
        f.bytes > 0 &&
        typeof f.sha256 === 'string' &&
        /^[a-f0-9]{64}$/.test(f.sha256),
      invalid,
    )
    named.delete(f.name)
    if (f.name === projectName) check(f.bytes <= MAX_PROJECT, invalid)
    else {
      check(f.name.startsWith(prefix), invalid)
      safePath(f.name.slice(prefix.length), paths)
      size += f.bytes
      check(size <= MAX_FILE, oversize)
    }
  }
  checkTree(paths)
  const byPath = new Map(entries.map(f => [f.path, f]))
  check(byPath.has(projectName), invalid)
  const items: Input[] = []
  let project: Blob | undefined
  let done = 0
  const total = manifest.files.length
  progress?.(0, total)
  for (const f of manifest.files) {
    const bytes = await byPath.get(f.name)!.read()
    check((await sha256(bytes)) === f.sha256, '工程包校验失败 · ' + f.name)
    if (f.name === projectName) project = new Blob([bytes], { type: 'application/json' })
    else items.push(input(f.name.slice(prefix.length), bytes))
    progress?.(++done, total)
  }
  check(project, invalid)
  const index = await engine.index(items)
  check(!index.skipped && index.total === items.length, changed)
  sameGroups(index.groups, manifest.groups)
  return { project, index }
}
