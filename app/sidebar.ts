import { simulationLabel } from './line-stream.ts'
import { options } from './box-fields.ts'
import { displayFormat } from './locale.ts'
import type { Workspace } from './workspace.ts'
import { inventoryPanel, bindInventory } from './inventory-ui.ts'
import { mixForm, bindMix, setControls } from './mix.ts'
import { $, btn, esc, fmt, comma, bytes, all } from './ui.ts'
import { showDrawer, shortcuts, closeDrawer } from './shell.ts'
import {
  clamp,
  lineCount,
  recordAt,
  version,
  type Dataset,
  type Options,
  type Stretch,
  type TextMode,
} from './model.ts'
import { leaf } from './model.ts'
import { samplingError } from './motion.ts'
import { original } from './cut.ts'
import { defaultMesh, type MeshOptions } from './mesh.ts'

/** A hole in the R/X sequence is visible at a different row from a hole in the texture. */
export function missingFrames(ds: Dataset, settings: Options) {
  const missing: { line: number; frame: number; label: string }[] = []
  if (ds.kind !== 'sequence' || ds.streamLines || ds.solo != null) return missing
  const frames = new Map(ds.listed.map(f => [f.number, f]))
  const n = lineCount(ds)
  const offset = settings.offset
  const first = recordAt(ds, 0, offset).frame,
    last = recordAt(ds, n - 1, offset).frame
  for (let i = Math.min(first, ds.first); i <= Math.max(last, ds.last); i++) {
    const row = frames.get(i)
    const noImage = settings.image && i >= ds.first && i <= ds.last && !row?.image
    const needsDepth = settings.height && i >= first && i <= last
    const noDepth = needsDepth && !row?.height
    const noX = needsDepth && ds.paired && !row?.x
    if (!noImage && !noDepth && !noX) continue
    const start = (i - ds.first) * ds.rows - (noImage ? 0 : offset)
    const from = Math.max(0, start),
      to = Math.min(n, start + ds.rows)
    const label =
      noImage && (noDepth || !needsDepth) ? '缺帧' : noImage ? '缺图像' : noDepth ? '缺高度' : '缺 X'
    missing.push({ frame: i, label, line: Math.floor((from + to) / 2) })
  }
  return missing
}
function layoutField(ds: Dataset) {
  if (!ds.canMap && !ds.array && !ds.text) return ''
  const label = ds.organized ? '点云布局' : ds.canMap ? '三通道布局' : ds.array ? '数组布局' : '表格布局'
  const choices: Record<string, string> = { auto: ds.organized ? 'XYZ 点云' : '自动识别' }
  if (ds.canMap) {
    if (!ds.organized && !(ds.defaults.image && ds.coordinates)) choices.matrix = '彩色图'
    choices.map = 'XYZ 坐标图'
    choices.map0 = 'XYZ · 全零留空'
  } else
    Object.assign(choices, { matrix: '数值矩阵', xz: 'XZ 截面', xyz: 'XYZ 点云', xyzi: 'XYZI · 强度' })
  return `<label class="form-row">${label}<select id="layout">${options(choices)}</select></label>`
}

