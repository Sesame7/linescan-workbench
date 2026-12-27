import { check, message, type Bounds } from './model.ts'
import { contourCsv, type Contour } from './contour.ts'
import { $, btn, input } from './ui.ts'

export const referenceField = `      <div id="sContour" class="sInset" hidden>
        <div class="sActions">
          <button type="button" id="sRecord" title="记录当前剖面">当前剖面</button>
          <button type="button" id="sMedian" title="取指定扫描行中每列的中位数">区间中位</button>
          <button type="button" id="sImportRef" title="表头 x_mm,z_mm、column,z 或 x,z">导入 CSV</button>
          <input type="file" accept=".csv,.txt" id="sRefFile" hidden>
        </div>
        <small id="sRefInfo"></small>
        <label class="sGroup"><span>高度差</span><select id="sCenter" aria-label="参考高度差"><option value="fixed">直接比较</option><option value="median">扣除中位差</option></select></label>
      </div>`

interface Options {
  current(): Contour
  median(box: Bounds): Promise<Contour>
  accept(v: Contour): void
  error(s: string): void
  range(): Bounds
}

// Keep errors and late worker responses local to the form that started the read.
export function bindReference(actions: Options) {
  const field = $('sContour')
  const file = input('sRefFile')
  const record = btn('sRecord'),
    median = btn('sMedian'),
    load = btn('sImportRef')
  const lock = [record, median, load, btn('sSave'), btn('sStart')]
  async function read(get: () => Contour | Promise<Contour>) {
    const range = actions.range()
    const live = () => field.isConnected && !field.hidden
    for (const el of lock) el.disabled = true
    try {
      const result = await get()
      if (!live()) return
      check(JSON.stringify(range) === JSON.stringify(actions.range()), '测量范围已变化，请重新取样')
      actions.accept(result)
    } catch (err) {
      if (live()) actions.error(message(err))
    } finally {
      for (const el of lock) el.disabled = false
    }
  }
  record.onclick = () => read(actions.current)
  median.onclick = async () => {
    median.textContent = '读取中…'
    await read(() => actions.median(actions.range()))
    median.textContent = '区间中位'
  }
  load.onclick = () => file.click()
  file.onchange = () => {
    const source = file.files?.[0]
    file.value = ''
    if (source)
      void read(async () => {
        check(source.size <= 512 * 1024, '参考 CSV 不能超过 512 KiB')
        return contourCsv(await source.text())
      })
  }
}
