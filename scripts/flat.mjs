import { check, lineCount, groupLabel, message } from '../app/model.ts'
import { row, csvBlob } from '../app/csv.ts'
import { checkedLayout } from '../app/raw.ts'
import { flatProfile, flatCSV, readFlat } from '../app/flat-field.ts'
import { extract } from '../app/extract.ts'

// Full-width tiles keep the original pixel and frame positions. Allow for
// paired X/Z, two monochrome planes, flags, clocks and the per-line vectors.
export function tileLines(width) {
  return Math.min(1_000_000, Math.floor((136 * 1024 * 1024) / (35 * width + 64)))
}

export async function correctFiles(engine, groups, q, text, { dir, save }) {
  check(groups.length, '没有可校正的文件')
  const rows = [row(['group', 'name', 'status', 'first_line', 'lines', 'cols', 'file', 'note'])]
  let written = false
  for (const g of groups) {
    const name = groupLabel(g),
      num = g.id + 1
    let top = 0
    try {
      const raw = g.rawBytes
        ? checkedLayout(g.rawBytes, JSON.parse(text.replace(/^\uFEFF/, '')).input?.raw)
        : undefined
      const ds = await engine.open({
        id: g.id,
        mode: q.mode,
        interpret: q.interpret,
        full: !!q.full,
        raw,
      })
      const flat = readFlat(text, ds)
      const w = ds.cols,
        step = tileLines(w),
        lines = lineCount(ds)
      if (!written) {
        await save('calibration.csv', flatCSV(flatProfile(ds, flat)))
        await save('profile.lsw-flat.json', JSON.stringify(flat))
        written = true
      }
      let i = 0
      while (top < lines) {
        const bottom = Math.min(lines, top + step)
        const file = 'g' + String(num).padStart(4, '0') + '-part' + String(++i).padStart(5, '0') + '.npz'
        const block = await extract(engine, {
          box: { left: 0, right: w, top, bottom },
          settings: ds.defaults,
          scale: ds.cut?.scale ?? {},
          flat,
        })
        await save(file, block)
        rows.push(row([num, name, 'ok', top, bottom - top, w, file]))
        top = bottom
      }
      console.log(num + '　' + name + '　' + i + ' 包')
    } catch (err) {
      rows.push(row([num, name, 'error', top, null, null, null, message(err)]))
      console.error(num + '　' + name + '　' + message(err))
      process.exitCode = 1
    }
  }
  await save('blocks.csv', csvBlob(rows))
  console.log(dir)
}
