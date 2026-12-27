import type { Workspace } from './workspace.ts'
import { btn, $, input, download, comma, toast } from './ui.ts'
import { message } from './model.ts'
import { aborted } from './client.ts'

export const inventoryPanel = `<details id="inventory"><summary>全部文件清单</summary>
<div class="pair"><label class="pair"><input id="inventoryVerify" type="checkbox">逐帧核读</label>
<button id="inventoryExport">导出 CSV</button></div>
<p id="inventoryResult" role="status" hidden></p></details>`

export function bindInventory(ws: Workspace) {
  const go = btn('inventoryExport'),
    verify = input('inventoryVerify'),
    summary = $('inventoryResult')
  let task: AbortController | undefined
  const label = go.textContent
  verify.onchange = () => {
    summary.hidden = true
  }
  go.onclick = async () => {
    if (task) {
      task.abort()
      return
    }
    const control = (task = new AbortController())
    const signal = AbortSignal.any([control.signal, ws.signal])
    summary.hidden = true
    verify.disabled = true
    go.textContent = '取消'
    try {
      const { id, raw, mode, interpret } = ws.args
      const { counts: c, csv } = await ws.client.call(
        'inventory',
        { verify: verify.checked, current: { id, raw, mode, interpret } },
        signal,
        done => {
          if (!go.isConnected) control.abort()
          else go.textContent = '取消 · ' + done + '%'
        },
      )
      if (signal.aborted || !go.isConnected) return
      summary.textContent = [
        c.indexed && '已编目 ' + comma(c.indexed),
        c.read && '已核读 ' + comma(c.read),
        c.check && '需复核 ' + comma(c.check),
        c.missing && '缺失项 ' + comma(c.missing),
        c.failed && '失败 ' + comma(c.failed),
        c.skipped && '已略过 ' + comma(c.skipped),
      ]
        .filter(Boolean)
        .join(' · ')
      summary.classList.toggle('danger', !!(c.check || c.missing || c.failed))
      summary.hidden = false
      download(csv, 'inventory.csv')
    } catch (error) {
      if (!aborted(error)) toast(message(error))
    } finally {
      task = undefined
      go.textContent = label
      verify.disabled = false
    }
  }
}
