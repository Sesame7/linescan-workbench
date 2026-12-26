import { open, mkdir, writeFile } from 'node:fs/promises'
import { dirname, resolve, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { check } from '../app/model.ts'
import { exampleLines } from '../app/line-example.ts'
import { LineStream, RecordText, linesOf } from '../app/line-stream.ts'

// Keep the completion marker private until EOF. Interrupted writes remain
// recognisable as incomplete captures to the viewer and unattended CLI.
export async function record(options, source = process.stdin) {
  const { sample, out, rate } = options
  check(out && (!sample || sample === 'strip'), '录制需要 --out 新目录，可选 --sample strip')
  const hz = rate === undefined ? 200 : Number(rate)
  check(
    rate === undefined || (sample && /^\d+$/.test(rate) && hz >= 1 && hz <= 50000),
    '--rate 仅用于模拟带材，取 1 至 50000 行/秒',
  )
  const dir = resolve(out)
  await mkdir(dirname(dir), { recursive: true })
  await mkdir(dir)
  const dest = join(dir, 'capture.lsw.jsonl')
  const f = await open(dest, 'wx')
  const parser = new LineStream()
  let buffer = ''
  const flush = async () => {
    if (!buffer) return
    await f.writeFile(buffer)
    buffer = ''
  }
  const consume = line => {
    parser.accept(line)
    if (parser.end === undefined) buffer += line + '\n'
  }
  try {
    if (sample) {
      const file = await exampleLines()
      const start = performance.now()
      let last = start
      for await (const line of linesOf(file)) {
        consume(line)
        if (parser.end !== undefined) break
        const now = performance.now()
        const wait = start + (1000 * parser.span) / hz - now
        if (now - last >= 120 || buffer.length >= 512 * 1024 || wait >= 100 || !parser.span) {
          await flush()
          last = now
        }
        if (wait >= 20) await delay(wait)
      }
    } else {
      const reader = new RecordText()
      for await (const chunk of source) {
        for (const line of reader.push(chunk)) {
          consume(line)
          if (buffer.length >= 512 * 1024) await flush()
        }
        await flush()
      }
      for (const line of reader.push(new Uint8Array(), true)) consume(line)
    }
    const summary = parser.finish()
    buffer += JSON.stringify({ end: summary.end }) + '\n'
    await flush()
    await f.sync()
    await writeFile(join(dir, 'capture-summary.json'), JSON.stringify(summary, null, 2) + '\n', {
      flag: 'wx',
    })
    console.log(`${summary.received} 行 · 缺 ${summary.missing} 行`)
    console.log(dest)
  } finally {
    await f.close()
  }
}
