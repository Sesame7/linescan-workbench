import { message, type Bounds } from './model.ts'
import { $, all, btn, comma, download, fmt, pressed, toast } from './ui.ts'
import { aborted } from './client.ts'
import { flatCSV, flatReasons, type FlatJob, type FlatPreview } from './flat-field.ts'
import { flatArea, flatForm } from './flat-form.ts'
import { rasterLayer, outline } from './overlay.ts'
import { colorIndex } from './palette.ts'
import type { Workspace } from './workspace.ts'

export class FlatView {
  private ws: Workspace
  private task?: AbortController
  private draft?: FlatJob
  private result?: FlatPreview
  private form?: ReturnType<typeof flatForm>
  private layer = 'corrected'
  active = false
  constructor(ws: Workspace) {
    this.ws = ws
  }
  get caption() {
    const a = this.result
    if (!a) return
    return [
      '平场校正',
      this.layer === 'corrected' ? '校正预览' : this.layer === 'bad' ? '不可用列' : '原始灰度',
      a.profile.bad + ' 列不可用',
      '目标响应 ' + fmt(a.profile.target),
    ].join('   ')
  }
  open(area?: Bounds) {
    this.active = true
    this.edit({ ...this.draft, box: flatArea(this.ws, area ?? this.draft?.box) })
  }
  snapshot() {
    if (this.active && this.result) return { box: this.result.box, file: this.result.profile.file }
  }
  restore(job: FlatJob) {
    this.active = true
    void this.run(job)
  }
  box(b: Bounds) {
    this.form?.set(b)
  }
  close() {
    this.active = false
    this.task?.abort()
    this.task = undefined
    this.form = undefined
    this.result = undefined
  }
  cancel() {
    if (!this.task) return false
    if (this.result) this.task.abort()
    else this.edit(this.draft!)
    return true
  }
  download() {
    if (this.result) download(flatCSV(this.result.profile), this.ws.baseName + '-flat.csv')
  }
  private edit(q: FlatJob, reason?: string) {
    this.task?.abort()
    this.task = undefined
    this.result = undefined
    this.draft = q
    $('sync').setAttribute('aria-busy', 'false')
    $('syncExport').hidden = true
    this.ws.grid!.setTool('region')
    const error = (s: string) => {
      $('flatError').textContent = s
      $('flatError').hidden = false
    }
    this.form = flatForm(
      this.ws,
      q,
      next => void this.run(next),
      error,
      box => this.edit({ box }),
    )
    if (reason) error(reason)
  }
  private async run(job: FlatJob) {
    this.draft = job
    this.form = undefined
    const task = (this.task = new AbortController())
    this.ws.grid!.setTool('none')
    $('sync').setAttribute('aria-busy', 'true')
    $('syncBody').innerHTML =
      `<div class="reviewState"><progress max="100" value="0" id="flatProgress"></progress><span>正在校正</span><button id="flatCancel">取消</button></div>`
    $('flatCancel').onclick = () => this.cancel()
    try {
      const a = await this.ws.client.call('flat', job, task.signal, d => {
        $<HTMLProgressElement>('flatProgress').value = d
      })
      if (!task.signal.aborted) this.report(a)
    } catch (err) {
      if (!task.signal.aborted && !aborted(err)) this.edit(job, message(err))
    } finally {
      if (this.task === task) this.task = undefined
    }
  }
  private report(a: FlatPreview) {
    this.result = a
    const { profile: p } = a,
      bad = p.bad
    $('sync').setAttribute('aria-busy', 'false')
    $('syncExport').hidden = false
    const body = $('syncBody')
    const counts = flatReasons.map(() => 0)
    const invalid: number[] = []
    p.flags.forEach((flag, i) => {
      counts[flag]++
      if (flag) invalid.push(i)
    })
    body.innerHTML = `<div id="syncForm">
    <div class="sBlock">
      <div class="sHeadline"><strong>可用 ${comma(counts[0])} / ${comma(p.flags.length)} 列</strong><button id="cEdit">调整</button></div>
      <div class="dCoverage">目标响应 ${fmt(p.target)}<span>增益 ${fmt(p.minGain)} – ${fmt(p.maxGain)}</span></div>
      ${
        bad
          ? `<div class="dCoverage"><span class="cOver">${counts
              .map((n, i) => (n && i ? flatReasons[i] + ' ' + n : ''))
              .filter(Boolean)
              .join(' · ')}</span><button id="flatNext">定位</button></div>`
          : ''
      }
      ${a.valid ? '' : '<p class="dWarning">选区没有可校正的数据</p>'}
    </div>
    <div class="sBlock">
      <div class="dCoverage">选区列中位数的标准差</div>
      <div class="sHeadline"><span>${fmt(a.before, 4)} → ${fmt(a.after, 4)}</span><small>饱和 ${comma(a.saturated)} px</small></div>
      <div class="sTabs"><button data-flat="corrected">校正</button><button data-flat="raw">原图</button>${bad ? '<button data-flat="bad">不可用列</button>' : ''}</div>
    </div>
    <div class="sButtons"><button id="flatSave">保存系数</button><button class="solid" id="flatNPZ" ${a.valid ? '' : 'disabled'}>校正包 NPZ</button></div></div>`
    body.scrollTop = 0
    $('cEdit').onclick = () => this.edit(this.draft!)
    $('flatSave').onclick = () =>
      download(
        new Blob([JSON.stringify(p.file)], { type: 'application/json' }),
        this.ws.baseName + '.lsw-flat.json',
      )
    $('flatNPZ').onclick = () => void this.save(a)
    const layers = all('[data-flat]', body)
    for (const b of layers) b.onclick = () => this.paint(b.dataset.flat!)
    let next = 0
    if (bad)
      $('flatNext').onclick = () => {
        const col = invalid[next++ % bad]
        const grid = this.ws.grid!
        this.paint('bad')
        grid.view.scale = Math.min(grid.view.maximum, Math.max(2, grid.view.scale))
        grid.go(Math.floor((a.box.top + a.box.bottom) / 2), col, false)
        $('flatNext').textContent = '列 ' + col + ' ›'
      }
    this.paint('corrected')
  }
  refresh() {
    if (this.result) this.paint(this.layer)
  }
  private paint(mode: string) {
    const a = this.result!,
      grid = this.ws.grid!,
      st = this.ws.settings.image!
    this.layer = mode
    for (const b of all('[data-flat]', $('syncBody'))) pressed(b, b.dataset.flat === mode)
    const box = a.box
    grid.overlays.corrected =
      mode === 'corrected'
        ? ({ col, line }) =>
            col >= box.left && col < box.right && line >= box.top && line < box.bottom
              ? a.data[(line - box.top) * (box.right - box.left) + col - box.left]
              : undefined
        : undefined
    const paint =
      mode !== 'corrected'
        ? undefined
        : rasterLayer(box, (rgba, k, i) => {
            const v = a.data[i]
            if (Number.isFinite(v)) {
              const c = colorIndex(v, st)
              rgba[k] = rgba[k + 1] = rgba[k + 2] = c
            } else {
              rgba[k] = 127
              rgba[k + 1] = 62
              rgba[k + 2] = 51
            }
            rgba[k + 3] = 255
          })
    grid.overlays.paint = (ctx, v, ch) => {
      if (ch !== 'image') return
      ctx.save()
      paint?.(ctx, v)
      if (mode === 'bad') {
        const area = v.area
        ctx.fillStyle = '#ef642ad0'
        for (let x = area.left; x < area.right; x++)
          if (a.profile.flags[x]) {
            const from = v.to(area.top, x),
              to = v.to(area.bottom, x + 1)
            ctx.fillRect(
              Math.min(from.x, to.x),
              Math.min(from.y, to.y),
              Math.max(1, Math.abs(to.x - from.x)),
              Math.max(1, Math.abs(to.y - from.y)),
            )
          }
      }
      outline(ctx, v, box, '#79f0d1')
      ctx.restore()
    }
    grid.refresh()
  }
  private async save(r: FlatPreview) {
    const button = btn('flatNPZ')
    const task = (this.task = new AbortController())
    button.onclick = () => task.abort()
    button.textContent = '取消'
    const { client, settings, ruler, baseName } = this.ws
    try {
      const blob = await client.call(
        'extract',
        { settings, scale: ruler.scaleValues, box: r.box, flat: r.profile.file },
        task.signal,
        n => {
          button.textContent = '取消 · ' + n + '%'
        },
      )
      if (!task.signal.aborted) download(blob, baseName + '-flat.npz')
    } catch (err) {
      if (!task.signal.aborted && !aborted(err)) toast(message(err))
    } finally {
      if (this.task === task) this.task = undefined
      button.textContent = '校正包 NPZ'
      button.onclick = () => void this.save(r)
    }
  }
}
