import { base64 } from './base64.ts'
import { esc, fmt } from './ui.ts'
import { statusText, type Run, type Summary } from './suite.ts'
import type { ReportImage } from './report-images.ts'

export function pictureCount(run: Run) {
  let included = 0,
    missing = 0,
    limited = 0
  for (const group of run.groups)
    for (const item of group.items) {
      if (item.photo === 'limit') limited++
      else if (item.photo === 'unavailable') missing++
      else if (item.photo) included++
    }
  return [
    included ? '含局部图 ' + included + ' 项' : '',
    missing ? '无可用位置图 ' + missing + ' 项' : '',
    limited ? '达到附图上限，另有 ' + limited + ' 项未附图' : '',
  ]
    .filter(Boolean)
    .join(' · ')
}

export const pictureKey = (i: number, j: number) => i + 1 + '-' + (j + 1)
export function rasterLocation(r: Summary) {
  if (r.line === undefined) return ''
  const line = '行 ' + r.line
  if (r.edgeColumns) return line + ' · 交点列 ' + r.edgeColumns.map(v => fmt(v, 3)).join(' / ')
  if (r.col === undefined) return line
  return line + (r.centerOnly ? ' · 区间中心列 ' : ' · 列 ') + r.col
}
function pictures(r: Summary, photo: ReportImage) {
  const { left, top, right, bottom } = photo.box
  const w = (right - left) * (photo.second ? 2 : 1),
    h = bottom - top
  const y = (100 * (Math.round(r.line!) - top + 0.5)) / h
  const pin = (x: number) => `<b class="pin" style="top:${y}%;left:${(100 * (x + 0.5)) / w}%"></b>`
  const marker = r.edgeColumns
    ? pin(r.edgeColumns[0] - left) +
      pin(r.edgeColumns[1] - (photo.second ? photo.second.left - w / 2 : left))
    : r.col === undefined || r.centerOnly
      ? `<b class="line" style="top:${y}%"></b>`
      : pin(Math.round(r.col) - left)
  return photo.images
    .map(s => {
      const label = s.channel === 'image' ? '灰度' : '高度'
      const value =
        r.col === undefined || r.centerOnly || r.edgeColumns
          ? ''
          : s.at === undefined
            ? '缺测'
            : fmt(s.at, 5)
      const range = s.valid ? fmt(s.low, 4) + ' – ' + fmt(s.high, 4) : '无有效值'
      return `<figure><figcaption>${label}<strong>${value}</strong></figcaption>
      <div class="crop"><img alt="${label}" width="${w}" height="${h}" src="data:image/png;base64,${base64(s.png)}">${photo.second ? '<b class="cut"></b>' : ''}${marker}</div>
      <small>帧 ${s.frame} · 行 ${s.row}<span>${range}</span></small></figure>`
    })
    .join('')
}

export function reportFigures(run: Run) {
  const entries: string[] = []
  run.groups.forEach((g, i) =>
    g.items.forEach((r, j) => {
      if (typeof r.photo !== 'object') return
      const key = pictureKey(i, j),
        task = run.suite.tasks[j],
        b = r.photo.box
      const c = r.photo.second
      const span = b.left + ' – ' + (b.right - 1) + (c ? ' / ' + c.left + ' – ' + (c.right - 1) : '')
      entries.push(`<article id="crop-${key}"><div class="detail">
      <a href="#row-${key}">↑ ${key}　${esc(g.displayName ?? g.name)}</a>
      <h4>${esc(task.name)}　<span class="${r.status}">${statusText[r.status]}</span></h4>
      <div>${rasterLocation(r)}</div>
      <small>列 ${span}　行 ${b.top} – ${b.bottom - 1}</small>
      ${c ? '<small>两端分列，中段省略</small>' : ''}
      ${task.from ? '<small>派生数据</small>' : ''}
      ${r.photo.incomplete ? '<small class="review">部分通道无法读取</small>' : ''}
    </div>${pictures(r, r.photo)}</article>`)
    }),
  )
  return entries.length
    ? `<section class="figures"><h3>异常局部图</h3>
    <small>标记对应表中定位。图下为采集位置和局部色阶，斜纹为缺测或已筛除。</small>
    ${entries.join('')}</section>`
    : ''
}

export const pictureCSS = `
a{color:#086961;text-decoration:none}a:hover{text-decoration:underline}
.figures{overflow:visible}article{border-top:1px solid #cfdfde;padding:20px 0;display:grid;gap:18px;grid-template-columns:minmax(180px,1.2fr) repeat(2,minmax(0,1fr));align-items:center;break-inside:avoid;scroll-margin-top:12px}
article:first-of-type{margin-top:12px}article:target,tr:target{outline:2px solid #47a593;outline-offset:4px}
.detail{overflow-wrap:anywhere}h4{font-size:15px;margin:4px 0 12px}figure{margin:0}figure strong,figure span{float:right}
figcaption{font-weight:600;margin-bottom:4px}.crop{position:relative;overflow:hidden}.crop img{display:block;width:100%;height:auto;image-rendering:pixelated}
.crop b{position:absolute;display:block;box-shadow:0 0 0 1px #0c2c32,0 0 0 2px #fff}
.pin{width:14px;height:14px;border:2px solid #10262f;border-radius:50%;transform:translate(-50%,-50%)}
.cut{top:0;bottom:0;left:50%;border-left:4px solid white;transform:translateX(-50%)}
.line{width:100%;border-top:1px solid white;transform:translateY(-50%)}figure small{margin-top:4px}
@media screen and (max-width:730px){article{grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}.detail{grid-column:1/-1}figure span{float:none;display:block}}
@media screen and (max-width:480px){article{grid-template-columns:1fr}}
@media print{section.figures{break-inside:auto}article{grid-template-columns:1fr 240px 240px;gap:14px;padding:12px 0}.pin,.line{print-color-adjust:exact}}
`