export function dataInfo(ws: Workspace, force = false) {
  const { ds, index, grid, settings: opts } = ws
  const missing = missingFrames(ds, opts)
  const data = (label: string, value: string | number | undefined) =>
    value === undefined ? '' : `<dt>${label}</dt><dd>${esc(String(value))}</dd>`
  const line = ws.latest?.line ?? Math.floor(grid?.view.line ?? 0)
  const rawAt = (depth: boolean) => {
    if (!ds.cut) return
    const loc = original(ds.cut, line + (depth ? opts.offset : 0), depth)
    if (!Number.isFinite(loc.frame)) return '—'
    return ds.cut.laser ? String(loc.frame) : loc.frame + ' · 行 ' + loc.row
  }
  const m = ds.cut?.motion
  const motion =
    m && ds.cut
      ? data('编码器行距', fmt(m.pitch, 6) + ' mm') +
        data('最大取样偏差', fmt(m.maxError, 6) + ' mm') +
        data('重复 / 留空', m.repeated + ' / ' + m.missed + ' 行') +
        (Number.isFinite(m.pulse[line])
          ? data('源脉冲', m.pulse[line]) +
            data('取样偏差', fmt(samplingError(m, m.pulse[line], ds.cut.box.top + line), 6) + ' mm')
          : '')
      : ''
  const g = ds.rows && recordAt(ds, line),
    r = ds.rows && recordAt(ds, line, opts.offset)
  const lookup = (frame: number) => ds.listed.find(s => s.number === frame)
  const source =
    g && r && ds.presets !== 'demo'
      ? [
          data(
            '图像',
            lookup(g.frame)?.image ? leaf(lookup(g.frame)!.image!) + ' · 行 ' + g.row : undefined,
          ),
          data(
            ds.paired ? 'R' : '高度',
            lookup(r.frame)?.height ? leaf(lookup(r.frame)!.height!) + ' · 行 ' + r.row : undefined,
          ),
          data('X', lookup(r.frame)?.x ? leaf(lookup(r.frame)!.x!) : undefined),
        ].join('')
      : ''
  const html = `<fieldset><h3>${esc(ds.displayName ?? ds.name)}</h3>
   ${ds.path ? '<p>' + esc(ds.path) + '</p>' : ''}<dl class="long">
   ${data('格式', [ds.defaults.image?.type, ds.defaults.height?.type].flatMap(v => (v ? [displayFormat(v)] : [])).join(' / ') || displayFormat(ds.format))}
   ${ds.kind === 'points' ? data('有效点', comma(ds.totalPoints!)) : data(ds.frames > 1 && !ds.streamLines ? '每帧' : '尺寸', comma(ds.cols) + ' × ' + comma(ds.streamLines ?? ds.rows))}
   ${ds.kind === 'points' && ds.organized ? data('尺寸', comma(ds.organized.width) + ' × ' + comma(ds.organized.height)) : ''}
   ${ds.frames > 1 && !ds.streamLines ? data('帧号', ds.first + ' – ' + ds.last) : ''}
   ${ds.tiffPages && ds.tiffPages > 1 ? data('TIFF 页数', comma(ds.tiffPages)) : ''}
   ${ds.cut?.flat ? data('平场目标响应', fmt(ds.cut.flat.target)) : ''}
   ${data('文件', ds.files + ' 个 · ' + bytes(ds.size))}
   ${ds.faces ? data('三角形', comma(ds.faces)) : ''}
   ${
     ds.cut?.laser
       ? data('源相机帧', rawAt(true)) +
         data(
           ds.cut.laser.vertical ? '源图行' : '源图列',
           ds.cut.box.left + (ws.latest?.col ?? Math.floor(grid?.view.col ?? 0)),
         ) +
         (ds.cut.laser.axis
           ? data(
               '两平面标定',
               ds.cut.laser.axis.low +
                 ' – ' +
                 ds.cut.laser.axis.high +
                 ' mm' +
                 (ds.cut.laser.extend ? ' · 可外推' : ''),
             )
           : data('光条零位', fmt(ds.cut.laser.zero) + ' px')) +
         data(
           '位移正向',
           ds.cut.laser.vertical
             ? ds.cut.laser.sign > 0
               ? '向右'
               : '向左'
             : ds.cut.laser.sign > 0
               ? '向下'
               : '向上',
         )
       : ds.cut
         ? data(
             '原始行列',
             (m ? fmt(m.line[line], 0) : ds.cut.box.top + line) +
               ' · ' +
               (ds.cut.box.left + (ws.latest?.col ?? Math.floor(grid?.view.col ?? 0))),
           ) +
           (opts.image ? data('原图帧', rawAt(false)) : '') +
           (opts.height ? data('原高度帧', rawAt(true)) : '') +
           (motion || (Object.keys(ds.cut.scale).length ? data('标定来源', '原值包') : ''))
         : ''
   }
   ${ds.timing || ds.embedded ? data('时序', ds.timing ? leaf(ds.timing) : ds.cut ? '原值包' : ds.raw?.fields ? 'RAW 行记录' : ds.recording ? (ds.recording.simulated ? simulationLabel(ds.recording.simulated) : '逐行记录') : 'Profile 内置') : ''}
   ${ds.recording ? data('设备行号', ds.recording.first + ' – ' + ds.recording.end) : ''}
   ${Number.isFinite(ws.latest?.sensor?.clock) ? data(ds.embedded?.us ? '时间戳 · µs' : '原始时钟', String(ws.latest?.sensor?.clock)) : ''}
   ${Number.isFinite(ws.latest?.sensor?.encoder) ? data('编码器', String(ws.latest?.sensor?.encoder)) : ''}
   ${ds.usedFiles && ds.usedFiles !== ds.files ? data('当前范围', ds.usedFiles + ' 个文件') : ''}
   ${opts.offset ? data('高度通道偏移', opts.offset + ' 行') : ''}
   ${index.skipped ? data('已略过', index.skipped + ' 个文件') : ''}
   </dl>
   ${ds.presets && ds.presets !== 'demo' ? '<p>已识别 2024-03-01 车侧样本，按本批次的经验值显示。</p>' : ''}
   ${ds.gauge ? '<p>合成点云，单位为 mm。基面倾斜 7°，包含 2 个矩形凸台、1 个圆柱、1 个凹槽和 240 个孤立点。</p>' : ds.reference ? '<p>模拟数据，预设每列、每行和每个高度单位均为 0.1 mm。</p><p>第 13 帧第 0 行可测 4 mm 台阶、3 mm 槽深和 8 mm 半高宽。第 18 帧第 52 行圆弧半径为 6 mm。</p>' : ds.coordinates ? '<p>点云使用逐点 XYZ，横截面投影到 XZ 平面。</p>' : ds.defaults.height && !ds.cut?.motion && !ds.cut?.laser?.axis && ds.kind !== 'profile' ? '<p>高度保留原始单位，扫描行距需依设备标定。</p>' : ''}
   ${ws.problems
     .slice(0, 5)
     .map(s => '<p class="danger">' + esc(s) + '</p>')
     .join('')}
   ${missing.length ? '<div id="missingFrames" class="pair"><select aria-label="缺失位置" id="missingFrame"></select><button id="locateMissing">定位</button></div>' : ''}
   ${ds.cropped || ws.args.full ? '<button id="showFull" class="rowButton">' + (ds.cropped ? '查看全部采集' : '只看车体') + '</button>' : ''}
   ${ds.solo != null ? '<button id="sequence" class="rowButton">返回连续扫描</button>' : ''}
   ${ws.args.raw ? '<button id="editRaw" class="rowButton">更改 RAW 格式</button>' : ''}
   ${ds.canReinterpret ? '<button id="asScalar" class="rowButton">作为' + (opts.height ? '灰度' : '高度') + '图打开</button>' : ''}
   ${layoutField(ds)}
   </fieldset>
   ${source ? '<fieldset><h3>' + (ws.latest ? '上次取样' : '视图中心') + '</h3><dl class="long">' + source + '</dl></fieldset>' : ''}
   ${ds.frames > 1 && !ds.streamLines ? '<details><summary>帧与通道</summary><div id="frameList"></div></details>' : ''}
   ${ds.presets === 'demo' ? '' : inventoryPanel}
   <details><summary>快捷键</summary>${shortcuts()}</details>`
  if (!showDrawer(btn('info'), '数据详情 · v' + version, html, force)) return
  if (ds.presets !== 'demo') bindInventory(ws)
  if (missing.length) {
    const select = $<HTMLSelectElement>('missingFrame')
    const pages = Math.ceil(missing.length / 200)
    function show(page: number) {
      const start = page * 200
      const choices = missing.slice(start, start + 200)
      select.innerHTML =
        (page > 0 ? '<option value="-1">上一页</option>' : '') +
        choices
          .map((m, i) => `<option value="${start + i}">第 ${m.frame} 帧 · ${m.label}</option>`)
          .join('') +
        (page + 1 < pages ? '<option value="-2">下一页</option>' : '')
      select.value = String(start)
      select.onchange = () => {
        if (select.value === '-1') show(page - 1)
        else if (select.value === '-2') show(page + 1)
      }
    }
    show(0)
    $('locateMissing').onclick = () => {
      const m = missing[Number(select.value)]
      closeDrawer()
      if (opts.image && opts.height) ws.setMode('compare')
      else ws.setMode(opts.height ? 'height' : 'image')
      grid!.go(m.line)
    }
  }
  if ($('showFull'))
    $('showFull').onclick = () => ws.choose({ ...ws.args, full: ds.cropped, solo: undefined })
  if ($('sequence')) $('sequence').onclick = () => ws.choose({ ...ws.args, solo: undefined })
  if ($('editRaw'))
    $('editRaw').onclick = () => {
      closeDrawer()
      ws.choose({ ...ws.args, raw: undefined })
    }
  if ($('asScalar'))
    $('asScalar').onclick = () => ws.choose({ ...ws.args, interpret: opts.height ? 'image' : 'height' })
  if (ds.text || ds.array || ds.canMap) {
    const layout = $<HTMLSelectElement>('layout')
    layout.value = ds.organized ? (ds.coordinates ?? 'auto') : ws.args.mode || 'auto'
    layout.onchange = () =>
      ws.choose({ ...ws.args, mode: layout.value as TextMode, interpret: undefined })
  }
  if (ds.frames > 1 && !ds.streamLines) {
    const list = $('frameList')
    const pageSize = 200
    const show = (from: number) => {
      const records = ds.listed.slice(from, from + pageSize)
      const more = from + pageSize < ds.listed.length
      list.innerHTML =
        (from > 0 ? '<button id="prevFrames">上一页</button>' : '') +
        records
          .map(
            f =>
              `<button data-frame="${f.number}">第 ${f.number} 帧<span>${[f.image ? '图像' : '', f.height ? (ds.paired ? 'R' : '高度') : '', f.x ? 'X' : ''].filter(Boolean).join(' · ')}</span></button>`,
          )
          .join('') +
        (more ? '<button id="nextFrames">下一页</button>' : '')
      list.scrollTop = 0
      for (const item of all('[data-frame]', list))
        item.onclick = () => ws.choose({ ...ws.args, solo: Number(item.dataset.frame) })
      if (more) $('nextFrames').onclick = () => show(from + pageSize)
      if (from > 0) $('prevFrames').onclick = () => show(from - pageSize)
    }
    const near = clamp(
      ds.listed.findIndex(f => f.number >= (g ? g.frame : ds.first)),
      0,
      ds.listed.length - 1,
    )
    show(Math.floor(near / pageSize) * pageSize)
  }
}
const row = (label: string, body: string) => `<label class="form-row">${label}${body}</label>`
const checkBox = (name: string, on: boolean) =>
  `<input type="checkbox" data-param="${name}" ${on ? 'checked' : ''}>`
