import { $, btn, canvas, comma, download, esc, fmt, icon, input } from './ui.ts'
import { closeMenu, closeDrawer } from './shell.ts'
import { message, check } from './model.ts'
import {
  simulationLabel,
  lineSchema,
  LineStream,
  linesOf,
  streamSuffix,
  type SensorRow,
} from './line-stream.ts'
import { LineView } from './line-view.ts'
import { followFile, pause } from './line-follow.ts'
import { exampleLines } from './line-example.ts'

type LocalPicker = (options: { multiple: false }) => Promise<FileSystemFileHandle[]>
const picker = (window as Window & { showOpenFilePicker?: LocalPicker }).showOpenFilePicker
const percent = (fraction: number | undefined) =>
  fraction === undefined ? '—' : fmt(fraction * 100, 2) + '%'

export function lineDialog(analyse: (file: File) => void) {
  closeMenu()
  closeDrawer()
  const dlg = $<HTMLDialogElement>('lineDialog')
  if (dlg.open) return
  dlg.innerHTML = `<div class="batchHead"><strong>采集回放</strong>
   <input type="file" id="lineFile" accept=".jsonl" hidden>
   <div class="batchActions">
    <button id="linePlayFile" title="${lineSchema}">回放文件</button>
    ${picker ? '<button id="lineFollow" title="跟随追加写入的 .lsw.jsonl">跟随写入</button>' : ''}
    <button class="icon" id="lineClose" aria-label="关闭">${icon('close')}</button>
   </div></div>
 <div class="lineBody">
  <div class="batchLine"><strong id="lineTitle"></strong><span id="lineState"></span></div>
  <div class="lineLanes" id="lineLanes">
   <div><canvas id="lineGray" aria-label="灰度采集"></canvas><span>灰度</span></div>
   <div><canvas id="lineDepth" aria-label="高度采集"></canvas><span>高度</span></div>
  </div>
  <div class="lineAxis"><span id="lineFrom"></span><span id="lineTo"></span></div>
  <div id="lineStats"></div>
  <div role="alert" class="dWarning" hidden id="lineIssue"></div>
 </div>
 <div id="lineFoot">
  <button id="linePause">暂停</button>
  <select id="lineSpeed" aria-label="回放速度">
   <option value=".25">0.25 ×</option><option value="1" selected>1 ×</option><option value="4">4 ×</option><option value="16">16 ×</option><option value="0">最快</option>
  </select>
  <span class="flex"></span>
  <button class="icon" id="lineSave" title="下载采集记录" aria-label="下载采集记录">${icon('save')}</button>
  <button class="solid" id="lineAnalyse">打开数据</button>
 </div>`
  dlg.showModal()
  let task: AbortController | undefined, current: File | undefined
  let stopped = false,
    playing = false,
    live = false
  const speed = $<HTMLSelectElement>('lineSpeed')
  const issue = (s: string) => {
    $('lineIssue').hidden = !s
    $('lineIssue').textContent = s
  }
  function run(source: File | FileSystemFileHandle | undefined) {
    task?.abort()
    task = new AbortController()
    const signal = task.signal
    playing = true
    stopped = false
    live = !!source && !(source instanceof File)
    current = source instanceof File ? source : undefined
    const stream = new LineStream()
    let plot: LineView | undefined
    const controls = () => {
      $('linePause').textContent = playing ? (live ? '停止跟随' : stopped ? '继续' : '暂停') : '重播'
      $('linePause').hidden = !playing && !current
      speed.hidden = live || !playing
      $('lineSave').hidden = live || !!source
      btn('lineSave').disabled = !current
      btn('lineAnalyse').disabled = !current
    }
    const refresh = () => {
      if (signal.aborted) return
      const { header: h, received, span, missing, frequency, validFraction } = stream
      if (!h) return
      if (plot) {
        $('lineLanes').style.visibility = ''
        plot.draw(span)
      }
      const stat = (label: string, value: string, bad = false) =>
        `<div><span>${label}</span><b class="${bad ? 'warn' : ''}">${esc(value)}</b></div>`
      $('lineStats').innerHTML = [
        stat('接收行数', comma(received)),
        stat('缺行', comma(missing), !!missing),
        h.timestamp_us ? stat('平均行频', frequency ? fmt(frequency, 1) + ' Hz' : '—') : '',
        h.height
          ? stat('高度有效', percent(validFraction))
          : h.image
            ? stat(
                '亮端占比',
                percent(stream.imageCount ? stream.bright / stream.imageCount : undefined),
              )
            : '',
        h.encoder ? stat('脉冲停滞', comma(stream.stalls), !!stream.stalls) : '',
      ].join('')
      $('lineFrom').textContent =
        (h.simulated ? simulationLabel(h.simulated) + ' · ' : '') +
        '设备行 ' +
        (h.first + Math.max(0, span - 768))
      $('lineTo').textContent = span ? String(h.first + span - 1) : ''
      speed.title = h.timestamp_us ? '按设备时间回放' : '按每秒 200 行回放'
    }
    const accept = (row: SensorRow) => {
      plot ??= new LineView(stream.header!, canvas('lineGray'), canvas('lineDepth'))
      plot.push(row)
    }
    $('lineStats').replaceChildren()
    $('lineLanes').style.visibility = 'hidden'
    $('lineFrom').textContent = $('lineTo').textContent = ''
    $('lineTitle').textContent = source?.name ?? '带材 · 模拟采集'
    $('lineState').textContent = live ? '跟随中' : '回放中'
    controls()
    issue('')
    $('linePause').onclick = () => {
      if (!playing && current) return run(source ? current : undefined)
      if (live) {
        task?.abort()
        playing = false
        $('lineState').textContent = '跟随已停止'
      } else {
        stopped = !stopped
        $('lineState').textContent = stopped ? '已暂停' : '回放中'
      }
      controls()
    }
    async function replay(file: File) {
      let previous: SensorRow | undefined
      let cursor = performance.now(),
        last = cursor
      for await (const line of linesOf(file, signal)) {
        signal.throwIfAborted()
        if (performance.now() - last >= 36 || stopped) {
          refresh()
          last = performance.now()
          await pause(0)
          signal.throwIfAborted()
        }
        const row = stream.accept(line)
        if (!row) continue
        if (previous) {
          const dt =
            row.timestamp_us != null && previous.timestamp_us != null
              ? (row.timestamp_us - previous.timestamp_us) / 1000
              : 5 * (row.seq - previous.seq)
          const pace = Number(speed.value)
          cursor += pace ? Math.max(0, dt) / pace : 0
          let now = performance.now()
          while (stopped || cursor - now >= 15) {
            const old = now
            await pause(stopped ? 50 : Math.max(0, Math.min(40, cursor - now)))
            signal.throwIfAborted()
            now = performance.now()
            if (stopped) cursor += now - old
            if (Number(speed.value) !== pace) cursor = now
            if (!stopped && cursor - now < 15) break
          }
        }
        accept(row)
        previous = row
      }
    }
    async function start() {
      try {
        if (source && !(source instanceof File)) {
          const final = await followFile(source, signal, stream, accept, refresh)
          if (signal.aborted) return
          current = final
        } else {
          const file = source ?? (await exampleLines())
          if (signal.aborted) return
          current = file
          controls()
          await replay(file)
        }
        if (signal.aborted) return
        stream.finish()
        refresh()
        $('lineState').textContent = live ? '采集结束' : '回放结束'
      } catch (e) {
        if (signal.aborted) return
        current = undefined
        $('lineState').textContent = '未完成'
        issue(message(e))
      } finally {
        if (!signal.aborted) {
          playing = false
          controls()
        }
      }
    }
    void start()
  }
  $('lineClose').onclick = () => dlg.close()
  dlg.onclose = () => {
    task?.abort()
    dlg.replaceChildren()
  }
  const fileInput = input('lineFile')
  $('linePlayFile').onclick = () => fileInput.click()
  fileInput.onchange = () => {
    const f = fileInput.files?.[0]
    fileInput.value = ''
    if (!f) return
    if (!streamSuffix.test(f.name)) return issue('请选择 .lsw.jsonl 采集记录')
    run(f)
  }
  if (picker)
    $('lineFollow').onclick = async () => {
      try {
        const [handle] = await picker.call(window, { multiple: false })
        if (!dlg.open || !handle) return
        check(streamSuffix.test(handle.name), '请选择 .lsw.jsonl 采集记录')
        run(handle)
      } catch (e) {
        if (dlg.open && !(e instanceof DOMException && e.name === 'AbortError')) issue(message(e))
      }
    }
  $('lineSave').onclick = () => {
    if (current) download(current, current.name)
  }
  $('lineAnalyse').onclick = () => {
    if (!current) return
    task?.abort()
    dlg.close()
    analyse(current)
  }
  run(undefined)
}
