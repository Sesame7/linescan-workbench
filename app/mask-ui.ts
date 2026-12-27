import type { Workspace } from './workspace.ts'
import type { Client } from './client.ts'
import { aborted } from './client.ts'
import { message, type Methods } from './model.ts'
import { $, btn, comma, download, esc, icon, toast } from './ui.ts'
import { closeDrawer } from './shell.ts'
import { masksCSV, type Masks, type MaskSummary } from './masks.ts'
import { rasterLayer } from './overlay.ts'
import { trainDialog } from './train-ui.ts'
import { defaultSurface } from './surface.ts'

type OpenGroup = (args: Methods['open']['args']) => Promise<Workspace | undefined>
const scans = new WeakMap<Client, MaskSummary[]>()
const active = new WeakMap<Workspace, Promise<Masks>>()
const running = new WeakMap<Workspace, AbortController>()
export async function maskPanel(
  ws: Workspace,
  change: OpenGroup,
  reopen: (ws: Workspace) => void,
  show = false,
) {
  const panel = $('maskPanel')
  if (!panel || !ws.ds.annotation || !ws.grid || !['image', 'height', 'compare'].includes(ws.mode))
    return
  const grid = ws.grid
  const { index, client, ds } = ws
  const box = { left: 0, top: 0, right: ds.cols, bottom: ds.rows }
  const total = index.groups.filter(g => g.annotation).length
  try {
    const task = active.get(ws) ?? client.call('masks', { all: false }, ws.signal)
    active.set(ws, task)
    const {
      current,
      entries: [item],
    } = await task
    if (!panel.isConnected || ws.signal.aborted) return
    const render = () => {
      const loaded = !!grid.overlays.reference
      const summary = scans.get(client)
      const positives = summary?.filter(n => n.pixels) ?? []
      const errors = summary?.filter(n => n.issue).length ?? 0
      const repeats = summary?.filter(n => n.duplicateOf) ?? []
      const conflicting = summary?.filter(n => n.conflict) ?? []
      const conflicts = new Set(conflicting.map(n => n.imageHash)).size
      const pending = running.has(ws)
      const caption = item.issue
        ? esc(item.issue)
        : item.pixels
          ? `${item.regions} 处 · ${comma(item.pixels)} px`
          : '无前景'
      panel.innerHTML = `<div class="maskHeader"><b title="${esc(ds.annotation!)}">参考掩膜</b><span>${caption}</span></div>
        ${
          current
            ? `<div class="noteTools">
          <button id="maskToggle" aria-pressed="${loaded}" ${item.pixels ? '' : 'disabled'}>${icon('layers')}叠加</button>
          ${item.box ? `<button id="maskLocate" title="定位最大连通区域">${icon('locate')}定位</button>` : ''}
          ${ws.surface.available ? '<button id="maskTest">表面检测</button>' : ''}
        </div>`
            : ''
        }
        ${
          summary
            ? `<div class="noteTools">
          <span class="flex">有前景 ${positives.length} / ${summary.length}</span>
          ${positives.length ? `<button id="maskPrev" class="icon" title="上一张有前景的图像" aria-label="上一张有前景的图像">${icon('prev')}</button><button id="maskNext" class="icon" title="下一张有前景的图像" aria-label="下一张有前景的图像">${icon('next')}</button>` : ''}
          <button id="maskCSV" title="掩膜清单">CSV</button></div>
          ${repeats.length ? `<button id="maskRepeat" class="rowButton" title="${conflicts ? '跳至标注冲突的图像' : '跳至重复图像'}">重复图像 ${repeats.length}${conflicts ? ` · 标注冲突 ${conflicts} 组` : ''}</button>` : !globalThis.crypto?.subtle ? '<p>当前环境无法查重</p>' : ''}
          ${errors ? `<p class="danger">${errors} 组未能读取，原因见清单</p>` : ''}`
            : total > 1
              ? `<button id="maskScan" class="rowButton">${pending ? '取消扫描' : '检查全部掩膜 · ' + total}</button>`
              : ''
        }${total > 1 && !pending ? '<button id="maskTrain" class="rowButton">训练像素模型</button>' : ''}`
      if ($('maskTrain')) $('maskTrain').onclick = () => trainDialog(ws)
      if ($('maskToggle'))
        $('maskToggle').onclick = () => {
          if (!current) return
          if (grid.overlays.reference) grid.overlays.reference = undefined
          else
            grid.overlays.reference = rasterLayer(box, (rgba, k, i) => {
              if (!current[i]) return
              rgba[k] = 247
              rgba[k + 1] = 114
              rgba[k + 2] = 50
              rgba[k + 3] = 211
            })
          grid.refresh()
          render()
        }
      if ($('maskLocate'))
        $('maskLocate').onclick = () => {
          if (!grid.overlays.reference) btn('maskToggle').click()
          grid.view.frameArea(item.box!, 0.7, 12)
          grid.refresh()
          if (innerWidth < 760) closeDrawer()
        }
      if ($('maskTest'))
        $('maskTest').onclick = () =>
          ws.surface.open({ ...defaultSurface(), box, channel: grid.channel })
      if ($('maskScan'))
        $('maskScan').onclick = async () => {
          if (running.has(ws)) {
            running.get(ws)!.abort()
            return
          }
          const controller = new AbortController()
          running.set(ws, controller)
          render()
          try {
            const { entries } = await client.call(
              'masks',
              { all: true },
              AbortSignal.any([ws.signal, controller.signal]),
              n => {
                if (!ws.signal.aborted && $('maskScan'))
                  $('maskScan').textContent = '取消扫描 · ' + n + '%'
              },
            )
            scans.set(client, entries)
          } catch (e) {
            if (!aborted(e)) toast(message(e))
          } finally {
            running.delete(ws)
            if (!ws.signal.aborted && $('maskPanel')) void maskPanel(ws, change, reopen)
          }
        }
      if (summary && $('maskCSV')) $('maskCSV').onclick = () => download(masksCSV(summary), 'masks.csv')
      const jump = async (direction: number, list = positives) => {
        const next =
          direction === 1
            ? (list.find(p => p.id > ds.id) ?? list[0])
            : (list.findLast(p => p.id < ds.id) ?? list.at(-1)!)
        if (next.id === ds.id) {
          $('maskLocate')?.click()
          return
        }
        const target = await change({ id: next.id })
        if (target) reopen(target)
      }
      if ($('maskRepeat'))
        $('maskRepeat').onclick = () => void jump(1, conflicts ? conflicting : repeats)
      if ($('maskNext')) {
        $('maskNext').onclick = () => void jump(1)
        $('maskPrev').onclick = () => void jump(-1)
      }
    }
    render()
    if (show && item.pixels && !grid.overlays.reference) btn('maskToggle').click()
  } catch (e) {
    if (!aborted(e)) panel.textContent = message(e)
  }
}
