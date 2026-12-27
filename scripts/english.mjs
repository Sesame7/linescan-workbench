// English is a second standalone build. Only source literals enter this
// pass, never runtime DOM values, records, regular expressions or user data.
import { readFile } from 'node:fs/promises'
import { basename } from 'node:path'
import { parsers } from 'prettier/plugins/typescript'

const han = /\p{Script=Han}/u
const marker = /lang="zh-Hans"/u
const punctuation = new Map([
  ['、', ', '],
  ['，', ', '],
  ['（', '('],
  ['）', ')'],
])
const axes = new Map([
  ['帧', 'Frame'],
  ['列', 'Col'],
  ['行', 'Line'],
])
// These identifiers already appear in projects, recipes and evidence hashes.
// Keep their bytes in both builds. Give them display labels at the UI boundary.
const identifiers = {
  sample: ['转向架 · 示例', 'BMP · 抽样', 'TIFF · 抽样', 'OUT 40–54 · 灰度'],
  reference: ['模拟样件_'],
  gauge: ['倾斜样件.ply'],
  strip: ['01 基准件', '02 平移件', '03 偏差件', '04 摆动件'],
  suite: ['· 帧'],
  catalog: ['连续扫描'],
  recording: ['灰度'],
  tables: ['剖线 CSV', '选区 CSV', '剖面 CSV', '矩阵 ·'],
  cut: ['图像', '· 等距', 'NPZ · 标定高度', 'NPZ · 光条位移', 'NPZ · 光条峰值', 'NPZ · 平场灰度'],
  points: ['PLY · 编码器 mm'],
  images: ['PNG · 调色板'],
  packing: ['10 位 · 高位先行', '12 位 · 高位先行', '14 位 · 高位先行'],
}
const unitKeys = [
  '相对单位',
  '原始单位',
  '列',
  '行',
  '段',
  '个',
  '分',
  '灰度',
  '百分点',
  '均值',
  '有效率 (%)',
]
const sourceLiteral = n =>
  (n.type === 'Literal' && typeof n.value === 'string') || n.type === 'TemplateElement'

// The TypeScript parser provides exact source ranges. Preserve TS types,
// interpolation expressions and the original quoting without reprinting code.
export async function replaceLiterals(source, replace) {
  if (!han.test(source) && !marker.test(source)) return source
  const tree = await parsers.typescript.parse(source, {})
  const edits = []
  function visit(node, parent) {
    if (sourceLiteral(node)) {
      const pad = node.type === 'Literal' ? 1 : 0
      const start = node.range[0] + pad,
        end = node.range[1] - pad
      const raw = source.slice(start, end)
      if (han.test(raw) || marker.test(raw) || punctuation.has(raw)) {
        const plus = parent?.type === 'BinaryExpression' && parent.operator === '+'
        const before = pad ? plus && parent.right === node : source[start - 1] === '}'
        const after = pad ? plus && parent.left === node : source[end] === '$'
        const text = replace(raw, before, after)
        if (text !== raw) edits.push({ start, end, text })
      }
      return
    }
    for (const [key, child] of Object.entries(node)) {
      if (['tokens', 'comments', 'loc', 'range'].includes(key)) continue
      if (Array.isArray(child))
        for (const c of child) {
          if (c?.type) visit(c, node)
        }
      else if (child?.type) visit(child, node)
    }
  }
  visit(tree)
  const parts = []
  let cursor = 0
  for (const { start, end, text } of edits.sort((a, b) => a.start - b.start)) {
    if (start < cursor) throw Error('Overlapping source literals')
    parts.push(source.slice(cursor, start), text)
    cursor = end
  }
  return parts.join('') + source.slice(cursor)
}

export async function english() {
  const words = new Map(),
    used = new Set()
  const tsv = await readFile(new URL('./en.tsv', import.meta.url), 'utf8')
  for (const row of tsv.trimEnd().split(/\r?\n/)) {
    const [key, value, ...extra] = row.split('\t')
    if (!key || !value || extra.length || words.has(key) || /['"<>`\\$\p{Script=Han}]/u.test(value))
      throw Error('Invalid or duplicate English phrase ' + key)
    words.set(key, value)
  }
  const lookup = key => {
    if (!words.has(key)) throw Error('Missing English phrase in scripts/en.tsv — ' + key)
    used.add(key)
    return words.get(key)
  }
  const labels = Object.fromEntries(
    [...Object.values(identifiers).flat(), ...unitKeys, '模拟样件', '等距'].map(k => [k, lookup(k)]),
  )
  labels['矩阵'] = labels['矩阵 ·'].replace(/ ·$/, '')
  for (const width of [8, 16]) labels['灰度 ' + width] = labels['灰度'] + ' ' + width
  const units = Object.fromEntries(unitKeys.map(k => [lookup(k), k]))
  if (Object.keys(units).length !== unitKeys.length) throw Error('Duplicate wire unit')
  function translate(raw, file, before = false, after = false) {
    if (punctuation.has(raw)) return punctuation.get(raw)
    const pinned = identifiers[file]?.includes(raw.trim())
    if (pinned) return raw
    const value = raw.replaceAll('lang="zh-Hans"', 'lang="en"').replace(/[^<>"'`\\\r\n]+/g, part => {
      if (!han.test(part)) return part
      const key = part.trim()
      if (
        axes.has(key) &&
        ((part.endsWith(' ') && !part.startsWith(' ')) ||
          (['grid', 'section-path', 'scene', 'report'].includes(file) && !part.startsWith(' ')))
      ) {
        return part.replace(key, axes.get(key))
      }
      if (['series-form', 'box-fields', 'simulation-ui', 'plan-ui', 'series-ui'].includes(file)) {
        if (key === '列' && part === key) return 'Columns'
        if (key === '扫描行') return part.replace(key, after ? 'Line' : 'Lines')
      }
      return part.replace(key, () => lookup(key))
    })
    if (value === raw) return raw
    const first = before && /^\p{Script=Han}/u.test(raw) && /^[A-Za-z0-9]/.test(value) ? ' ' : ''
    const last = after && /\p{Script=Han}$/u.test(raw) && /[A-Za-z0-9]$/.test(value) ? ' ' : ''
    return first + value + last
  }
  const cache = new Map()
  const plugin = {
    name: 'english',
    setup(build) {
      build.onLoad({ filter: /[\\/]app[\\/][^\\/]+\.ts$/ }, ({ path }) => {
        if (!cache.has(path))
          cache.set(
            path,
            readFile(path, 'utf8').then(async source => ({
              loader: 'ts',
              contents: await replaceLiterals(source, (s, a, b) =>
                translate(s, basename(path, '.ts'), a, b),
              ),
            })),
          )
        return cache.get(path)
      })
    },
  }
  const strip = JSON.parse(
    await readFile(new URL('../docs/plans/strip.lsw.json', import.meta.url), 'utf8'),
  )
  strip.name = lookup(strip.name)
  for (const task of strip.tasks) task.name = lookup(task.name)
  return {
    plugin,
    define: {
      __DISPLAY_NAMES__: JSON.stringify(labels),
      __WIRE_UNITS__: JSON.stringify(units),
      __STRIP_SUITE__: JSON.stringify(JSON.stringify(strip)),
    },
    html: layout => translate(layout, 'html').replaceAll('lang="zh-CN"', 'lang="en"'),
    css: styles => translate(styles, 'css'),
    audit: () => [...words.keys()].filter(key => !used.has(key)),
  }
}