const num = (name: string, value: number | null, aria: string) =>
  `<input type="number" aria-label="${aria}" step="any" data-param="${name}" placeholder="不限" value="${value ?? ''}">`
const bounds = (lo: string, hi: string, v1: number | null, v2: number | null) =>
  `<div class="pair">${num(lo, v1, '下限')}<small>–</small>${num(hi, v2, '上限')}</div>`
function stretch(st: Stretch, name: string, title: string) {
  let lo = Number(st.low.toPrecision(8)),
    hi = Number(st.high.toPrecision(8))
  if (lo >= hi) {
    lo = st.low
    hi = st.high
  }
  return `<fieldset><h3>${title}</h3>
   <div class="form-row">色阶${bounds(name + '.low', name + '.high', lo, hi)}</div>
   ${row('亮度', `<input type="range" data-param="${name}.gamma" min="0.35" max="3" step="0.05" value="${st.gamma}"><output>${fmt(st.gamma, 2)}</output>`)}
   </fieldset>`
}
function colorField(ws: Workspace) {
  const { ds, settings, scene } = ws
  if (!scene) return ''
  if (settings.intensity) {
    const modes: Record<string, string> = { height: '高度', intensity: '强度' }
    if (ds.hasColors) modes.rgb = '原始颜色'
    return row('着色', `<select id="cloudColor">${options(modes)}</select>`)
  }
  if (ds.hasColors || settings.image)
    return row(
      ds.kind === 'points' ? '原始颜色' : '原图着色',
      `<input type="checkbox" id="useRGB" ${scene.rgb ? 'checked' : ''}>`,
    )
  return ''
}
export function displayOptions(ws: Workspace, force = false) {
  const opts = ws.settings,
    ds = ws.ds
  const scene = ws.mode === 'cloud' ? ws.scene : undefined
  const stage = scene?.presentation?.stage
  const processed = scene?.transformed || stage === 'rejects'
  const displayMesh = scene?.mesh
  const img = processed || ws.mode === 'height' || (scene && !scene.rgb) ? undefined : opts.image,
    depth = ws.mode === 'passes' || ws.mode === 'image' ? undefined : opts.height,
    isPoint = ds.kind === 'points'
  const form = `${!$('syncMix') && (ws.mode === 'compare' || ws.mode === 'passes') ? mixForm('display') : ''}${img ? stretch(img, 'image', img.rgb ? '图像' : '灰度') : ''}
    ${!processed && depth && !scene?.rgb && ds.kind !== 'profile' ? stretch(depth, 'height', ds.paired ? 'R 相对高度' : '高度') : ''}
    ${!processed && scene?.intensity && opts.intensity ? stretch(opts.intensity, 'intensity', '强度') : ''}
    ${
      (depth && ds.kind !== 'profile') || isPoint
        ? `<fieldset>
     ${scene?.canSwitch ? row('几何', `<select id="meshChoice"><option value="points">点云</option><option value="mesh" ${displayMesh ? 'selected' : ''}>三角网</option></select>`) : ''}
     ${
       scene && displayMesh && !isPoint
         ? row(
             '平滑',
             `<select id="meshSmooth"><option value="off">关闭</option><option value="median">中值</option><option value="bilateral">双边</option></select>`,
           ) +
           row(
             '相邻高度差上限',
             `<input type="number" id="meshJump" step="any" min="0" value="${scene.recipe.jump ?? ''}" placeholder="自动${scene.source?.mesh?.recipe ? ' ' + fmt(scene.source.mesh.recipe.usedJump, 5) : ''}">`,
           ) +
           (!ds.paired && !ds.coordinates
             ? row(
                 '插补单点空洞',
                 `<input type="checkbox" id="meshFill" ${scene.recipe.fill ? 'checked' : ''}>`,
               )
             : '')
         : ''
     }
     ${!processed && scene ? colorField(ws) : ''}
     ${stage === 'level' || (!processed && !scene?.rgb) ? row('配色', '<select id="palette" data-param="palette"><option value="lagoon">青橙</option><option value="heat">热力</option><option value="mono">灰阶</option></select>') : ''}
     ${stage === 'parts' || (!processed && (depth || displayMesh || isPoint) && !scene?.rgb) ? row('表面明暗', checkBox('shade', opts.shade)) : ''}
     ${isPoint && scene ? row('绕 Z 轴', `<select id="cloudTurn">${[0, 1, 2, 3].map(i => `<option value="${i}" ${scene.turn === i ? 'selected' : ''}>${90 * i}°</option>`).join('')}</select>`) : ''}
     ${scene && !displayMesh ? row('点大小', `<input type="range" id="pointSize" min=".3" max="3" step=".1" value="${scene.size}"><output>${fmt(scene.size, 1)}</output>`) : ''}
    </fieldset>`
        : ''
    }
    ${
      depth || isPoint
        ? `<fieldset><h3>有效值筛选</h3>
     <div class="form-row">${ds.ordinate ? ws.measure?.yName : ds.paired ? 'R' : 'Z'} 范围${bounds('floor', 'ceiling', opts.floor, opts.ceiling)}</div>
     ${row('无效值', num('missing', opts.missing, '无效值'))}
     <div class="form-row"><button id="clearRange">清除筛选</button></div>
    </fieldset>`
        : ''
    }
    ${
      !isPoint && ds.kind !== 'profile'
        ? `<details><summary>方向与间距</summary>
       ${row('沿水平方向扫描', checkBox('scan', opts.scan))}
       ${row('反转行序', checkBox('reverse', opts.reverse))}
       ${opts.image && depth && !ds.cut?.motion && !$('syncMix') ? row('高度偏移（行）', num('offset', opts.offset, '高度偏移')) : ''}
       ${depth && !ds.coordinates ? row('点云行距', num('pitch', opts.pitch, '点云行距')) : ''}
       ${depth && !ds.paired && !ds.axis ? row('点云列距', num('step', opts.step, '点云列距')) : ''}
    </details>`
        : ''
    }
    <p id="formError" class="danger" hidden></p><button id="resetOptions" class="rowButton">恢复默认</button>`
  if (!showDrawer(btn('display'), '显示设置', form, force)) return
  if ($('displayMix')) bindMix(ws.grid!, 'display')
  if ($('palette')) $<HTMLSelectElement>('palette').value = opts.palette
  if (scene) {
    const size = $<HTMLInputElement>('pointSize')
    const turn = $<HTMLSelectElement>('cloudTurn')
    if (turn) turn.onchange = () => scene.orient(Number(turn.value))
    if (size)
      size.oninput = () => {
        scene.size = size.valueAsNumber
        size.nextElementSibling!.textContent = fmt(scene.size, 1)
        scene.update()
      }
    if ($('meshChoice'))
      $('meshChoice').onchange = () => {
        scene.selectMesh($<HTMLSelectElement>('meshChoice').value === 'mesh')
        displayOptions(ws, true)
      }
    const smooth = $<HTMLSelectElement>('meshSmooth')
    if (smooth) {
      smooth.value = scene.recipe.smooth
      const apply = () => {
        const field = $<HTMLInputElement>('meshJump')
        const jump = field.value === '' ? null : field.valueAsNumber
        const bad = jump !== null && (!Number.isFinite(jump) || jump <= 0)
        $('formError').hidden = !bad
        $('formError').textContent = bad ? '相邻高度差上限应为正数' : ''
        if (bad) return
        scene.recipe = {
          smooth: smooth.value as MeshOptions['smooth'],
          fill: !!$<HTMLInputElement>('meshFill')?.checked,
          jump,
        }
        void scene.show()
      }
      smooth.onchange = apply
      $('meshJump').onchange = apply
      if ($('meshFill')) $('meshFill').onchange = apply
    }
    const color = $<HTMLSelectElement | HTMLInputElement>('cloudColor') ?? $<HTMLInputElement>('useRGB')
    if (color) {
      if (color instanceof HTMLSelectElement) color.value = scene.color
      color.onchange = () => {
        scene.color =
          color instanceof HTMLSelectElement
            ? (color.value as typeof scene.color)
            : color.checked
              ? 'rgb'
              : 'height'
        scene.update()
        displayOptions(ws, true)
        $(color.id).focus({ preventScroll: true })
      }
    }
  }
  function change(target: HTMLInputElement | HTMLSelectElement) {
    const key = target.dataset.param!
    const [kind, field] = key.split('.')
    const owner = field ? opts[kind as 'image' | 'height' | 'intensity']! : opts
    let value: string | boolean | number | null = target.value
    if (target instanceof HTMLInputElement) {
      if (target.type === 'checkbox') value = target.checked
      else {
        value = target.value === '' ? null : target.valueAsNumber
        const candidate = structuredClone(opts)
        const fields = all<HTMLInputElement>('input[type=number][data-param]', $('drawerBody'))
        for (const input of fields) {
          if (input.value === input.defaultValue) continue
          const [group, param] = input.dataset.param!.split('.')
          const next = param ? candidate[group as 'image' | 'height' | 'intensity']! : candidate
          Reflect.set(next, param || group, input.value === '' ? null : input.valueAsNumber)
        }
        let error = ''
        for (const input of fields) {
          const reason = input.validity.badInput
            ? '请输入有效数值'
            : validate(input.dataset.param!, input.value === '' ? null : input.valueAsNumber, candidate)
          input.setAttribute('aria-invalid', String(!!reason))
          error ||= reason
        }
        $('formError').textContent = error
        $('formError').hidden = !error
        if (error) return
        if (target.type === 'range') target.nextElementSibling!.textContent = fmt(value ?? 1, 2)
        else {
          Object.assign(opts, candidate)
          for (const input of fields) input.defaultValue = input.value
          ws.apply()
          return
        }
      }
    }
    Reflect.set(owner, field || kind, value)
    ws.apply(!['step', 'pitch', 'scan', 'reverse', 'offset'].includes(key))
  }
  for (const element of all<HTMLInputElement | HTMLSelectElement>('[data-param]', $('drawerBody'))) {
    if (element.type === 'range') element.oninput = () => change(element)
    else element.onchange = () => change(element)
    element.onkeydown = e => {
      if (e.key === 'Enter') element.blur()
    }
  }
  if ($('clearRange'))
    $('clearRange').onclick = () => {
      opts.floor = opts.ceiling = opts.missing = null
      displayOptions(ws, true)
      ws.apply()
    }
  $('resetOptions').onclick = () => {
    if (scene) {
      scene.size = 1
      scene.color = ds.hasColors ? 'rgb' : 'height'
      scene.recipe = defaultMesh()
      if (!isPoint) scene.mesh = false
    }
    Object.assign(opts, structuredClone(ds.defaults))
    ws.grid?.composite('split', 0.5)
    if (ws.grid) setControls(ws.grid)
    displayOptions(ws, true)
    ws.apply()
  }
}
function validate(key: string, n: number | null, opts: Options) {
  if (n == null) return ['floor', 'ceiling', 'missing'].includes(key) ? '' : '请输入数值'
  if (!Number.isFinite(n)) return '请输入有限数值'
  if ((key === 'step' || key === 'pitch') && !(n > 0 && n < 1e9)) return '间距需大于 0 且小于 10⁹'
  if (key === 'offset' && (!Number.isSafeInteger(n) || Math.abs(n) > 1e6))
    return '偏移需为 ±100 万以内的整数行'
  if (
    (key === 'floor' && opts.ceiling != null && n > opts.ceiling) ||
    (key === 'ceiling' && opts.floor != null && n < opts.floor)
  )
    return '有效值下限不能超过上限'
  const [which, field] = key.split('.')
  const st = opts[which as 'image' | 'height' | 'intensity']
  if ((field === 'low' && n >= st!.high) || (field === 'high' && n <= st!.low))
    return '色阶下限应小于上限'
  return ''
}
